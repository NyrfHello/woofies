import { readFileSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import type { StoredMessageRef } from '../creator/types.js';
import { getSleepDeferAt, isWithinSleepHours } from './schedule.js';
import { writeFileAtomic } from '../utils/atomicWrite.js';
import { logger } from '../utils/logger.js';

export interface PendingSleepReply {
  texts: string[];
  receivedAt: number;
  deliverAt: number;
  lastCreatorMessageAt: number;
  silentHours: number;
  attempts?: number;
  remainingChunks?: string[];
  remainingChunksForCount?: number;
  sentChunks?: string[];
  /** Aligned 1:1 with `texts` (null placeholders beyond MAX_STORED_MESSAGE_KEYS). */
  messageKeys?: Array<StoredMessageRef | null>;
  messageKeysRead?: boolean;
  /** Optional anchor preventing cross-creator delivery when WA_CREATOR_PHONE changes. */
  creatorKey?: string;
}

export type SleepDeliveryResult =
  | { status: 'done' }
  | {
      status: 'busy';
      retryAfterMs?: number;
      remainingChunks?: string[];
      sentChunks?: string[];
    }
  | { status: 'retry'; remainingChunks?: string[]; sentChunks?: string[] };

const MAX_STORED_MESSAGE_KEYS = 50;

const DEFAULT_PENDING_FILE = path.resolve(
  process.cwd(),
  'data',
  'creator-pending-sleep.json'
);

let cachedPending: PendingSleepReply | null | undefined;
let loadedFromPath: string | null = null;
let deliverTimer: ReturnType<typeof setTimeout> | null = null;
let deliverHandler:
  | ((
      pending: PendingSleepReply,
      isCurrent: () => boolean
    ) => Promise<SleepDeliveryResult>)
  | null = null;
let delivering = false;
let queueEpoch = 0;
const RETRY_DELAY_MS = 5 * 60_000;
const BUSY_RETRY_DELAY_MS = 30_000;
const MAX_DELIVERY_ATTEMPTS = 6;

function isValidStoredKey(value: unknown): value is StoredMessageRef {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.remoteJid === 'string' &&
    candidate.remoteJid.length > 0 &&
    typeof candidate.id === 'string' &&
    candidate.id.length > 0 &&
    typeof candidate.fromMe === 'boolean' &&
    (candidate.participant === undefined || typeof candidate.participant === 'string')
  );
}

function isValidPending(value: unknown): value is PendingSleepReply {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  const validAttempts =
    candidate.attempts === undefined ||
    (typeof candidate.attempts === 'number' &&
      Number.isFinite(candidate.attempts) &&
      candidate.attempts >= 0);
  const validChunks =
    candidate.remainingChunks === undefined ||
    (Array.isArray(candidate.remainingChunks) &&
      candidate.remainingChunks.every((item) => typeof item === 'string'));
  const validChunkCount =
    candidate.remainingChunksForCount === undefined ||
    (typeof candidate.remainingChunksForCount === 'number' &&
      Number.isInteger(candidate.remainingChunksForCount) &&
      candidate.remainingChunksForCount >= 1);
  const validSentChunks =
    candidate.sentChunks === undefined ||
    (Array.isArray(candidate.sentChunks) &&
      candidate.sentChunks.every((item) => typeof item === 'string'));
  const validMessageKeys =
    candidate.messageKeys === undefined ||
    (Array.isArray(candidate.messageKeys) &&
      candidate.messageKeys.every((item) => item === null || isValidStoredKey(item)));
  const validMessageKeysRead =
    candidate.messageKeysRead === undefined ||
    typeof candidate.messageKeysRead === 'boolean';
  const validCreatorKey =
    candidate.creatorKey === undefined || typeof candidate.creatorKey === 'string';
  return (
    Array.isArray(candidate.texts) &&
    candidate.texts.length > 0 &&
    candidate.texts.every((item) => typeof item === 'string') &&
    typeof candidate.receivedAt === 'number' &&
    Number.isFinite(candidate.receivedAt) &&
    typeof candidate.deliverAt === 'number' &&
    Number.isFinite(candidate.deliverAt) &&
    typeof candidate.lastCreatorMessageAt === 'number' &&
    Number.isFinite(candidate.lastCreatorMessageAt) &&
    typeof candidate.silentHours === 'number' &&
    Number.isFinite(candidate.silentHours) &&
    validAttempts &&
    validChunks &&
    validChunkCount &&
    validSentChunks &&
    validMessageKeys &&
    validMessageKeysRead &&
    validCreatorKey
  );
}

function loadPending(filePath: string): PendingSleepReply | null {
  try {
    const raw = readFileSync(filePath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    return isValidPending(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function savePending(filePath: string, pending: PendingSleepReply): void {
  try {
    writeFileAtomic(filePath, `${JSON.stringify(pending, null, 2)}\n`, {
      mode: 0o600,
    });
  } catch {
    logger.error('Could not save pending creator sleep reply');
  }
}

function deletePending(filePath: string): void {
  try {
    unlinkSync(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      logger.error('Could not clear pending creator sleep reply');
    }
  }
}

function getCached(filePath: string): PendingSleepReply | null {
  if (loadedFromPath !== filePath || cachedPending === undefined) {
    cachedPending = loadPending(filePath);
    loadedFromPath = filePath;
  }
  return cachedPending;
}

function clearTimer(): void {
  if (deliverTimer) {
    clearTimeout(deliverTimer);
    deliverTimer = null;
  }
}

function scheduleDelivery(filePath: string): void {
  clearTimer();
  const pending = getCached(filePath);
  if (!pending || !deliverHandler || delivering) {
    return;
  }

  const delay = Math.max(0, pending.deliverAt - Date.now());
  deliverTimer = setTimeout(() => {
    deliverTimer = null;
    void runDelivery(filePath);
  }, delay);
  deliverTimer.unref?.();
}

function handleRetry(
  filePath: string,
  processedCount: number,
  remainingChunks?: string[],
  sentChunks?: string[]
): void {
  const current = getCached(filePath);
  if (!current) return;

  const attempts = (current.attempts ?? 0) + 1;
  if (attempts >= MAX_DELIVERY_ATTEMPTS) {
    logger.error('Dropped pending creator sleep reply after max retries');
    cachedPending = null;
    deletePending(filePath);
    return;
  }

  const next: PendingSleepReply = {
    ...current,
    attempts,
    deliverAt: Date.now() + RETRY_DELAY_MS,
    ...(remainingChunks && remainingChunks.length > 0
      ? {
          remainingChunks,
          remainingChunksForCount: processedCount,
          ...(sentChunks && sentChunks.length > 0 ? { sentChunks } : {}),
        }
      : {}),
  };
  cachedPending = next;
  savePending(filePath, next);
}

async function runDelivery(filePath: string): Promise<void> {
  if (delivering || !deliverHandler) return;
  const pending = getCached(filePath);
  if (!pending) return;

  const startEpoch = queueEpoch;
  const isCurrent = (): boolean => queueEpoch === startEpoch;
  const processedCount = Math.min(
    pending.texts.length,
    pending.remainingChunks && pending.remainingChunks.length > 0
      ? (pending.remainingChunksForCount ?? pending.texts.length)
      : pending.texts.length
  );

  delivering = true;
  try {
    const result = await deliverHandler(pending, isCurrent);
    if (!isCurrent()) {
      return;
    }

    const current = getCached(filePath);
    if (!current) {
      return;
    }

    if (result.status === 'done') {
      if (current.texts.length > processedCount) {
        const slicedKeys = current.messageKeys
          ? current.messageKeys.slice(processedCount)
          : undefined;
        const hasAnyKey = Boolean(slicedKeys?.some((item) => item !== null));
        const now = Date.now();
        const nextDeliverAt =
          current.deliverAt > now
            ? current.deliverAt
            : isWithinSleepHours(now)
              ? getSleepDeferAt(now)
              : now;
        const remaining: PendingSleepReply = {
          ...current,
          texts: current.texts.slice(processedCount),
          deliverAt: nextDeliverAt,
          attempts: 0,
          remainingChunks: undefined,
          remainingChunksForCount: undefined,
          sentChunks: undefined,
          messageKeys: hasAnyKey ? slicedKeys : undefined,
          messageKeysRead: undefined,
        };
        cachedPending = remaining;
        savePending(filePath, remaining);
      } else {
        cachedPending = null;
        deletePending(filePath);
      }
      return;
    }

    if (result.status === 'busy') {
      const next: PendingSleepReply = {
        ...current,
        deliverAt: Date.now() + (result.retryAfterMs ?? BUSY_RETRY_DELAY_MS),
        ...(result.remainingChunks && result.remainingChunks.length > 0
          ? {
              remainingChunks: result.remainingChunks,
              remainingChunksForCount: processedCount,
              ...(result.sentChunks && result.sentChunks.length > 0
                ? { sentChunks: result.sentChunks }
                : {}),
            }
          : {}),
      };
      cachedPending = next;
      savePending(filePath, next);
      return;
    }

    handleRetry(filePath, processedCount, result.remainingChunks, result.sentChunks);
  } catch {
    logger.error('Pending creator sleep reply delivery failed');
    if (isCurrent()) {
      handleRetry(filePath, processedCount);
    }
  } finally {
    delivering = false;
    scheduleDelivery(filePath);
  }
}

/** True when a creator DM is currently deferred until morning. */
export function hasPendingSleepReply(filePath = DEFAULT_PENDING_FILE): boolean {
  return Boolean(getCached(filePath));
}

/** True when part of the deferred sleep reply has already been sent to Discord. */
export function hasPartialSleepReply(filePath = DEFAULT_PENDING_FILE): boolean {
  const pending = getCached(filePath);
  return Boolean(
    pending &&
      ((pending.remainingChunks && pending.remainingChunks.length > 0) ||
        (pending.sentChunks && pending.sentChunks.length > 0))
  );
}

/** Marks any stored deferred message keys as already read (blue-ticked). */
export function markSleepMessageKeysRead(
  filePath = DEFAULT_PENDING_FILE
): void {
  const current = getCached(filePath);
  if (!current || current.messageKeysRead) return;
  const next: PendingSleepReply = { ...current, messageKeysRead: true };
  cachedPending = next;
  savePending(filePath, next);
}

/** Saves or appends a creator DM deferred during sleep hours. */
export function enqueuePendingSleepReply(
  text: string,
  meta: {
    deliverAt: number;
    lastCreatorMessageAt: number;
    silentHours: number;
    now?: number;
    storedKey?: StoredMessageRef;
    creatorKey?: string;
  },
  filePath = DEFAULT_PENDING_FILE
): PendingSleepReply {
  const existing = getCached(filePath);
  const now = meta.now ?? Date.now();
  let next: PendingSleepReply;
  if (
    existing &&
    (!meta.creatorKey || !existing.creatorKey || existing.creatorKey === meta.creatorKey)
  ) {
    let messageKeys = existing.messageKeys;
    if (messageKeys || meta.storedKey) {
      const padded: Array<StoredMessageRef | null> = messageKeys
        ? [...messageKeys]
        : [];
      while (padded.length < existing.texts.length) {
        padded.push(null);
      }
      const nonNullCount = padded.filter((item) => item !== null).length;
      padded.push(
        meta.storedKey && nonNullCount < MAX_STORED_MESSAGE_KEYS
          ? meta.storedKey
          : null
      );
      messageKeys = padded;
    }
    next = {
      ...existing,
      texts: [...existing.texts, text],
      deliverAt: existing.deliverAt > now ? existing.deliverAt : meta.deliverAt,
      ...(messageKeys ? { messageKeys } : {}),
      ...(meta.creatorKey ? { creatorKey: meta.creatorKey } : {}),
    };
  } else {
    next = {
      texts: [text],
      receivedAt: now,
      deliverAt: meta.deliverAt,
      lastCreatorMessageAt: meta.lastCreatorMessageAt,
      silentHours: meta.silentHours,
      attempts: 0,
      ...(meta.storedKey ? { messageKeys: [meta.storedKey] } : {}),
      ...(meta.creatorKey ? { creatorKey: meta.creatorKey } : {}),
    };
  }

  cachedPending = next;
  loadedFromPath = filePath;
  savePending(filePath, next);
  scheduleDelivery(filePath);
  return next;
}

/** Removes and returns any deferred sleep messages (used when an urgent DM arrives). */
export function consumePendingSleepReply(
  filePath = DEFAULT_PENDING_FILE
): PendingSleepReply | null {
  const existing = getCached(filePath);
  if (!existing) return null;

  queueEpoch += 1;
  clearTimer();
  cachedPending = null;
  deletePending(filePath);
  return existing;
}

/** Registers the morning delivery callback and resumes any persisted sleep queue. */
export function startPendingSleepReplies(
  handler: (
    pending: PendingSleepReply,
    isCurrent: () => boolean
  ) => Promise<SleepDeliveryResult>,
  filePath = DEFAULT_PENDING_FILE
): void {
  deliverHandler = handler;
  scheduleDelivery(filePath);
}

/** Stops the morning delivery timer during shutdown without deleting queued replies. */
export function stopPendingSleepReplies(): void {
  queueEpoch += 1;
  clearTimer();
  deliverHandler = null;
}
