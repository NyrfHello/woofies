import fs from 'node:fs';
import path from 'node:path';
import type { Client } from 'discord.js';
import { config } from './config.js';
import { settings } from './settings.js';
import { logger } from './utils/logger.js';
import { writeFileAtomic } from './utils/atomicWrite.js';
import {
  generateCreatorCheckin,
  isAiConfigured,
} from './ai/provider.js';
import {
  buildCreatorCheckinMemoryNote,
  buildCreatorTimeNote,
  saveCreatorAssistantMessage,
} from './ai/creatorChat.js';
import { buildMoodPrompt, getCurrentMood, getWibHour } from './ai/mood.js';
import { splitReply } from './ai/response.js';

const STATE_FILE = path.join(process.cwd(), 'data', 'creator-checkins.json');
const HOUR_MS = 60 * 60_000;
const WIB_OFFSET_MS = 7 * HOUR_MS;
const QUIET_START_WIB_HOUR = 23;
const QUIET_END_WIB_HOUR = 6;
const MAX_STALE_PENDING_MS = 24 * HOUR_MS;
const PROACTIVE_MESSAGE_MAX_CHARS = 400;

const GOODNIGHT_PATTERNS = [
  /\bgood\s*night\b/i,
  /\bnighty\s*night\b/i,
  /\bsweet\s+dreams\b/i,
  /\bgn\b/i,
  /\bselamat\s+tidur\b/i,
  /\bmet\s+tidur\b/i,
  /\b(?:tidur|bobo)\s+dulu\b/i,
  /\bmau\s+(?:tidur|bobo)\b/i,
  /\bpengen\s+(?:tidur|bobo)\b/i,
  /\botw\s+(?:tidur|bobo)\b/i,
  /\bsleep\s*time\b/i,
  /\b(?:going|gonna|off)\s+to\s+(?:bed|sleep)\b/i,
  /\b(?:heading|head(?:ing)?)\s+to\s+bed\b/i,
  /\btime\s+for\s+bed\b/i,
  /おやすみ/,
];

const FOCUS_PATTERNS = [
  /\bmode\s+fokus\b/i,
  /\bfocus\s+mode\b/i,
  /\bdeep\s+work\b/i,
  /\bjangan\s+ganggu\b/i,
  /\bdo\s+not\s+disturb\b/i,
  /\bdnd\b/i,
  /\b(?:mau|lagi|lanjut|butuh)\s+fokus\b/i,
  /\bfokus\s+dulu\b/i,
  /\b(?:gonna|need\s+to|going\s+to)\s+focus\b/i,
  /\b(?:mau|lanjut)\s+(?:kerja|belajar|nugas|coding|ngoding)\s+dulu\b/i,
  /\b(?:kerja|belajar|nugas)\s+dulu\b/i,
  /\bsibuk\s+dulu\b/i,
  /\b(?:lagi|ada)\s+(?:meeting|rapat|ujian|uts|uas|kuliah|kelas)\b/i,
  /\bin\s+a\s+meeting\b/i,
];

type QuietReason = 'goodnight' | 'focus';

interface CreatorCheckinState {
  nextCheckinAt: number;
  awaitingReply: boolean;
  pendingCheckinAt: number;
  followUpAt: number;
  quietUntilReply: boolean;
  quietReason?: QuietReason;
  lastCreatorMessageAt: number;
}

function defaultState(): CreatorCheckinState {
  return {
    nextCheckinAt: 0,
    awaitingReply: false,
    pendingCheckinAt: 0,
    followUpAt: 0,
    quietUntilReply: false,
    lastCreatorMessageAt: 0,
  };
}

function timestampValue(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0;
}

function readState(): CreatorCheckinState {
  try {
    if (!fs.existsSync(STATE_FILE)) {
      return defaultState();
    }

    const parsed: unknown = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (!parsed || typeof parsed !== 'object') {
      return defaultState();
    }

    const data = parsed as Record<string, unknown>;
    const quietReason: QuietReason | undefined =
      data.quietReason === 'goodnight' || data.quietReason === 'focus'
        ? data.quietReason
        : undefined;
    return {
      nextCheckinAt: timestampValue(data.nextCheckinAt),
      awaitingReply: data.awaitingReply === true,
      pendingCheckinAt: timestampValue(data.pendingCheckinAt),
      followUpAt: timestampValue(data.followUpAt),
      quietUntilReply: data.quietUntilReply === true,
      quietReason,
      lastCreatorMessageAt: timestampValue(data.lastCreatorMessageAt),
    };
  } catch {
    logger.error('Could not read creator check-in state; starting fresh');
    return defaultState();
  }
}

const state = readState();

let client: Client | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let processing = false;

function saveState(): void {
  try {
    writeFileAtomic(STATE_FILE, JSON.stringify(state, null, 2) + '\n');
  } catch {
    logger.error('Could not save creator check-in state');
  }
}

function isEnabledAndConfigured(): boolean {
  return Boolean(
    settings.creatorCheckinsEnabled &&
      config.creatorUserId &&
      isAiConfigured()
  );
}

function randomDelayAt(now: number, minHours: number, maxHours: number): number {
  const minMs = minHours * HOUR_MS;
  const maxMs = maxHours * HOUR_MS;
  const span = Math.max(0, maxMs - minMs);
  return now + minMs + Math.floor(Math.random() * (span + 1));
}

/** True when the given time falls inside quiet hours (23:00–06:00 WIB). */
export function isWithinQuietHours(now = Date.now()): boolean {
  const hour = getWibHour(new Date(now));
  return hour >= QUIET_START_WIB_HOUR || hour < QUIET_END_WIB_HOUR;
}

/** Returns the next 06:00 WIB timestamp after a moment inside quiet hours. */
function nextQuietHoursEndAt(now = Date.now()): number {
  const wib = new Date(now + WIB_OFFSET_MS);
  const year = wib.getUTCFullYear();
  const month = wib.getUTCMonth();
  const date = wib.getUTCDate();
  const dayOffset = wib.getUTCHours() >= QUIET_START_WIB_HOUR ? 1 : 0;
  return (
    Date.UTC(year, month, date + dayOffset, QUIET_END_WIB_HOUR, 0, 0) -
    WIB_OFFSET_MS
  );
}

function clampOutOfQuietHours(timestamp: number): number {
  return isWithinQuietHours(timestamp)
    ? nextQuietHoursEndAt(timestamp)
    : timestamp;
}

function randomNextCheckinAt(now = Date.now()): number {
  return clampOutOfQuietHours(
    randomDelayAt(
      now,
      config.creatorCheckins.minHours,
      config.creatorCheckins.maxHours
    )
  );
}

function randomFollowUpAt(now = Date.now()): number {
  return clampOutOfQuietHours(
    randomDelayAt(
      now,
      config.creatorCheckins.followUpMinHours,
      config.creatorCheckins.followUpMaxHours
    )
  );
}

function clearTimer(): void {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
}

function scheduleAt(timestamp: number): void {
  clearTimer();
  if (!client || !Number.isFinite(timestamp) || timestamp <= 0) {
    return;
  }

  const delay = Math.max(0, timestamp - Date.now());
  timer = setTimeout(() => {
    timer = null;
    void processDue();
  }, delay);
  timer.unref?.();
}

function refreshSchedule(): void {
  clearTimer();
  if (!client || !isEnabledAndConfigured()) {
    return;
  }

  if (state.quietUntilReply) {
    return;
  }

  if (state.awaitingReply) {
    if (state.followUpAt > 0) {
      scheduleAt(state.followUpAt);
    }
    return;
  }

  if (state.nextCheckinAt <= 0) {
    state.nextCheckinAt = randomNextCheckinAt();
    saveState();
  }
  scheduleAt(state.nextCheckinAt);
}

/** Starts the creator DM check-in scheduler after the client is ready. */
export function startCreatorCheckins(botClient: Client): void {
  client = botClient;

  if (!isEnabledAndConfigured()) {
    refreshSchedule();
    return;
  }

  const now = Date.now();
  if (
    state.awaitingReply &&
    state.followUpAt > 0 &&
    state.followUpAt <= now &&
    state.pendingCheckinAt > 0 &&
    now - state.pendingCheckinAt > MAX_STALE_PENDING_MS
  ) {
    // Too old to send a late follow-up; stay paused until the creator replies.
    state.followUpAt = 0;
    saveState();
  }

  if (
    !state.awaitingReply &&
    !state.quietUntilReply &&
    (state.nextCheckinAt <= 0 || state.nextCheckinAt <= now)
  ) {
    state.nextCheckinAt = randomNextCheckinAt(now);
    saveState();
  }

  refreshSchedule();
}

/** Re-evaluates the schedule after /creatorconf or /resetsettings changes. */
export function refreshCreatorCheckins(): void {
  if (
    isEnabledAndConfigured() &&
    !state.awaitingReply &&
    !state.quietUntilReply &&
    state.nextCheckinAt <= Date.now()
  ) {
    state.nextCheckinAt = randomNextCheckinAt();
    saveState();
  }
  refreshSchedule();
}

/** Stops the scheduler timer during shutdown. */
export function stopCreatorCheckins(): void {
  clearTimer();
  client = null;
}

/** True when a message looks like a good-night message. */
export function isGoodnightText(text: string): boolean {
  return GOODNIGHT_PATTERNS.some((pattern) => pattern.test(text));
}

/** True when a message signals focus mode or stepping away to work/study. */
export function isFocusText(text: string): boolean {
  return FOCUS_PATTERNS.some((pattern) => pattern.test(text));
}

/** Timestamp (ms) of the last recorded creator DM, or 0 if none yet. */
export function getLastCreatorMessageAt(): number {
  return state.lastCreatorMessageAt;
}

/** Hours elapsed since the last recorded creator DM (0 if none recorded yet). */
export function getCreatorSilentHours(now = Date.now()): number {
  if (state.lastCreatorMessageAt <= 0 || now <= state.lastCreatorMessageAt) {
    return 0;
  }
  return (now - state.lastCreatorMessageAt) / HOUR_MS;
}

/**
 * Records a creator DM message: replies cancel follow-ups and reschedule
 * the next check-in, while good-night or focus-mode messages pause proactive
 * check-ins until the creator messages again.
 */
export function noteCreatorMessage(text: string): void {
  const now = Date.now();
  state.lastCreatorMessageAt = now;

  const pauseReason: QuietReason | undefined = isGoodnightText(text)
    ? 'goodnight'
    : isFocusText(text)
      ? 'focus'
      : undefined;
  if (pauseReason) {
    state.quietUntilReply = true;
    state.quietReason = pauseReason;
    state.awaitingReply = false;
    state.pendingCheckinAt = 0;
    state.followUpAt = 0;
    state.nextCheckinAt = 0;
    saveState();
    refreshSchedule();
    return;
  }

  state.quietUntilReply = false;
  state.quietReason = undefined;
  state.awaitingReply = false;
  state.pendingCheckinAt = 0;
  state.followUpAt = 0;
  state.nextCheckinAt = isEnabledAndConfigured()
    ? randomNextCheckinAt(now)
    : 0;
  saveState();
  refreshSchedule();
}

async function hasCreatorRepliedSince(timestamp: number): Promise<boolean> {
  if (!client || !config.creatorUserId || timestamp <= 0) {
    return false;
  }

  try {
    const creator = await client.users.fetch(config.creatorUserId);
    const channel = await creator.createDM();
    const messages = await channel.messages.fetch({ limit: 10 });
    for (const message of messages.values()) {
      if (
        message.author.id === config.creatorUserId &&
        message.createdTimestamp > timestamp
      ) {
        return true;
      }
    }
  } catch {
    // If DM history cannot be fetched, continue with the normal flow.
  }

  return false;
}

function scheduleNextAfterReply(now: number): void {
  state.awaitingReply = false;
  state.pendingCheckinAt = 0;
  state.followUpAt = 0;
  state.quietUntilReply = false;
  state.quietReason = undefined;
  state.nextCheckinAt = randomNextCheckinAt(now);
  saveState();
}

function resetAfterFailedCycle(): void {
  state.awaitingReply = false;
  state.pendingCheckinAt = 0;
  state.followUpAt = 0;
  if (state.quietUntilReply) {
    state.nextCheckinAt = 0;
  } else {
    state.nextCheckinAt = randomNextCheckinAt();
  }
  saveState();
}

async function sendProactive(
  kind: 'checkin' | 'followup',
  triggeredAt: number
): Promise<void> {
  if (!client || !config.creatorUserId || !isEnabledAndConfigured()) {
    return;
  }

  try {
    const timeNote = buildCreatorTimeNote(state.lastCreatorMessageAt);
    const memoryBody = buildCreatorCheckinMemoryNote();
    const memoryNote =
      [timeNote, memoryBody].filter(Boolean).join('\n\n') || undefined;
    const mood = getCurrentMood({ silentHours: getCreatorSilentHours() });
    const raw = await generateCreatorCheckin({
      kind,
      memoryNote,
      moodNote: buildMoodPrompt(mood),
    });

    if (
      !isEnabledAndConfigured() ||
      state.quietUntilReply ||
      state.lastCreatorMessageAt >= triggeredAt
    ) {
      return;
    }
    if (isWithinQuietHours()) {
      const deferredAt = nextQuietHoursEndAt();
      if (kind === 'followup') {
        state.followUpAt = deferredAt;
      } else {
        state.nextCheckinAt = deferredAt;
      }
      saveState();
      return;
    }
    if (kind === 'checkin' && state.awaitingReply) {
      return;
    }
    if (kind === 'followup' && (!state.awaitingReply || state.followUpAt <= 0)) {
      return;
    }

    const text = splitReply(raw, PROACTIVE_MESSAGE_MAX_CHARS)
      .join(' ')
      .trim();
    if (!text) {
      logger.error('Creator check-in message was empty');
      resetAfterFailedCycle();
      return;
    }

    const creator = await client.users.fetch(config.creatorUserId);
    await creator.send({
      content: text,
      allowedMentions: { parse: [] },
    });

    const sentAt = Date.now();
    state.awaitingReply = true;
    state.pendingCheckinAt = sentAt;
    state.followUpAt = kind === 'checkin' ? randomFollowUpAt(sentAt) : 0;
    state.nextCheckinAt = 0;
    state.quietUntilReply = false;
    saveState();
    saveCreatorAssistantMessage(text);
  } catch {
    logger.error('Could not send creator check-in');
    if (state.lastCreatorMessageAt >= triggeredAt) {
      return;
    }
    resetAfterFailedCycle();
  }
}

async function processDue(): Promise<void> {
  if (processing) {
    return;
  }
  if (!client || !isEnabledAndConfigured() || state.quietUntilReply) {
    return;
  }

  const now = Date.now();
  if (state.awaitingReply) {
    if (state.followUpAt <= 0) {
      // Already sent the follow-up; wait for the creator's reply.
      return;
    }
    if (state.followUpAt > now) {
      scheduleAt(state.followUpAt);
      return;
    }
    if (
      state.pendingCheckinAt > 0 &&
      now - state.pendingCheckinAt > MAX_STALE_PENDING_MS
    ) {
      state.followUpAt = 0;
      saveState();
      return;
    }
    if (isWithinQuietHours(now)) {
      state.followUpAt = nextQuietHoursEndAt(now);
      saveState();
      refreshSchedule();
      return;
    }

    processing = true;
    try {
      if (await hasCreatorRepliedSince(state.pendingCheckinAt)) {
        scheduleNextAfterReply(Date.now());
        return;
      }
      await sendProactive('followup', now);
    } finally {
      processing = false;
      refreshSchedule();
    }
    return;
  }

  if (state.nextCheckinAt <= 0) {
    state.nextCheckinAt = randomNextCheckinAt(now);
    saveState();
    refreshSchedule();
    return;
  }
  if (state.nextCheckinAt > now) {
    scheduleAt(state.nextCheckinAt);
    return;
  }
  if (isWithinQuietHours(now)) {
    state.nextCheckinAt = nextQuietHoursEndAt(now);
    saveState();
    refreshSchedule();
    return;
  }

  processing = true;
  try {
    await sendProactive('checkin', now);
  } finally {
    processing = false;
    refreshSchedule();
  }
}

export interface CreatorCheckinStatus {
  enabled: boolean;
  configured: boolean;
  awaitingReply: boolean;
  quietUntilReply: boolean;
  quietReason?: QuietReason;
  nextCheckinAt: number;
  followUpAt: number;
  minHours: number;
  maxHours: number;
  followUpMinHours: number;
  followUpMaxHours: number;
}

/** Returns non-sensitive state used by /creatorconf. */
export function getCreatorCheckinStatus(): CreatorCheckinStatus {
  return {
    enabled: settings.creatorCheckinsEnabled,
    configured: Boolean(config.creatorUserId) && isAiConfigured(),
    awaitingReply: state.awaitingReply,
    quietUntilReply: state.quietUntilReply,
    quietReason: state.quietReason,
    nextCheckinAt: state.nextCheckinAt,
    followUpAt: state.followUpAt,
    minHours: config.creatorCheckins.minHours,
    maxHours: config.creatorCheckins.maxHours,
    followUpMinHours: config.creatorCheckins.followUpMinHours,
    followUpMaxHours: config.creatorCheckins.followUpMaxHours,
  };
}
