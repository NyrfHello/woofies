import 'dotenv/config';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import makeWASocket, { DisconnectReason, type WASocket } from 'baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import {
  acquireAuthLock,
  assertSafeAuthDir,
  createSerializedAuthState,
  hasRegisteredCreds,
} from './authLock.js';
import { readWaConfig } from './env.js';
import { stripDeviceSuffix } from './jid.js';

const LOGIN_COOKIE_NAME = 'wa_login';
const LOGIN_TIMEOUT_MS = 5 * 60_000;
const SUCCESS_CLOSE_DELAY_MS = 3_000;

export type LoginPhase =
  | 'waiting_qr'
  | 'waiting_scan'
  | 'handshaking'
  | 'connected'
  | 'expired'
  | 'failed';

export interface LoginStatusPayload {
  phase: LoginPhase;
  message: string;
  qrDataUrl: string | null;
  warning: string | null;
}

function sha256(value: string): Buffer {
  return crypto.createHash('sha256').update(value).digest();
}

function safeEqual(a: string, b: string): boolean {
  return crypto.timingSafeEqual(sha256(a), sha256(b));
}

function parseCookieHeader(header: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>();
  if (!header) return cookies;
  for (const part of header.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    const rawValue = part.slice(eqIndex + 1).trim();
    try {
      cookies.set(key, decodeURIComponent(rawValue));
    } catch {
      cookies.set(key, rawValue);
    }
  }
  return cookies;
}

function isAllowedLoopbackHost(hostHeader: string | undefined, port: number): boolean {
  if (!hostHeader) return false;
  const normalized = hostHeader.trim().toLowerCase();
  return (
    normalized === `127.0.0.1:${port}` ||
    normalized === `localhost:${port}` ||
    normalized === `[::1]:${port}`
  );
}

function buildHtmlPage(nonce: string): string {
  return `<!doctype html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>WhatsApp Pairing</title>
  <style nonce="${nonce}">
    body { margin: 0; font-family: system-ui, sans-serif; background: #111318; color: #f3f4f6; display: grid; min-height: 100vh; place-items: center; }
    main { background: #1b1f27; border: 1px solid #2b313c; border-radius: 16px; padding: 28px; width: min(92vw, 400px); text-align: center; }
    h1 { margin: 0 0 8px; font-size: 1.25rem; }
    p { margin: 8px 0; color: #cbd5e1; font-size: 0.95rem; line-height: 1.45; }
    img { width: 280px; height: 280px; border-radius: 12px; background: #fff; padding: 10px; margin: 16px auto; display: block; }
    .hidden { display: none; }
    .warn { margin-top: 14px; padding: 10px 12px; border-radius: 10px; background: #451a1a; color: #fecaca; font-size: 0.9rem; }
    .ok { color: #86efac; }
  </style>
</head>
<body>
  <main>
    <h1>WhatsApp QR Pairing</h1>
    <p id="status">Menyiapkan QR...</p>
    <img id="qr" class="hidden" alt="WhatsApp QR Code" />
    <p id="hint">Buka WhatsApp di nomor bot baru → Perangkat Tertaut → Tautkan Perangkat.</p>
    <p id="warning" class="warn hidden"></p>
  </main>
  <script nonce="${nonce}">
    const statusEl = document.getElementById('status');
    const qrEl = document.getElementById('qr');
    const hintEl = document.getElementById('hint');
    const warnEl = document.getElementById('warning');
    let timer = null;

    async function poll() {
      try {
        const res = await fetch('/status', { cache: 'no-store' });
        if (!res.ok) {
          statusEl.textContent = 'Akses ditolak atau sesi login sudah berakhir.';
          qrEl.classList.add('hidden');
          return;
        }
        const data = await res.json();
        statusEl.textContent = data.message || data.phase;
        if (data.phase === 'waiting_scan' && data.qrDataUrl) {
          qrEl.src = data.qrDataUrl;
          qrEl.classList.remove('hidden');
        } else {
          qrEl.removeAttribute('src');
          qrEl.classList.add('hidden');
        }
        if (data.warning) {
          warnEl.textContent = data.warning;
          warnEl.classList.remove('hidden');
        } else {
          warnEl.classList.add('hidden');
        }
        if (data.phase === 'connected') {
          statusEl.classList.add('ok');
          hintEl.textContent = 'Halaman ini akan berhenti otomatis dalam beberapa detik.';
          return;
        }
        if (data.phase === 'expired' || data.phase === 'failed') {
          hintEl.textContent = 'Jalankan ulang npm run wa:login di terminal untuk mencoba lagi.';
          return;
        }
      } catch {
        statusEl.textContent = 'Koneksi ke server login lokal terputus.';
      }
      timer = setTimeout(poll, 2000);
    }

    poll();
    window.addEventListener('beforeunload', () => { if (timer) clearTimeout(timer); });
  </script>
</body>
</html>`;
}

export interface WaLoginHttpServer {
  server: http.Server;
  port: number;
  token: string;
}

/** Creates the hardened localhost-only QR pairing HTTP server (exported for tests). */
export async function createWaLoginHttpServer(options: {
  port: number;
  getStatus: () => LoginStatusPayload;
}): Promise<WaLoginHttpServer> {
  const oneTimeToken = crypto.randomBytes(32).toString('hex');
  const sessionToken = crypto.randomBytes(32).toString('hex');
  let tokenConsumed = false;
  let boundPort = options.port;

  const setCommonHeaders = (res: http.ServerResponse, nonce?: string): void => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (nonce) {
      res.setHeader(
        'Content-Security-Policy',
        `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src data:; connect-src 'self'; frame-ancestors 'none'`
      );
    } else {
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; frame-ancestors 'none'"
      );
    }
  };

  const server = http.createServer((req, res) => {
    setCommonHeaders(res);

    if (req.method !== 'GET') {
      res.statusCode = 405;
      res.setHeader('Allow', 'GET');
      res.end('Method Not Allowed');
      return;
    }

    if (!isAllowedLoopbackHost(req.headers.host, boundPort)) {
      res.statusCode = 403;
      res.end('Forbidden');
      return;
    }

    const rawUrl = req.url ?? '/';
    if (!rawUrl.startsWith('/') || rawUrl.startsWith('//')) {
      res.statusCode = 400;
      res.end('Bad Request');
      return;
    }

    let url: URL;
    try {
      url = new URL(rawUrl, `http://127.0.0.1:${boundPort}`);
    } catch {
      res.statusCode = 400;
      res.end('Bad Request');
      return;
    }

    if (url.pathname === '/favicon.ico') {
      res.statusCode = 204;
      res.end();
      return;
    }

    const queryToken = url.searchParams.get('token');
    if (url.pathname === '/' && queryToken !== null) {
      if (tokenConsumed || !safeEqual(queryToken, oneTimeToken)) {
        res.statusCode = 403;
        res.end('Forbidden');
        return;
      }
      tokenConsumed = true;
      res.statusCode = 302;
      res.setHeader(
        'Set-Cookie',
        `${LOGIN_COOKIE_NAME}=${sessionToken}; HttpOnly; SameSite=Strict; Path=/; Max-Age=300`
      );
      res.setHeader('Location', '/');
      res.end();
      return;
    }

    const cookies = parseCookieHeader(req.headers.cookie);
    const cookieValue = cookies.get(LOGIN_COOKIE_NAME) ?? '';
    if (!cookieValue || !safeEqual(cookieValue, sessionToken)) {
      res.statusCode = 403;
      res.end('Forbidden');
      return;
    }

    if (url.pathname === '/') {
      const nonce = crypto.randomBytes(16).toString('base64');
      setCommonHeaders(res, nonce);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(buildHtmlPage(nonce));
      return;
    }

    if (url.pathname === '/status') {
      const current = options.getStatus();
      const payload: LoginStatusPayload = {
        ...current,
        qrDataUrl: current.phase === 'waiting_scan' ? current.qrDataUrl : null,
      };
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(payload));
      return;
    }

    res.statusCode = 404;
    res.end('Not Found');
  });

  server.requestTimeout = 5_000;
  server.headersTimeout = 5_000;

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, '127.0.0.1', () => {
      server.removeListener('error', reject);
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        boundPort = addr.port;
      }
      resolve();
    });
  });

  return { server, port: boundPort, token: oneTimeToken };
}

function getStatusCode(lastDisconnect: unknown): number | undefined {
  if (!lastDisconnect || typeof lastDisconnect !== 'object') return undefined;
  const err = (lastDisconnect as { error?: { output?: { statusCode?: unknown } } }).error;
  const code = err?.output?.statusCode;
  return typeof code === 'number' && Number.isFinite(code) ? code : undefined;
}

async function runCli(): Promise<void> {
  if (path.resolve(process.cwd()) === '/srv/bot' && process.getuid?.() === 0) {
    console.error(
      'Refusing to run WhatsApp pairing as root in /srv/bot. Run: cd /srv/bot && sudo -u woofies node /srv/bot/repo/dist/wa/login.js'
    );
    process.exit(1);
  }

  const wa = readWaConfig(process.env, { requireCreatorPhone: false });
  assertSafeAuthDir(wa.authDir);

  const releaseLock = acquireAuthLock(wa.authDir);
  let sock: WASocket | null = null;
  let server: http.Server | null = null;
  let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
  let closing = false;
  let pairingFinalizing = false;

  let auth: Awaited<ReturnType<typeof createSerializedAuthState>> | null;
  try {
    auth = hasRegisteredCreds(wa.authDir)
      ? null
      : await createSerializedAuthState(wa.authDir);
  } catch (error) {
    releaseLock();
    throw error;
  }

  if (!auth) {
    console.log('WhatsApp session is already registered in', wa.authDir);
    releaseLock();
    return;
  }

  const status: LoginStatusPayload = {
    phase: 'waiting_qr',
    message: 'Menyiapkan QR dari WhatsApp...',
    qrDataUrl: null,
    warning: null,
  };

  const cleanup = async (exitCode: number): Promise<void> => {
    if (closing) return;
    closing = true;
    if (timeoutTimer) {
      clearTimeout(timeoutTimer);
      timeoutTimer = null;
    }
    if (sock) {
      try {
        sock.ev.removeAllListeners('connection.update');
        sock.ev.removeAllListeners('creds.update');
        sock.end(undefined);
      } catch {
        // Ignore close errors.
      }
      sock = null;
    }
    try {
      await auth.flush();
    } catch {
      // Best-effort flush.
    }
    if (server) {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
    releaseLock();
    process.exit(exitCode);
  };

  process.on('SIGINT', () => { void cleanup(130); });
  process.on('SIGTERM', () => { void cleanup(143); });

  let loginHttp: WaLoginHttpServer;
  try {
    loginHttp = await createWaLoginHttpServer({
      port: wa.loginPort,
      getStatus: () => status,
    });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    console.error(
      code === 'EADDRINUSE'
        ? `Port ${wa.loginPort} on 127.0.0.1 is already in use. Close the other process or set WA_LOGIN_PORT.`
        : 'Failed to start local QR pairing server.'
    );
    await cleanup(1);
    return;
  }

  server = loginHttp.server;
  console.log('Open this one-time URL in your browser (do not share or screenshot):');
  console.log(`http://127.0.0.1:${loginHttp.port}/?token=${loginHttp.token}`);
  console.log(
    `If pairing on a remote server, run: ssh -L ${loginHttp.port}:127.0.0.1:${loginHttp.port} <user>@<host>`
  );

  timeoutTimer = setTimeout(() => {
    status.phase = 'expired';
    status.qrDataUrl = null;
    status.message = 'Waktu pairing habis (5 menit).';
    console.error('QR pairing timed out after 5 minutes.');
    void cleanup(1);
  }, LOGIN_TIMEOUT_MS);
  timeoutTimer.unref?.();

  const startPairingSocket = (): void => {
    if (closing) return;
    if (sock) {
      try {
        sock.ev.removeAllListeners('connection.update');
        sock.ev.removeAllListeners('creds.update');
        sock.end(undefined);
      } catch {
        // Ignore cleanup errors.
      }
    }

    const currentSock = makeWASocket({
      auth: auth.state,
      logger: pino({ level: 'silent' }),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      generateHighQualityLinkPreview: false,
    });
    sock = currentSock;

    currentSock.ev.on('creds.update', () => {
      void auth.saveCreds().catch(() => {});
    });

    currentSock.ev.on('connection.update', (update) => {
      if (closing || currentSock !== sock) return;

      if (update.qr) {
        void QRCode.toDataURL(update.qr, { width: 320, margin: 2 })
          .then((dataUrl) => {
            if (
              closing ||
              currentSock !== sock ||
              (status.phase !== 'waiting_qr' && status.phase !== 'waiting_scan')
            ) {
              return;
            }
            status.phase = 'waiting_scan';
            status.qrDataUrl = dataUrl;
            status.message = 'Scan QR ini di WhatsApp (berubah otomatis tiap ~20 detik).';
          })
          .catch(() => {
            if (
              closing ||
              currentSock !== sock ||
              (status.phase !== 'waiting_qr' && status.phase !== 'waiting_scan')
            ) {
              return;
            }
            status.phase = 'failed';
            status.qrDataUrl = null;
            status.message = 'Gagal merender QR.';
          });
      }

      if (update.connection === 'open') {
        if (pairingFinalizing) return;
        pairingFinalizing = true;
        const botJid = stripDeviceSuffix(currentSock.user?.id);
        const botDigits = botJid.split('@')[0] ?? '';
        const warning =
          wa.creatorPhone && botDigits && botDigits === wa.creatorPhone
            ? 'PERINGATAN KERAS: Kamu menautkan nomor pribadi creator sendiri, bukan nomor baru bot! Lepas perangkat tertaut di HP dan hapus folder data/wa-auth sebelum memakai mainmode=1.'
            : null;
        if (warning) {
          console.error(warning);
        }

        void (async () => {
          try {
            if (auth.state.creds.me?.id || currentSock.user?.id) {
              // Baileys v7 leaves `registered: false` on QR pairing; persist true for compatibility.
              auth.state.creds.registered = true;
            }
            await auth.saveCreds();
            await auth.flush();
            if (closing) return;
            status.phase = 'connected';
            status.qrDataUrl = null;
            status.warning = warning;
            status.message = 'Terhubung! Sesi WhatsApp tersimpan.';
            setTimeout(() => { void cleanup(0); }, SUCCESS_CLOSE_DELAY_MS).unref?.();
          } catch {
            pairingFinalizing = false;
            status.phase = 'failed';
            status.qrDataUrl = null;
            status.message = 'Gagal menyimpan sesi WhatsApp.';
            console.error(status.message);
            setTimeout(() => { void cleanup(1); }, SUCCESS_CLOSE_DELAY_MS).unref?.();
          }
        })();
        return;
      }

      if (update.connection === 'close') {
        if (pairingFinalizing || status.phase === 'connected') return;
        const code = getStatusCode(update.lastDisconnect);
        if (code === DisconnectReason.restartRequired) {
          status.phase = 'handshaking';
          status.qrDataUrl = null;
          status.message = 'Menyelesaikan handshake dengan WhatsApp...';
          void auth
            .saveCreds()
            .catch(() => {})
            .then(() => auth.flush())
            .then(() => {
              if (closing || pairingFinalizing || currentSock !== sock) return;
              startPairingSocket();
            });
          return;
        }
        status.phase = code === DisconnectReason.timedOut ? 'expired' : 'failed';
        status.qrDataUrl = null;
        status.message =
          code === DisconnectReason.timedOut
            ? 'QR kedaluwarsa sebelum discan.'
            : `Pairing berhenti (kode ${code ?? 'unknown'}).`;
        console.error(status.message);
        setTimeout(() => { void cleanup(1); }, SUCCESS_CLOSE_DELAY_MS).unref?.();
      }
    });
  };

  startPairingSocket();
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  runCli().catch((error) => {
    console.error(error instanceof Error ? error.message : 'WhatsApp login failed');
    process.exit(1);
  });
}
