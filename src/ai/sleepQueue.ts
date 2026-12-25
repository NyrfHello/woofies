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
}

const DEFAULT_PENDING_FILE = path.resolve(
  process.cwd(),
  'data',
  'creator-pending-sleep.json'
);

let cachedPending: PendingSleepReply | null | undefined;
let loadedFromPath: string | null = null;
let deliverTimer: ReturnType<typeof setTimeout> | null = null;
let deliverHandler: ((pending: PendingSleepReply) => Promise<boolean>) | null =
  null;
let delivering = false;
const RETRY_DELAY_MS = 5 * 60_000;

function isValidPending(value: unknown): value is PendingSleepReply {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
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
    Number.isFinite(candidate.silentHours)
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

async function runDelivery(filePath: string): Promise<void> {
  if (delivering || !deliverHandler) return;
  const pending = getCached(filePath);
  if (!pending) return;

  delivering = true;
  try {
    const delivered = await deliverHandler(pending);
    if (delivered) {
      const current = getCached(filePath);
      if (current === pending) {
        cachedPending = null;
        deletePending(filePath);
      } else if (current && current.texts.length > pending.texts.length) {
        const remaining: PendingSleepReply = {
          ...current,
          texts: current.texts.slice(pending.texts.length),
        };
        cachedPending = remaining;
        savePending(filePath, remaining);
      }
      return;
    }

    const current = getCached(filePath);
    if (current) {
      current.deliverAt = Date.now() + RETRY_DELAY_MS;
      savePending(filePath, current);
    }
  } catch {
    logger.error('Pending creator sleep reply delivery failed');
    const current = getCached(filePath);
    if (current) {
      current.deliverAt = Date.now() + RETRY_DELAY_MS;
      savePending(filePath, current);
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
  handler: (pending: PendingSleepReply) => Promise<boolean>,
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
