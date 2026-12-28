import fs from 'node:fs';
import path from 'node:path';
import { useMultiFileAuthState, type AuthenticationState } from 'baileys';
import { logger } from '../utils/logger.js';

const DEFAULT_REPO_DIR = '/srv/bot/repo';
const EMPTY_LOCK_GRACE_MS = 5_000;
const LOCK_ACQUIRE_RETRIES = 3;

/** Resolves the real path of a target even if the leaf directory does not exist yet. */
function realpathClosest(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  const missingParts: string[] = [];
  let current = resolved;

  while (true) {
    try {
      const realBase = fs.realpathSync(current);
      return missingParts.length > 0
        ? path.join(realBase, ...missingParts.reverse())
        : realBase;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) {
        return resolved;
      }
      missingParts.push(path.basename(current));
      current = parent;
    }
  }
}

function isInsideDir(candidate: string, baseDir: string): boolean {
  const rel = path.relative(baseDir, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Rejects placing WhatsApp auth state inside the deployed Git repo (where git clean -fd wipes it). */
export function assertSafeAuthDir(
  authDir: string,
  repoDir = DEFAULT_REPO_DIR
): void {
  if (!fs.existsSync(repoDir)) {
    // Still guard explicit lexical path when running tests against /srv/bot/repo.
    if (isInsideDir(path.resolve(authDir), path.resolve(repoDir))) {
      throw new Error(
        `Refusing to store WhatsApp auth inside "${repoDir}". Use a directory outside the Git repo (e.g. /srv/bot/data/wa-auth).`
      );
    }
    return;
  }

  const realRepo = realpathClosest(repoDir);
  const realAuth = realpathClosest(authDir);
  if (isInsideDir(realAuth, realRepo)) {
    throw new Error(
      `Refusing to store WhatsApp auth inside "${repoDir}". Use a directory outside the Git repo (e.g. /srv/bot/data/wa-auth).`
    );
  }
  const realCwd = realpathClosest(process.cwd());
  if (isInsideDir(realCwd, realRepo)) {
    throw new Error(
      `Refusing to run WhatsApp auth from inside "${repoDir}". Run from /srv/bot instead.`
    );
  }
}

/** Forces auth dir to 0700 and all files inside it to 0600 (ignoring missing files/chmod errors). */
export function tightenAuthPermissions(authDir: string): void {
  try {
    fs.chmodSync(authDir, 0o700);
  } catch {
    // Best-effort on filesystems without POSIX chmod.
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(authDir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    try {
      fs.chmodSync(path.join(authDir, entry.name), 0o600);
    } catch {
      // Ignore transient unlink races during atomic updates.
    }
  }
}

function isProcessAlive(pid: number): 'alive' | 'dead' | 'denied' {
  try {
    process.kill(pid, 0);
    return 'alive';
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === 'ESRCH') {
      return 'dead';
    }
    return 'denied';
  }
}

/**
 * Acquires an exclusive PID lockfile (`data/wa-auth/.lock`) so the daemon and
 * `wa:login` cannot corrupt `creds.json` or Signal keys concurrently.
 */
export function acquireAuthLock(authDir: string): () => void {
  fs.mkdirSync(authDir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(authDir, 0o700);
  } catch {
    // Best-effort.
  }

  const lockPath = path.join(authDir, '.lock');

  for (let attempt = 1; attempt <= LOCK_ACQUIRE_RETRIES; attempt += 1) {
    let fd: number | null = null;
    try {
      fd = fs.openSync(lockPath, 'wx', 0o600);
      try {
        fs.fchmodSync(fd, 0o600);
      } catch {
        // Best-effort.
      }
      fs.writeFileSync(fd, `${process.pid}\n`, 'utf8');
      fs.closeSync(fd);
      fd = null;

      let released = false;
      return () => {
        if (released) return;
        released = true;
        try {
          const raw = fs.readFileSync(lockPath, 'utf8').trim();
          if (Number.parseInt(raw, 10) === process.pid) {
            fs.unlinkSync(lockPath);
          }
        } catch {
          // Already removed or inaccessible.
        }
      };
    } catch (error) {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // Ignore close error.
        }
      }
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code !== 'EEXIST') {
        throw error;
      }

      let stat: fs.Stats;
      let raw: string;
      try {
        stat = fs.statSync(lockPath);
        raw = fs.readFileSync(lockPath, 'utf8').trim();
      } catch {
        // Vanished between openSync and stat; retry once.
        continue;
      }

      const pid = Number.parseInt(raw, 10);
      if (Number.isInteger(pid) && pid > 0) {
        const status = isProcessAlive(pid);
        if (status === 'alive' || status === 'denied') {
          throw new Error(
            `WhatsApp auth directory is already locked by another running process (PID ${pid}). Stop it before continuing.`
          );
        }
      } else if (Date.now() - stat.mtimeMs < EMPTY_LOCK_GRACE_MS) {
        throw new Error(
          'WhatsApp auth directory is currently locked by another process starting up.'
        );
      }

      // Only unlink stale lock if inode still matches what we inspected.
      try {
        const recheck = fs.statSync(lockPath);
        if (recheck.ino === stat.ino) {
          fs.unlinkSync(lockPath);
        }
      } catch {
        // Lost the race; next loop iteration will inspect the winner's lock.
      }
    }
  }

  throw new Error('WhatsApp auth directory is locked; retry after other process exits.');
}

export interface SerializedAuthState {
  state: AuthenticationState;
  saveCreds: () => Promise<void>;
  flush: () => Promise<void>;
}

/**
 * Wraps Baileys `useMultiFileAuthState` with a single serialized write queue
 * covering both `saveCreds()` and `state.keys.set()`, enforcing `0700`/`0600`
 * permissions after every write and exposing `flush()` for graceful shutdown.
 */
export async function createSerializedAuthState(
  authDir: string
): Promise<SerializedAuthState> {
  fs.mkdirSync(authDir, { recursive: true, mode: 0o700 });
  tightenAuthPermissions(authDir);

  const { state, saveCreds: rawSaveCreds } = await useMultiFileAuthState(authDir);
  let writeQueue: Promise<void> = Promise.resolve();

  const enqueue = (task: () => Promise<void>): Promise<void> => {
    const next = writeQueue
      .catch(() => {})
      .then(async () => {
        try {
          await task();
        } finally {
          tightenAuthPermissions(authDir);
        }
      });
    writeQueue = next.catch((error) => {
      const code = (error as NodeJS.ErrnoException)?.code;
      logger.error(
        code
          ? `Could not persist WhatsApp auth state (${code})`
          : 'Could not persist WhatsApp auth state'
      );
    });
    return next;
  };

  const rawKeysSet = state.keys.set.bind(state.keys);
  state.keys.set = (data) =>
    enqueue(async () => {
      await rawKeysSet(data);
    });

  const saveCreds = (): Promise<void> => enqueue(() => rawSaveCreds());
  const flush = (): Promise<void> => writeQueue;

  return { state, saveCreds, flush };
}

function isCredsFileRegistered(filePath: string): boolean {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return false;
    const creds = parsed as Record<string, unknown>;
    if (creds.registered === true) return true;
    const me = creds.me as Record<string, unknown> | undefined;
    return Boolean(
      typeof me?.id === 'string' &&
        me.id.length > 0 &&
        creds.account &&
        typeof creds.account === 'object'
    );
  } catch {
    return false;
  }
}

/**
 * Reads `creds.json` (falling back to `creds.json.bak` rotated by Baileys v7)
 * safely without throwing on missing or corrupt files. In Baileys v7, QR pairing
 * leaves `registered: false` while populating `me.id` and `account`.
 */
export function hasRegisteredCreds(authDir: string): boolean {
  return (
    isCredsFileRegistered(path.join(authDir, 'creds.json')) ||
    isCredsFileRegistered(path.join(authDir, 'creds.json.bak'))
  );
}
