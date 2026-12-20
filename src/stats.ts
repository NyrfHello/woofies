import fs from 'node:fs';
import path from 'node:path';
import { logger } from './utils/logger.js';

export interface ErrorEntry {
  /** Generic message text; never includes names, links, or IDs. */
  message: string;
  /** ISO timestamp of when the error happened. */
  at: string;
}

/**
 * Anonymous aggregate counters shown by /logs and /status.
 * Nothing here identifies a user, server, channel, or subreddit.
 */
export interface Stats {
  /** When these stats started being collected. */
  since: string;
  /** How many times each slash command was used (command name -> count). */
  commandUsage: Record<string, number>;
  /** How many posts were successfully sent. */
  postsSent: number;
  /** How many times fetching a post from the archive failed. */
  postFetchFailures: number;
  /** How many AI chat replies were sent successfully. */
  aiReplies: number;
  /** How many AI chat replies failed. */
  aiFailures: number;
  /** Short generic message for the most recent error, if any. */
  lastError: string | null;
  /** ISO timestamp of when lastError happened. */
  lastErrorAt: string | null;
  /** The newest few generic error messages, oldest first. */
  recentErrors: ErrorEntry[];
}

const STATS_FILE = path.join(process.cwd(), 'data', 'stats.json');
const MAX_RECENT_ERRORS = 10;

function createDefaultStats(): Stats {
  return {
    since: new Date().toISOString(),
    commandUsage: {},
    postsSent: 0,
    postFetchFailures: 0,
    aiReplies: 0,
    aiFailures: 0,
    lastError: null,
    lastErrorAt: null,
    recentErrors: [],
  };
}

/** Reads saved stats if the file exists, ignoring invalid values. */
function readStats(): Stats {
  try {
    if (!fs.existsSync(STATS_FILE)) {
      return createDefaultStats();
    }

    const parsed: unknown = JSON.parse(fs.readFileSync(STATS_FILE, 'utf8'));
    if (!parsed || typeof parsed !== 'object') {
      return createDefaultStats();
    }

    const raw = parsed as Record<string, unknown>;
    const commandUsage: Record<string, number> = {};
    const recentErrors: ErrorEntry[] = [];

    if (raw.commandUsage && typeof raw.commandUsage === 'object') {
      for (const [name, count] of Object.entries(
        raw.commandUsage as Record<string, unknown>
      )) {
        if (typeof count === 'number' && Number.isFinite(count) && count > 0) {
          commandUsage[name] = Math.floor(count);
        }
      }
    }

    if (Array.isArray(raw.recentErrors)) {
      for (const item of raw.recentErrors) {
        if (!item || typeof item !== 'object') continue;
        const entry = item as Record<string, unknown>;
        if (typeof entry.message === 'string' && typeof entry.at === 'string') {
          recentErrors.push({ message: entry.message, at: entry.at });
        }
      }
    }

    return {
      since:
        typeof raw.since === 'string'
          ? raw.since
          : new Date().toISOString(),
      commandUsage,
      postsSent:
        typeof raw.postsSent === 'number' && raw.postsSent >= 0
          ? Math.floor(raw.postsSent)
          : 0,
      postFetchFailures:
        typeof raw.postFetchFailures === 'number' && raw.postFetchFailures >= 0
          ? Math.floor(raw.postFetchFailures)
          : 0,
      aiReplies:
        typeof raw.aiReplies === 'number' && raw.aiReplies >= 0
          ? Math.floor(raw.aiReplies)
          : 0,
      aiFailures:
        typeof raw.aiFailures === 'number' && raw.aiFailures >= 0
          ? Math.floor(raw.aiFailures)
          : 0,
      lastError: typeof raw.lastError === 'string' ? raw.lastError : null,
      lastErrorAt:
        typeof raw.lastErrorAt === 'string' ? raw.lastErrorAt : null,
      recentErrors: recentErrors.slice(-MAX_RECENT_ERRORS),
    };
  } catch (error) {
    logger.error('Could not read stats; starting fresh', error);
    return createDefaultStats();
  }
}

/** The live stats used by the bot. */
export const stats: Stats = readStats();

/** Writes stats to data/stats.json. A failed save never breaks a command. */
export function saveStats(): void {
  try {
    fs.mkdirSync(path.dirname(STATS_FILE), { recursive: true });
    fs.writeFileSync(
      STATS_FILE,
      JSON.stringify(stats, null, 2) + '\n',
      'utf8'
    );
  } catch (error) {
    logger.error('Could not save stats', error);
  }
}

/** Counts one anonymous command use. */
export function recordCommandUse(commandName: string): void {
  stats.commandUsage[commandName] =
    (stats.commandUsage[commandName] ?? 0) + 1;
  saveStats();
}

/** Counts one successfully sent post. */
export function recordPostSent(): void {
  stats.postsSent += 1;
  saveStats();
}

/** Counts an AI reply without storing any conversation details. */
export function recordAiReply(): void {
  stats.aiReplies += 1;
  saveStats();
}

/** Counts an AI failure without saving provider or conversation details. */
export function recordAiFailure(): void {
  stats.aiFailures += 1;
  saveStats();
}

/** Records a failed attempt to fetch a post, with a generic status message. */
export function recordPostFetchFailure(
  message = 'Failed to fetch post'
): void {
  stats.postFetchFailures += 1;
  recordError(message);
}

/** Records the latest generic error message for /status and /logs. */
export function recordError(message: string): void {
  const at = new Date().toISOString();
  stats.lastError = message;
  stats.lastErrorAt = at;
  stats.recentErrors.push({ message, at });

  if (stats.recentErrors.length > MAX_RECENT_ERRORS) {
    stats.recentErrors.splice(
      0,
      stats.recentErrors.length - MAX_RECENT_ERRORS
    );
  }

  saveStats();
}

/** Clears all saved anonymous counters and error history. */
export function resetStats(): void {
  Object.assign(stats, createDefaultStats());
  saveStats();
}

/** Formats the latest error with a Discord relative timestamp. */
export function formatLastError(): string {
  if (!stats.lastError) {
    return 'None';
  }

  if (!stats.lastErrorAt) {
    return stats.lastError;
  }

  const time = Math.floor(Date.parse(stats.lastErrorAt) / 1000);
  if (!Number.isFinite(time)) {
    return stats.lastError;
  }

  return `${stats.lastError} (<t:${time}:R>)`;
}
