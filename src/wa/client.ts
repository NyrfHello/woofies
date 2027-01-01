import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  proto,
  type BaileysEventMap,
  type WAMessage,
  type WAMessageKey,
  type WASocket,
} from 'baileys';
import pino from 'pino';
import { config } from '../config.js';
import type {
  CreatorDmAdapter,
  CreatorTransport,
  StoredMessageRef,
} from '../creator/types.js';
import {
  handleCreatorInbound,
  handleCreatorTypingStarted,
  handleCreatorTypingStopped,
  initCreatorSleepDelivery,
  registerCreatorDmAdapter,
  stopCreatorDmEngine,
} from '../creator/dmEngine.js';
import {
  getLastCreatorMessageAt,
  noteCreatorReadReceipt,
  startCreatorCheckins,
} from '../creatorCheckins.js';
import { recordError } from '../stats.js';
import { logger } from '../utils/logger.js';
import {
  acquireAuthLock,
  assertSafeAuthDir,
  createSerializedAuthState,
  hasRegisteredCreds,
  type SerializedAuthState,
} from './authLock.js';
import { executeWaSecretCommand, matchWaSecretCommand } from './commands.js';
import { formatMarkdownForWhatsApp } from './format.js';
import {
  isIgnoredWaJid,
  stripDeviceSuffix,
  WaCreatorIdentityResolver,
} from './jid.js';
import {
  isFreshInboundMessage,
  parseWaIncomingMessage,
  safeWaPromptText,
  toUnixMs,
} from './messageParser.js';
import {
  getWaAfterReadPauseMs,
  getWaPreOpenDelayMs,
  randomInRange,
  runProactiveComposing,
  WA_COMPOSING_REFRESH_MS,
  WA_ONLINE_LINGER_MS,
  WA_PROACTIVE_COMPOSING_MS,
  WaPresenceController,
} from './presence.js';

const MAX_INBOUND_AGE_MS = 5 * 60_000;
const VERSION_FETCH_TIMEOUT_MS = 5_000;
const SHUTDOWN_FLUSH_TIMEOUT_MS = 3_000;
const MAX_BAD_SESSION_ATTEMPTS = 3;
const MAX_RESTART_REQUIRED_ATTEMPTS = 5;
const RESTART_REQUIRED_BACKOFF_MS = [1_000, 2_000, 5_000, 15_000, 30_000] as const;
const MAX_SENT_IDS = 500;
const MAX_SEEN_IDS = 500;
const MAX_OUTBOUND_CACHE = 200;
const BACKOFF_STEPS_MS = [2_000, 5_000, 10_000, 30_000, 60_000] as const;
const SUBSCRIBED_EVENTS: Array<keyof BaileysEventMap> = [
  'connection.update',
  'creds.update',
  'messages.upsert',
  'messages.update',
  'presence.update',
];

export interface DisconnectDecision {
  action: 'park' | 'reconnect';
  delayMs?: number;
  reason: string;
}

/** Classifies Baileys disconnect status codes into park-idle vs reconnect with backoff. */
export function classifyWaDisconnect(
  statusCode: number | undefined,
  badSessionAttempts: number
): DisconnectDecision {
  if (statusCode === DisconnectReason.loggedOut) {
    return { action: 'park', reason: 'WhatsApp session logged out (401); run wa:login to re-pair' };
  }
  if (statusCode === DisconnectReason.forbidden) {
    return { action: 'park', reason: 'WhatsApp account forbidden/restricted (403)' };
  }
  if (statusCode === 405) {
    return { action: 'park', reason: 'WhatsApp Web version rejected (405); update baileys' };
  }
  if (statusCode === DisconnectReason.multideviceMismatch) {
    return { action: 'park', reason: 'WhatsApp multidevice mismatch (411); re-pair via wa:login' };
  }
  if (statusCode === DisconnectReason.connectionReplaced) {
    return { action: 'park', reason: 'WhatsApp session replaced by another login (440)' };
  }
  if (statusCode === DisconnectReason.badSession) {
    if (badSessionAttempts > MAX_BAD_SESSION_ATTEMPTS) {
      return { action: 'park', reason: 'WhatsApp bad session (500) repeated; re-pair via wa:login' };
    }
  }
  if (statusCode === DisconnectReason.restartRequired) {
    if (badSessionAttempts > MAX_RESTART_REQUIRED_ATTEMPTS) {
      return {
        action: 'park',
        reason: 'WhatsApp restartRequired (515) repeated; stopping to avoid reconnect loop',
      };
    }
    const idx = Math.min(
      Math.max(badSessionAttempts - 1, 0),
      RESTART_REQUIRED_BACKOFF_MS.length - 1
    );
    return {
      action: 'reconnect',
      delayMs: RESTART_REQUIRED_BACKOFF_MS[idx],
      reason: 'restart required (515)',
    };
  }

  const index = Math.min(Math.max(badSessionAttempts - 1, 0), BACKOFF_STEPS_MS.length - 1);
  const jitter = Math.floor(Math.random() * 1_000);
  return {
    action: 'reconnect',
    delayMs: BACKOFF_STEPS_MS[index] + jitter,
    reason: `transient disconnect (${statusCode ?? 'unknown'})`,
  };
}

class BoundedIdSet {
  private readonly maxSize: number;
  private readonly set = new Set<string>();
  private readonly queue: string[] = [];

  constructor(maxSize: number) {
    this.maxSize = maxSize;
  }

  has(id: string): boolean {
    return this.set.has(id);
  }

  add(id: string): void {
    if (this.set.has(id)) return;
    this.set.add(id);
    this.queue.push(id);
    while (this.queue.length > this.maxSize) {
      const oldest = this.queue.shift();
      if (oldest !== undefined) this.set.delete(oldest);
    }
  }
}

class BoundedMessageCache {
  private readonly maxSize: number;
  private readonly map = new Map<string, proto.IMessage>();

  constructor(maxSize: number) {
    this.maxSize = maxSize;
  }

  get(id: string): proto.IMessage | undefined {
    return this.map.get(id);
  }

  set(id: string, message: proto.IMessage): void {
    if (this.map.has(id)) {
      this.map.delete(id);
    }
    this.map.set(id, message);
    while (this.map.size > this.maxSize) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
  }
}

function getDisconnectStatusCode(lastDisconnect: unknown): number | undefined {
  if (!lastDisconnect || typeof lastDisconnect !== 'object') return undefined;
  const err = (lastDisconnect as { error?: { output?: { statusCode?: unknown } } }).error;
  const code = err?.output?.statusCode;
  return typeof code === 'number' && Number.isFinite(code) ? code : undefined;
}

async function fetchWaVersionSafe(): Promise<[number, number, number] | undefined> {
  let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
  try {
    const result = await Promise.race([
      fetchLatestBaileysVersion(),
      new Promise<never>((_, reject) => {
        timeoutHandle = setTimeout(
          () => reject(new Error('version fetch timeout')),
          VERSION_FETCH_TIMEOUT_MS
        );
        timeoutHandle.unref?.();
      }),
    ]);
    return result.version;
  } catch {
    logger.info('Could not fetch latest WA Web version; using Baileys default');
    return undefined;
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
  }
}

function detachSocket(sock: WASocket | null): void {
  if (!sock) return;
  for (const event of SUBSCRIBED_EVENTS) {
    try {
      sock.ev.removeAllListeners(event);
    } catch {
      // Ignore cleanup errors.
    }
  }
  try {
    sock.end(undefined);
  } catch {
    // Ignore close errors.
  }
}

const startedAtMs = Date.now();
let shuttingDown = false;
let connected = false;
let activeSock: WASocket | null = null;
let authState: SerializedAuthState | null = null;
let releaseLock: (() => void) | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempts = 0;
let badSessionAttempts = 0;
let restartRequiredAttempts = 0;
let lastInboundCreatorAt = 0;
let presenceArrivalSeq = 0;
let lastAppliedCreatorPresenceSeq = 0;
let resolver: WaCreatorIdentityResolver | null = null;
const sentMessageIds = new BoundedIdSet(MAX_SENT_IDS);
const seenInboundIds = new BoundedIdSet(MAX_SEEN_IDS);
const outboundMessages = new BoundedMessageCache(MAX_OUTBOUND_CACHE);

const presence = new WaPresenceController(async (status) => {
  if (!activeSock || !connected) return;
  await activeSock.sendPresenceUpdate(status);
}, config.wa.presenceSync);

function parkIdle(message: string): void {
  logger.error(message);
  // Keep shared stats.json generic so public Discord commands never expose paths or WA session state.
  recordError('WhatsApp session requires attention');
  connected = false;
  presence.stop();
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

async function safeSendPresenceUpdate(
  type: 'composing' | 'paused',
  jid: string
): Promise<void> {
  if (!activeSock || !connected) return;
  try {
    await activeSock.sendPresenceUpdate(type, jid);
  } catch {
    // Presence failures must never break replies.
  }
}

async function sendFormattedTextTo(jid: string, text: string): Promise<string | undefined> {
  if (!activeSock || !connected) {
    throw new Error('WhatsApp socket is not connected');
  }
  const formatted = formatMarkdownForWhatsApp(text);
  const expiration = resolver?.getEphemeralExpiration() ?? 0;
  const options = expiration > 0 ? { ephemeralExpiration: expiration } : undefined;
  const sent = await activeSock.sendMessage(
    jid,
    { text: formatted, linkPreview: null },
    options
  );
  const sentId = sent?.key?.id;
  if (sentId) {
    sentMessageIds.add(sentId);
    if (sent?.message) {
      outboundMessages.set(sentId, sent.message);
    }
    return sentId;
  }
  return undefined;
}

async function sendStickerTo(
  jid: string,
  sticker: { buffer: Buffer; isAnimated: boolean }
): Promise<string | undefined> {
  if (!activeSock || !connected) {
    throw new Error('WhatsApp socket is not connected');
  }
  const expiration = resolver?.getEphemeralExpiration() ?? 0;
  const options = expiration > 0 ? { ephemeralExpiration: expiration } : undefined;
  const sent = await activeSock.sendMessage(
    jid,
    { sticker: sticker.buffer, isAnimated: sticker.isAnimated },
    options
  );
  const sentId = sent?.key?.id;
  if (sentId) {
    sentMessageIds.add(sentId);
    if (sent?.message) {
      outboundMessages.set(sentId, sent.message);
    }
    return sentId;
  }
  return undefined;
}

async function safeReadKeys(keys: WAMessageKey[]): Promise<void> {
  if (!config.wa.readReceipts || !activeSock || !connected || keys.length === 0) {
    return;
  }
  try {
    await activeSock.readMessages(keys);
  } catch {
    // Ignore transient read receipt errors.
  }
}

async function safeDeliverReceipt(key: WAMessageKey, sock: WASocket): Promise<void> {
  if (!connected || sock !== activeSock || shuttingDown || presence.isOnline()) {
    return;
  }
  if (!key.remoteJid || !key.id) {
    return;
  }
  try {
    // Untyped delivery receipt upgrades sender's single tick to double grey tick
    // without switching presence online or sending a blue read receipt.
    await sock.sendReceipt(key.remoteJid, key.participant ?? undefined, [key.id], undefined);
  } catch {
    // Ignore transient delivery receipt errors.
  }
}

async function subscribeCreatorPresence(jid: string): Promise<void> {
  if (!activeSock || !connected || !jid) return;
  try {
    await activeSock.presenceSubscribe(jid);
  } catch {
    // Typing indicator subscription is best-effort.
  }
}

function createWaCreatorTransport(): CreatorTransport {
  return {
    isConnected: () => connected && Boolean(activeSock),
    async sendText(text: string): Promise<string | undefined> {
      if (!resolver) throw new Error('WhatsApp identity resolver unavailable');
      return sendFormattedTextTo(resolver.getPreferredSendJid(), text);
    },
    async hasCreatorRepliedSince(timestampMs: number): Promise<boolean> {
      return Math.max(lastInboundCreatorAt, getLastCreatorMessageAt()) > timestampMs;
    },
    async beforeSendProactive(shouldCancel: () => boolean): Promise<boolean> {
      if (!resolver || !connected || !activeSock) return false;
      const targetJid = resolver.getPreferredSendJid();
      await presence.beginSession();
      let completed = false;
      try {
        completed = await runProactiveComposing({
          durationMs: randomInRange(WA_PROACTIVE_COMPOSING_MS),
          refreshMs: WA_COMPOSING_REFRESH_MS,
          sendComposing: () => safeSendPresenceUpdate('composing', targetJid),
          sendPaused: () => safeSendPresenceUpdate('paused', targetJid),
          shouldCancel,
        });
      } catch (error) {
        presence.endSession(0);
        throw error;
      }
      if (!completed) {
        presence.endSession(0);
        return false;
      }
      return true;
    },
    afterSendProactive(): void {
      presence.endSession(randomInRange(WA_ONLINE_LINGER_MS));
    },
  };
}

function createWaCreatorDmAdapter(): CreatorDmAdapter<WAMessage> {
  return {
    conversationKey: config.creatorMemoryKey,
    rateLimitKey: config.creatorMemoryKey,
    isConnected: () => connected && Boolean(activeSock),
    supportsReadReceipts: () =>
      config.wa.readReceipts && connected && Boolean(activeSock),
    isSessionActive: () => presence.isInActiveSession(),
    getPreOpenDelayMs: (isUrgent, isActiveChat) =>
      getWaPreOpenDelayMs(isUrgent, isActiveChat),
    getAfterReadPauseMs: (isUrgent, isActiveChat) =>
      getWaAfterReadPauseMs(isUrgent, isActiveChat),
    async sendText(text: string): Promise<string | undefined> {
      if (!resolver) throw new Error('WhatsApp identity resolver unavailable');
      return sendFormattedTextTo(resolver.getPreferredSendJid(), text);
    },
    ...(config.wa.stickersEnabled
      ? {
          async sendSticker(sticker: {
            buffer: Buffer;
            isAnimated: boolean;
          }): Promise<string | undefined> {
            if (!resolver) throw new Error('WhatsApp identity resolver unavailable');
            return sendStickerTo(resolver.getPreferredSendJid(), sticker);
          },
        }
      : {}),
    async sendTyping(): Promise<void> {
      if (!resolver) return;
      await safeSendPresenceUpdate('composing', resolver.getPreferredSendJid());
    },
    async sendTypingPaused(): Promise<void> {
      if (!resolver) return;
      await safeSendPresenceUpdate('paused', resolver.getPreferredSendJid());
    },
    async react(ref: WAMessage, emoji: string): Promise<void> {
      if (!activeSock || !connected) return;
      // Always react on the exact remoteJid from the target message key.
      const targetJid = ref.key.remoteJid ?? resolver?.getPreferredSendJid();
      if (!targetJid) return;
      await activeSock.sendMessage(targetJid, {
        react: { text: emoji, key: ref.key },
      });
    },
    async onBatchOpened(
      refs: WAMessage[],
      storedKeys?: StoredMessageRef[]
    ): Promise<void> {
      await presence.beginSession();
      if (!config.wa.readReceipts || !resolver) return;

      const rawKeys: WAMessageKey[] = [];
      for (const ref of refs) {
        if (ref?.key?.id && ref.key.remoteJid) {
          rawKeys.push(ref.key);
        }
      }
      for (const stored of storedKeys ?? []) {
        if (stored?.id && stored.remoteJid) {
          rawKeys.push({
            remoteJid: stored.remoteJid,
            id: stored.id,
            fromMe: stored.fromMe,
            ...(stored.participant ? { participant: stored.participant } : {}),
          });
        }
      }

      const verified: WAMessageKey[] = [];
      const seen = new Set<string>();
      for (const key of rawKeys) {
        if (!key.id || seen.has(key.id)) continue;
        if (await resolver.isCreatorChat(key.remoteJid)) {
          seen.add(key.id);
          verified.push(key);
        }
      }
      await safeReadKeys(verified);
    },
    onReplySent(): void {
      presence.endSession(randomInRange(WA_ONLINE_LINGER_MS));
    },
  };
}

function scheduleReconnect(delayMs: number): void {
  if (shuttingDown) return;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
  }
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (!shuttingDown) {
      void connectSocket();
    }
  }, delayMs);
  reconnectTimer.unref?.();
}

async function handleInboundMessage(msg: WAMessage, sock: WASocket): Promise<void> {
  if (!resolver || sock !== activeSock || shuttingDown) return;
  if (msg.key.fromMe) return;
  if (msg.key.id && sentMessageIds.has(msg.key.id)) return;

  const tsMs = toUnixMs(msg.messageTimestamp);
  if (!isFreshInboundMessage(tsMs, MAX_INBOUND_AGE_MS)) return;

  const prevLid = resolver.getKnownLid();
  const isCreator = await resolver.isCreatorChat(
    msg.key.remoteJid,
    msg.key.remoteJidAlt,
    async (lid) => sock.signalRepository?.lidMapping?.getPNForLID?.(lid)
  );
  if (sock !== activeSock || shuttingDown) return;
  if (!isCreator) return;

  const newLid = resolver.getKnownLid();
  if (newLid && newLid !== prevLid) {
    void subscribeCreatorPresence(newLid);
  }

  const msgId = msg.key.id;
  if (!msgId) return;
  if (seenInboundIds.has(msgId)) return;
  seenInboundIds.add(msgId);

  const parsed = parseWaIncomingMessage(msg.message);
  if (!parsed) return;

  if (parsed.ephemeralExpiration !== undefined) {
    resolver.setEphemeralExpiration(parsed.ephemeralExpiration);
  }
  if (parsed.ignored || !parsed.text) return;

  const cmd = matchWaSecretCommand(parsed.text);
  if (cmd) {
    await safeDeliverReceipt(msg.key, sock);
    await safeReadKeys([msg.key]);
    const replyJid = msg.key.remoteJid ?? resolver.getPreferredSendJid();
    await executeWaSecretCommand(cmd, {
      sendReply: async (text) => {
        await sendFormattedTextTo(replyJid, text);
      },
      isConnected: () => connected && Boolean(activeSock),
      startedAtMs,
    });
    return;
  }

  lastInboundCreatorAt = Date.now();
  const cleanText = safeWaPromptText(parsed.text, 4_000);
  if (!cleanText) return;
  await safeDeliverReceipt(msg.key, sock);
  if (sock !== activeSock || shuttingDown) return;
  const cleanReplyContext = parsed.replyContext
    ? safeWaPromptText(parsed.replyContext, 800) || undefined
    : undefined;
  const storedKey: StoredMessageRef | undefined =
    msg.key.remoteJid && msg.key.id
      ? {
          remoteJid: msg.key.remoteJid,
          id: msg.key.id,
          fromMe: Boolean(msg.key.fromMe),
          ...(msg.key.participant ? { participant: msg.key.participant } : {}),
        }
      : undefined;

  handleCreatorInbound({
    ref: msg,
    text: cleanText,
    replyContext: cleanReplyContext,
    storedKey,
  });
}

async function connectSocket(): Promise<void> {
  if (shuttingDown || !authState || !resolver) return;

  const version = await fetchWaVersionSafe();
  if (shuttingDown || !authState || !resolver) return;

  const previous = activeSock;
  activeSock = null;
  detachSocket(previous);

  const sock = makeWASocket({
    ...(version ? { version } : {}),
    auth: authState.state,
    logger: pino({ level: 'silent' }),
    markOnlineOnConnect: false,
    syncFullHistory: false,
    shouldSyncHistoryMessage: (history) =>
      history.syncType !== proto.HistorySync.HistorySyncType.FULL,
    shouldIgnoreJid: isIgnoredWaJid,
    generateHighQualityLinkPreview: false,
    defaultQueryTimeoutMs: 25_000,
    getMessage: async (key) => {
      return key.id ? outboundMessages.get(key.id) : undefined;
    },
  });

  activeSock = sock;
  sock.ws?.on?.('error', () => {
    logger.error('WhatsApp WebSocket error');
  });

  sock.ev.on('creds.update', () => {
    void authState?.saveCreds().catch(() => {});
  });

  sock.ev.on('connection.update', (update) => {
    if (sock !== activeSock || shuttingDown) return;

    if (update.connection === 'open') {
      connected = true;
      reconnectAttempts = 0;
      badSessionAttempts = 0;
      restartRequiredAttempts = 0;
      const adapter = createWaCreatorDmAdapter();
      const transport = createWaCreatorTransport();
      registerCreatorDmAdapter(adapter);
      startCreatorCheckins(transport);
      initCreatorSleepDelivery(adapter);
      void subscribeCreatorPresence(resolver!.getPreferredSendJid());
      logger.info('WhatsApp bot is online');
      return;
    }

    if (update.connection === 'close') {
      connected = false;
      presence.stop();
      const code = getDisconnectStatusCode(update.lastDisconnect);
      if (code === DisconnectReason.badSession) {
        badSessionAttempts += 1;
        restartRequiredAttempts = 0;
      } else if (code === DisconnectReason.restartRequired) {
        restartRequiredAttempts += 1;
        badSessionAttempts = 0;
      } else {
        badSessionAttempts = 0;
        restartRequiredAttempts = 0;
      }
      reconnectAttempts += 1;
      const attempts =
        code === DisconnectReason.badSession
          ? badSessionAttempts
          : code === DisconnectReason.restartRequired
            ? restartRequiredAttempts
            : reconnectAttempts;
      const decision = classifyWaDisconnect(code, attempts);
      if (decision.action === 'park') {
        parkIdle(decision.reason);
        return;
      }
      logger.info(`WhatsApp reconnecting in ${decision.delayMs}ms (${decision.reason})`);
      scheduleReconnect(decision.delayMs ?? 5_000);
    }
  });

  sock.ev.on('messages.upsert', async (upsert) => {
    if (sock !== activeSock || shuttingDown || upsert.type !== 'notify') return;
    for (const msg of upsert.messages) {
      if (sock !== activeSock || shuttingDown) return;
      try {
        await handleInboundMessage(msg, sock);
      } catch {
        logger.error('WhatsApp message handler failed');
      }
    }
  });

  sock.ev.on('messages.update', async (updates) => {
    if (sock !== activeSock || shuttingDown || !resolver) return;
    for (const entry of updates) {
      if (sock !== activeSock || shuttingDown) return;
      try {
        const msgId = entry.key?.id;
        const status = entry.update?.status;
        if (
          !msgId ||
          entry.key?.fromMe !== true ||
          !sentMessageIds.has(msgId) ||
          typeof status !== 'number' ||
          status < proto.WebMessageInfo.Status.READ
        ) {
          continue;
        }
        const matched = await resolver.isCreatorChat(
          entry.key.remoteJid,
          undefined,
          async (lid) => sock.signalRepository?.lidMapping?.getPNForLID?.(lid)
        );
        if (!matched || sock !== activeSock || shuttingDown) {
          continue;
        }
        noteCreatorReadReceipt(msgId, Date.now());
      } catch {
        logger.error('WhatsApp message status update handler failed');
      }
    }
  });

  sock.ev.on('presence.update', async (update) => {
    if (sock !== activeSock || shuttingDown || !resolver) return;
    const arrivalSeq = (presenceArrivalSeq += 1);
    const idMatch = await resolver.isCreatorChat(update.id);
    let matchedState: string | undefined;

    if (update.presences) {
      for (const [jid, data] of Object.entries(update.presences)) {
        if (
          idMatch ||
          (await resolver.isCreatorChat(stripDeviceSuffix(jid)))
        ) {
          matchedState = data?.lastKnownPresence;
          break;
        }
      }
    }
    if (!matchedState || sock !== activeSock || shuttingDown) return;
    // Strangers never bump lastAppliedCreatorPresenceSeq, while older creator events are dropped.
    if (arrivalSeq < lastAppliedCreatorPresenceSeq) return;
    lastAppliedCreatorPresenceSeq = arrivalSeq;

    if (matchedState === 'composing' || matchedState === 'recording') {
      handleCreatorTypingStarted();
      presence.holdWhileCreatorTyping();
    } else if (
      matchedState === 'paused' ||
      matchedState === 'available' ||
      matchedState === 'unavailable'
    ) {
      handleCreatorTypingStopped();
    }
  });
}

/** Starts the WhatsApp runtime (parks idle without crash-looping if unpaired). */
export async function startWhatsAppBot(): Promise<void> {
  shuttingDown = false;
  assertSafeAuthDir(config.wa.authDir);
  releaseLock = acquireAuthLock(config.wa.authDir);
  try {
    resolver = new WaCreatorIdentityResolver(config.wa.creatorPhone);

    if (!hasRegisteredCreds(config.wa.authDir)) {
      parkIdle(
        'WhatsApp auth is missing or not registered; run "npm run wa:login" from /srv/bot before starting mainmode=1'
      );
      return;
    }

    authState = await createSerializedAuthState(config.wa.authDir);
    if (shuttingDown) return;
    await connectSocket();
  } catch (error) {
    if (releaseLock) {
      releaseLock();
      releaseLock = null;
    }
    throw error;
  }
}

/** Gracefully stops WhatsApp without ever calling `sock.logout()`. */
export async function stopWhatsAppBot(): Promise<void> {
  shuttingDown = true;
  connected = false;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  stopCreatorDmEngine();
  presence.stop();

  const sock = activeSock;
  activeSock = null;
  detachSocket(sock);

  if (authState) {
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        authState.flush(),
        new Promise<void>((resolve) => {
          flushTimer = setTimeout(resolve, SHUTDOWN_FLUSH_TIMEOUT_MS);
          flushTimer.unref?.();
        }),
      ]);
    } finally {
      if (flushTimer) clearTimeout(flushTimer);
    }
    authState = null;
  }

  if (releaseLock) {
    releaseLock();
    releaseLock = null;
  }
}
