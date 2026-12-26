import { readFileSync, unlinkSync } from 'node:fs';
import path from 'node:path';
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
}

export type SleepDeliveryResult =
  | { status: 'done' }
  | { status: 'busy'; retryAfterMs?: number }
  | { status: 'retry'; remainingChunks?: string[] };

const DEFAULT_PENDING_FILE = path.resolve(
  process.cwd(),
  'data',
  'creator-pending-sleep.json'
);

let cachedPending: PendingSleepReply | null | undefined;
let loadedFromPath: string | null = null;
let deliverTimer: ReturnType<typeof setTimeout> | null = null;
let deliverHandler:
  | ((pending: PendingSleepReply) => Promise<SleepDeliveryResult>)
  | null = null;
let delivering = false;
const RETRY_DELAY_MS = 5 * 60_000;
const BUSY_RETRY_DELAY_MS = 30_000;
const MAX_DELIVERY_ATTEMPTS = 6;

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
    validChunks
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
    writeFileAtomic(filePath, `${JSON.stringify(pending, null, 2)}\n`);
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
  remainingChunks?: string[]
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
      ? { remainingChunks }
      : {}),
  };
  cachedPending = next;
  savePending(filePath, next);
}

async function runDelivery(filePath: string): Promise<void> {
  if (delivering || !deliverHandler) return;
  const pending = getCached(filePath);
  if (!pending) return;

  delivering = true;
  try {
    const result = await deliverHandler(pending);
    if (result.status === 'done') {
      const current = getCached(filePath);
      if (current === pending) {
        cachedPending = null;
        deletePending(filePath);
      } else if (current && current.texts.length > pending.texts.length) {
        const remaining: PendingSleepReply = {
          ...current,
          texts: current.texts.slice(pending.texts.length),
          attempts: 0,
          remainingChunks: undefined,
        };
        cachedPending = remaining;
        savePending(filePath, remaining);
      }
      return;
    }

    if (result.status === 'busy') {
      const current = getCached(filePath);
      if (current) {
        current.deliverAt = Date.now() + (result.retryAfterMs ?? BUSY_RETRY_DELAY_MS);
        savePending(filePath, current);
      }
      return;
    }

    handleRetry(filePath, result.remainingChunks);
  } catch {
    logger.error('Pending creator sleep reply delivery failed');
    handleRetry(filePath);
  } finally {
    delivering = false;
    scheduleDelivery(filePath);
  }
}

/** True when a creator DM is currently deferred until morning. */
export function hasPendingSleepReply(filePath = DEFAULT_PENDING_FILE): boolean {
  return Boolean(getCached(filePath));
}

/** Saves or appends a creator DM deferred during sleep hours. */
export function enqueuePendingSleepReply(
  text: string,
  meta: {
    deliverAt: number;
    lastCreatorMessageAt: number;
    silentHours: number;
    now?: number;
  },
  filePath = DEFAULT_PENDING_FILE
): PendingSleepReply {
  const existing = getCached(filePath);
  const next: PendingSleepReply = existing
    ? {
        ...existing,
        texts: [...existing.texts, text],
      }
    : {
        texts: [text],
        receivedAt: meta.now ?? Date.now(),
        deliverAt: meta.deliverAt,
        lastCreatorMessageAt: meta.lastCreatorMessageAt,
        silentHours: meta.silentHours,
        attempts: 0,
      };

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

  clearTimer();
  cachedPending = null;
  deletePending(filePath);
  return existing;
}

/** Registers the morning delivery callback and resumes any persisted sleep queue. */
export function startPendingSleepReplies(
  handler: (pending: PendingSleepReply) => Promise<SleepDeliveryResult>,
  filePath = DEFAULT_PENDING_FILE
): void {
  deliverHandler = handler;
  scheduleDelivery(filePath);
}

/** Stops the morning delivery timer during shutdown. */
export function stopPendingSleepReplies(): void {
  clearTimer();
  deliverHandler = null;
}
