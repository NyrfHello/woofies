import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import type { CreatorTransport } from './creator/types.js';
import { settings } from './settings.js';
import { logger } from './utils/logger.js';
import { writeFileAtomic } from './utils/atomicWrite.js';
import {
  generateCreatorCheckin,
  isAiConfigured,
  MAX_RECENT_PROACTIVE_TEXTS,
  type CheckinAngle,
} from './ai/provider.js';
import {
  buildCreatorCheckinMemoryNote,
  buildCreatorTimeNote,
  saveCreatorAssistantMessage,
} from './ai/creatorChat.js';
import { buildMoodPrompt, getCurrentMood } from './ai/mood.js';
import {
  buildSchedulePrompt,
  getAfternoonBusyEndAt,
  getCurrentSchedule,
  getPartnerDayContext,
  getSleepDeferAt,
  HOUR_MS,
  isWithinSleepHours,
  nextSleepEndAt,
} from './ai/schedule.js';
import { hasPendingSleepReply } from './ai/sleepQueue.js';
import { isCreatorDmBusy } from './creator/dmEngine.js';
import {
  parseReactionReply,
  splitReply,
  stretchEndingLetter,
} from './ai/response.js';

const STATE_FILE = path.join(process.cwd(), 'data', 'creator-checkins.json');
const AFTERNOON_RELEASE_WINDOW_MS = 40 * 60_000;
const BUSY_DELAY_MULTIPLIER = 2;
const MAX_STALE_PENDING_MS = 24 * HOUR_MS;
const PROACTIVE_MESSAGE_MAX_CHARS = 400;
const READ_FOLLOWUP_MIN_MS = 5 * 60_000;
const READ_FOLLOWUP_MAX_MS = 10 * 60_000;
const READ_FOLLOWUP_MAX_AGE_MS = 60 * 60_000;
const MAX_MORNING_CHECKIN_LATE_MS = 4 * HOUR_MS;

const CHECKIN_ANGLE_WEIGHTS: ReadonlyArray<readonly [CheckinAngle, number]> = [
  ['share_day', 25],
  ['random_thought', 25],
  ['continue_topic', 20],
  ['light_tease', 15],
  ['casual_ask', 15],
];
const VALID_CHECKIN_ANGLES = new Set<string>(
  CHECKIN_ANGLE_WEIGHTS.map(([angle]) => angle)
);

// Skip blue-tick double-chat when the bot just sent the creator off or gave a closing message.
const URL_PATTERN = /https?:\/\/\S+/gi;
const NEGATED_OR_PAST_CLOSING_PATTERN =
  /\b(?:jangan|belum|belom|tadi|tidak|engga|enggak|nggak|gak|ga)(?:\s+jadi)?\s+(?:aku\s+)?(?:mau\s+)?(?:lanjutin|lanjut+|sana+|mandi+|makan+|istirahat+|fokus+|bobo+|tidur+|beresin+)\b(?:\s+(?:dulu+|lagi+|sana+))?/gi;
const BOT_CLOSING_OR_YIELDING_PATTERN =
  /\b(?:lanjutin\s+dulu+|lanjut+\s+dulu+|lanjut+\s+(?:bobo+|tidur+)|mau\s+lanjut+(?!\s+(?:cerita|ngobrol|nanya|chat)\b)|(?:nanti|ntar)\s+kabarin\s+ya+|sana+\s+(?:mandi+|tidur+|bobo+|makan+|lanjut+|beresin+|istirahat+)|(?:mandi+|tidur+|bobo+|makan+|istirahat+|lanjut+|beresin+)\s+sana+|(?:bobo+|tidur+)\s+lagi+\s+sana+|(?:mandi+|makan+|istirahat+|fokus+)\s+dulu+|selamat\s+(?:makan+|jalan+2?|menikmati+)|have\s+a\s+(?:great|nice)\s+day+|rest\s+well+|sleep\s+well+|aku\s+(?:tidur+|bobo+)\s+dehh*|aku\s+mau\s+(?:mandi+|makan+)|(?:ati2|hati2|hati-hati)\s+di\s*jalan+|have\s+fun+|semangat\s+(?:ya+|terus+|projeknya+|ngodingnya+|nugasnya+|kuliahnya+|kerjanya+))\b/i;

function isClosingOrYieldingBotMessage(text: string): boolean {
  const withoutUrls = text.replace(URL_PATTERN, ' ');
  if (withoutUrls.includes('?')) {
    return false;
  }
  const sanitized = withoutUrls.replace(NEGATED_OR_PAST_CLOSING_PATTERN, ' ');
  return BOT_CLOSING_OR_YIELDING_PATTERN.test(sanitized);
}

function pickCheckinAngle(lastAngle?: CheckinAngle): CheckinAngle {
  const candidates = CHECKIN_ANGLE_WEIGHTS.filter(([angle]) => angle !== lastAngle);
  const pool = candidates.length > 0 ? candidates : CHECKIN_ANGLE_WEIGHTS;
  const total = pool.reduce((sum, [, weight]) => sum + weight, 0);
  let roll = Math.random() * total;
  for (const [angle, weight] of pool) {
    if (roll < weight) {
      return angle;
    }
    roll -= weight;
  }
  return pool[0][0];
}

const GOODNIGHT_LAST_CHAT_TAIL_PATTERN =
  /^(?:(?:ok+e*y*a*|okay+|okaey+|okie+|sip+|siap+|iya+|yap?|yup+|yep+|yes+|makasih+|makasi+|thanks+|thx|ya\s*udah|deh|ya+|nih|kok|dong|bae+|beb+|sayang+|sya+|sha+|masha|saa+|ini|dah|aku)[,\s]+)*last\s*chat+(?:s|nya+)?(?:[,\s]+(?:di\s+aku+|dulu+|aja+|ya+|bae+|beb+|sayang+|deh|nih))*$/i;
const GOODNIGHT_LOVE_TAIL_PATTERN =
  /^(?:(?:ok+e*y*a*|okay+|okaey+|okie+|sip+|siap+|iya+|yap?|yup+|yep+|yes+|makasih+|makasi+|thanks+|thx|ya\s*udah|deh|ya+|nih|kok|dong|bae+|beb+|sayang+|sya+|sha+|masha|saa+)[,\s]+)*(?:i\s+)?(?:love\s+(?:you+|u)|luv\s+u)(?:\s+(?:too+|more+|so\s+much))?(?:[,\s]+(?:bae+|beb+|sayang+|sya+|sha+|masha|saa+|ya+|deh|nih))*$/i;
const GOODNIGHT_ACK_TOKEN =
  '(?:ok+e*y*a*|okay+|okaey+|okie+|sip+|siap+|iya+|ya+p?|yup+|yep+|yes+|makasih+|makasi+|thanks+|thx|ya\\s*udah)';
const GOODNIGHT_ACK_TAIL_PATTERN = new RegExp(
  `^${GOODNIGHT_ACK_TOKEN}(?:[,\\s]+${GOODNIGHT_ACK_TOKEN})*(?:[,\\s]+(?:ya+|deh|nih|kok|dong|bae+|beb+|sayang+|sya+|sha+|masha|saa+))*$`,
  'i'
);
const TRAILING_TAIL_EMOTICON_PATTERN =
  /(?:<3|[:;]-?[)(pPdDoO3><|/\\*]+|[>^<;=~][wWoO_.-][><;=^~])$/;

function stripTailDecoration(value: string): string {
  let end = value.trimEnd().length;
  while (end > 0) {
    const sliceEnd = value.slice(Math.max(0, end - 16), end);
    const trimmedLen = sliceEnd.trimEnd().length;
    if (trimmedLen !== sliceEnd.length) {
      end -= sliceEnd.length - trimmedLen;
      continue;
    }
    const emo = TRAILING_TAIL_EMOTICON_PATTERN.exec(sliceEnd);
    if (emo) {
      end -= sliceEnd.length - emo.index;
      continue;
    }
    const prevCodeUnit = value.charCodeAt(end - 1);
    const hasHighPair =
      end >= 2 &&
      prevCodeUnit >= 0xdc00 &&
      prevCodeUnit <= 0xdfff &&
      value.charCodeAt(end - 2) >= 0xd800 &&
      value.charCodeAt(end - 2) <= 0xdbff;
    const step = hasHighPair ? 2 : 1;
    if (/[^\p{L}\p{N}\s]/u.test(value.slice(end - step, end))) {
      end -= step;
      continue;
    }
    break;
  }
  return value.slice(0, end).trim();
}

const GOODNIGHT_PATTERNS = [
  /\bgood\s*night+\b/i,
  /\bnighty\s*night+\b/i,
  /\bsweet\s+dreams+\b/i,
  /\bgn+\b/i,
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
  busyReleaseAt?: number;
  lastBotMessageId?: string;
  lastBotMessageAt?: number;
  readFollowUpAt?: number;
  readFollowUpSent?: boolean;
  lastCheckinAngle?: CheckinAngle;
  recentProactiveTexts?: string[];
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
      busyReleaseAt: timestampValue(data.busyReleaseAt) || undefined,
      lastBotMessageId:
        typeof data.lastBotMessageId === 'string' && data.lastBotMessageId.trim()
          ? data.lastBotMessageId.trim()
          : undefined,
      lastBotMessageAt: timestampValue(data.lastBotMessageAt) || undefined,
      readFollowUpAt: timestampValue(data.readFollowUpAt) || undefined,
      readFollowUpSent: data.readFollowUpSent === true,
      lastCheckinAngle:
        typeof data.lastCheckinAngle === 'string' &&
        VALID_CHECKIN_ANGLES.has(data.lastCheckinAngle)
          ? (data.lastCheckinAngle as CheckinAngle)
          : undefined,
      recentProactiveTexts: Array.isArray(data.recentProactiveTexts)
        ? data.recentProactiveTexts
            .filter((entry): entry is string => typeof entry === 'string')
            .map((entry) => entry.trim().slice(0, PROACTIVE_MESSAGE_MAX_CHARS))
            .filter(Boolean)
            .slice(-MAX_RECENT_PROACTIVE_TEXTS)
        : undefined,
    };
  } catch {
    logger.error('Could not read creator check-in state; starting fresh');
    return defaultState();
  }
}

const state = readState();

let transport: CreatorTransport | null = null;
let initialized = false;
let offlineRetryUntil = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let processing = false;
const OFFLINE_RETRY_DELAY_MS = 60_000;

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
      config.creatorMemoryKey &&
      isAiConfigured()
  );
}

function isTransportConnected(): boolean {
  return transport?.isConnected ? transport.isConnected() : Boolean(transport);
}

function randomDelayAt(now: number, minHours: number, maxHours: number): number {
  const minMs = minHours * HOUR_MS;
  const maxMs = maxHours * HOUR_MS;
  const span = Math.max(0, maxMs - minMs);
  return now + minMs + Math.floor(Math.random() * (span + 1));
}

/** True when the given time falls inside quiet/sleep hours (23:00–06:00 WIB). */
export function isWithinQuietHours(now = Date.now()): boolean {
  return isWithinSleepHours(now);
}

function clampOutOfQuietHours(timestamp: number): number {
  return isWithinQuietHours(timestamp)
    ? nextSleepEndAt(timestamp)
    : timestamp;
}

interface ScheduledTarget {
  at: number;
  busyReleaseAt?: number;
}

function rollScheduledTarget(
  now: number,
  minHours: number,
  maxHours: number
): ScheduledTarget {
  const isBusy = getCurrentSchedule(now) === 'busy';
  const multiplier = isBusy ? BUSY_DELAY_MULTIPLIER : 1;
  const at = clampOutOfQuietHours(
    randomDelayAt(now, minHours * multiplier, maxHours * multiplier)
  );
  if (!isBusy) {
    return { at };
  }
  const releaseAt = getAfternoonBusyEndAt(now);
  return at > releaseAt ? { at, busyReleaseAt: releaseAt } : { at };
}

function rollNextCheckin(now = Date.now()): ScheduledTarget {
  return rollScheduledTarget(
    now,
    config.creatorCheckins.minHours,
    config.creatorCheckins.maxHours
  );
}

function rollFollowUp(now = Date.now()): ScheduledTarget {
  return rollScheduledTarget(
    now,
    config.creatorCheckins.followUpMinHours,
    config.creatorCheckins.followUpMaxHours
  );
}

function assignNextCheckin(target: ScheduledTarget): void {
  state.nextCheckinAt = target.at;
  state.busyReleaseAt = target.busyReleaseAt;
}

function assignFollowUp(target: ScheduledTarget): void {
  state.followUpAt = target.at;
  state.busyReleaseAt = target.busyReleaseAt;
}

function randomAfternoonReleaseAt(releaseAt: number, now: number): number {
  const windowEnd = releaseAt + AFTERNOON_RELEASE_WINDOW_MS;
  if (now >= windowEnd) {
    return now;
  }
  const start = Math.max(now, releaseAt);
  const span = Math.max(0, windowEnd - start);
  return start + Math.floor(Math.random() * (span + 1));
}

function clearTimer(): void {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
}

function scheduleAt(timestamp: number): void {
  clearTimer();
  if (!transport || !Number.isFinite(timestamp) || timestamp <= 0) {
    return;
  }

  const effectiveTimestamp = Math.max(timestamp, offlineRetryUntil);
  const delay = Math.max(0, effectiveTimestamp - Date.now());
  timer = setTimeout(() => {
    timer = null;
    void processDue();
  }, delay);
  timer.unref?.();
}

function refreshSchedule(): void {
  clearTimer();
  if (!transport || !isEnabledAndConfigured()) {
    return;
  }

  if (state.quietUntilReply) {
    if (state.quietReason === 'goodnight' && state.nextCheckinAt > 0) {
      scheduleAt(state.nextCheckinAt);
    }
    return;
  }

  if (state.readFollowUpAt && state.readFollowUpAt > 0 && !state.readFollowUpSent) {
    let wakeAt = state.readFollowUpAt;
    if (state.awaitingReply && state.followUpAt > 0) {
      const regularWake =
        state.busyReleaseAt && state.busyReleaseAt < state.followUpAt
          ? state.busyReleaseAt
          : state.followUpAt;
      wakeAt = Math.min(wakeAt, regularWake);
    } else if (!state.awaitingReply && state.nextCheckinAt > 0) {
      const regularWake =
        state.busyReleaseAt && state.busyReleaseAt < state.nextCheckinAt
          ? state.busyReleaseAt
          : state.nextCheckinAt;
      wakeAt = Math.min(wakeAt, regularWake);
    }
    scheduleAt(wakeAt);
    return;
  }

  if (state.awaitingReply) {
    if (state.followUpAt > 0) {
      const wakeAt =
        state.busyReleaseAt && state.busyReleaseAt < state.followUpAt
          ? state.busyReleaseAt
          : state.followUpAt;
      scheduleAt(wakeAt);
    }
    return;
  }

  if (state.nextCheckinAt <= 0) {
    assignNextCheckin(rollNextCheckin());
    saveState();
  }
  const wakeAt =
    state.busyReleaseAt && state.busyReleaseAt < state.nextCheckinAt
      ? state.busyReleaseAt
      : state.nextCheckinAt;
  scheduleAt(wakeAt);
}

/** Starts or refreshes the creator DM check-in scheduler with a platform transport. */
export function startCreatorCheckins(creatorTransport: CreatorTransport): void {
  transport = creatorTransport;
  if (isTransportConnected()) {
    offlineRetryUntil = 0;
  }

  if (!isEnabledAndConfigured()) {
    initialized = true;
    refreshSchedule();
    return;
  }

  const now = Date.now();
  if (!initialized) {
    initialized = true;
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
      state.readFollowUpAt &&
      state.readFollowUpAt > 0 &&
      (state.lastBotMessageAt ?? 0) > 0 &&
      now - (state.lastBotMessageAt ?? 0) >
        READ_FOLLOWUP_MAX_AGE_MS + READ_FOLLOWUP_MAX_MS
    ) {
      state.readFollowUpAt = undefined;
      state.lastBotMessageId = undefined;
      saveState();
    }

    if (
      state.quietUntilReply &&
      state.quietReason === 'goodnight' &&
      state.nextCheckinAt > 0 &&
      now - state.nextCheckinAt > MAX_MORNING_CHECKIN_LATE_MS
    ) {
      state.nextCheckinAt = 0;
      saveState();
    }

    if (
      !state.awaitingReply &&
      !state.quietUntilReply &&
      (state.nextCheckinAt <= 0 || state.nextCheckinAt <= now)
    ) {
      assignNextCheckin(rollNextCheckin(now));
      saveState();
    }
  }

  refreshSchedule();
}

/** Re-evaluates the schedule after /creatorconf, !checkins, or /resetsettings changes. */
export function refreshCreatorCheckins(): void {
  if (
    isEnabledAndConfigured() &&
    !state.awaitingReply &&
    !state.quietUntilReply &&
    state.nextCheckinAt <= Date.now()
  ) {
    assignNextCheckin(rollNextCheckin());
    saveState();
  }
  refreshSchedule();
}

/** Stops the scheduler timer during shutdown. */
export function stopCreatorCheckins(): void {
  clearTimer();
  transport = null;
  initialized = false;
  offlineRetryUntil = 0;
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

function clearReadFollowUpState(): void {
  state.lastBotMessageId = undefined;
  state.lastBotMessageAt = undefined;
  state.readFollowUpAt = undefined;
  state.readFollowUpSent = false;
}

/**
 * Tracks the bot's latest outbound text message ID so a blue-tick read receipt
 * without a reply can trigger one casual double-chat 5–10 minutes later.
 */
export function noteBotMessageSent(
  messageId: string | undefined,
  text: string,
  sentAt = Date.now()
): void {
  state.readFollowUpAt = undefined;
  state.readFollowUpSent = false;
  if (
    !messageId ||
    !text.trim() ||
    state.quietUntilReply ||
    isGoodnightText(text) ||
    isClosingOrYieldingBotMessage(text)
  ) {
    state.lastBotMessageId = undefined;
    state.lastBotMessageAt = undefined;
    saveState();
    refreshSchedule();
    return;
  }
  state.lastBotMessageId = messageId;
  state.lastBotMessageAt = sentAt;
  saveState();
  refreshSchedule();
}

/**
 * Arms a single 5–10 minute double-chat timer when the creator reads the bot's
 * latest outbound message without replying.
 */
export function noteCreatorReadReceipt(
  messageId: string,
  readAt = Date.now()
): void {
  if (!messageId || !isEnabledAndConfigured() || state.quietUntilReply) {
    return;
  }
  if (state.readFollowUpSent || (state.readFollowUpAt && state.readFollowUpAt > 0)) {
    return;
  }
  if (!state.lastBotMessageId || state.lastBotMessageId !== messageId) {
    return;
  }
  const sentAt = state.lastBotMessageAt ?? 0;
  if (sentAt <= 0 || state.lastCreatorMessageAt >= sentAt) {
    return;
  }
  if (isWithinQuietHours(readAt) || readAt - sentAt > READ_FOLLOWUP_MAX_AGE_MS) {
    return;
  }

  const delayMs =
    READ_FOLLOWUP_MIN_MS +
    Math.floor(Math.random() * (READ_FOLLOWUP_MAX_MS - READ_FOLLOWUP_MIN_MS + 1));
  state.readFollowUpAt = readAt + delayMs;
  saveState();
  refreshSchedule();
}

/** True when a message is only a goodnight tail ("last chat", "i love you more", "oke bae", emoji-only) that should keep goodnight quiet active. */
function isGoodnightClosingTail(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) {
    return false;
  }
  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => stripTailDecoration(line))
    .filter(Boolean);
  if (lines.length === 0) {
    // Pure emoji / emoticon reply (e.g. "🤍", ":>", "<3").
    return !/[\p{L}\p{N}]/u.test(trimmed.replace(/<3|[:;]-?[)(pPdDoO3><|/\\*]+|[>^<;=~][wWoO_.-][><;=^~]/g, ''));
  }
  const lastLine = lines[lines.length - 1];
  if (lastLine.length <= 60 && GOODNIGHT_LAST_CHAT_TAIL_PATTERN.test(lastLine)) {
    return true;
  }
  return (
    lines.length === 1 &&
    lastLine.length <= 60 &&
    (GOODNIGHT_LOVE_TAIL_PATTERN.test(lastLine) ||
      GOODNIGHT_ACK_TAIL_PATTERN.test(lastLine))
  );
}

/**
 * Records a creator DM message: replies cancel follow-ups and reschedule
 * the next check-in, while good-night pauses until creator chats or one
 * morning check-in after wakeup, and focus-mode pauses until creator chats.
 */
export function noteCreatorMessage(text: string): void {
  const now = Date.now();
  state.lastCreatorMessageAt = now;
  clearReadFollowUpState();

  const pauseReason: QuietReason | undefined = isGoodnightText(text)
    ? 'goodnight'
    : isFocusText(text)
      ? 'focus'
      : undefined;
  if (pauseReason) {
    const keepExistingMorning =
      pauseReason === 'goodnight' &&
      state.quietUntilReply &&
      state.quietReason === 'goodnight' &&
      state.nextCheckinAt > now;
    state.quietUntilReply = true;
    state.quietReason = pauseReason;
    state.awaitingReply = false;
    state.pendingCheckinAt = 0;
    state.followUpAt = 0;
    state.busyReleaseAt = undefined;
    if (pauseReason === 'goodnight') {
      if (!keepExistingMorning) {
        state.nextCheckinAt = isEnabledAndConfigured() ? getSleepDeferAt(now) : 0;
      }
    } else {
      state.nextCheckinAt = 0;
    }
    saveState();
    refreshSchedule();
    return;
  }

  // Keep overnight goodnight quiet active across trailing "last chat" / "i love you more" / ack / emoji messages
  // while a morning check-in is still pending (after a >4h-late drop, let normal replies resume).
  if (
    state.quietUntilReply &&
    state.quietReason === 'goodnight' &&
    state.nextCheckinAt > 0 &&
    isGoodnightClosingTail(text)
  ) {
    saveState();
    refreshSchedule();
    return;
  }

  state.quietUntilReply = false;
  state.quietReason = undefined;
  state.awaitingReply = false;
  state.pendingCheckinAt = 0;
  state.followUpAt = 0;
  if (isEnabledAndConfigured()) {
    assignNextCheckin(rollNextCheckin(now));
  } else {
    state.nextCheckinAt = 0;
    state.busyReleaseAt = undefined;
  }
  saveState();
  refreshSchedule();
}

async function hasCreatorRepliedSince(timestamp: number): Promise<boolean> {
  if (!transport || !config.creatorMemoryKey || timestamp <= 0) {
    return false;
  }

  try {
    return await transport.hasCreatorRepliedSince(timestamp);
  } catch {
    return false;
  }
}

function scheduleNextAfterReply(now: number): void {
  state.awaitingReply = false;
  state.pendingCheckinAt = 0;
  state.followUpAt = 0;
  state.quietUntilReply = false;
  state.quietReason = undefined;
  clearReadFollowUpState();
  assignNextCheckin(rollNextCheckin(now));
  saveState();
}

function resetAfterFailedCycle(): void {
  state.awaitingReply = false;
  state.pendingCheckinAt = 0;
  state.followUpAt = 0;
  clearReadFollowUpState();
  if (state.quietUntilReply) {
    state.nextCheckinAt = 0;
    state.busyReleaseAt = undefined;
  } else {
    assignNextCheckin(rollNextCheckin());
  }
  saveState();
}

function applyBusyRelease(now: number): boolean {
  const releaseAt = state.busyReleaseAt;
  if (!releaseAt || now < releaseAt) {
    return false;
  }

  state.busyReleaseAt = undefined;
  if (isWithinQuietHours(now)) {
    saveState();
    return false;
  }

  const isFollowUp = state.awaitingReply;
  const activeTarget = isFollowUp ? state.followUpAt : state.nextCheckinAt;
  const baseAt = isFollowUp ? state.pendingCheckinAt : state.lastCreatorMessageAt;
  const minGapMs =
    (isFollowUp
      ? config.creatorCheckins.followUpMinHours
      : config.creatorCheckins.minHours) * HOUR_MS;
  const elapsedMs = baseAt > 0 ? now - baseAt : Infinity;

  let nextTarget: number;
  if (elapsedMs >= minGapMs) {
    const candidate = randomAfternoonReleaseAt(releaseAt, now);
    nextTarget = clampOutOfQuietHours(Math.min(activeTarget, candidate));
  } else {
    const halved =
      baseAt > 0 && activeTarget > baseAt
        ? baseAt + Math.round((activeTarget - baseAt) / BUSY_DELAY_MULTIPLIER)
        : activeTarget;
    nextTarget = Math.max(now, clampOutOfQuietHours(halved));
  }

  if (isFollowUp) {
    state.followUpAt = nextTarget;
  } else {
    state.nextCheckinAt = nextTarget;
  }
  saveState();
  return true;
}

async function sendProactive(
  kind: 'checkin' | 'followup',
  triggeredAt: number,
  options: { readWithoutReply?: boolean; morningCheckin?: boolean } = {}
): Promise<void> {
  if (!transport || !config.creatorMemoryKey || !isEnabledAndConfigured()) {
    return;
  }
  if (!isTransportConnected()) {
    offlineRetryUntil = Date.now() + OFFLINE_RETRY_DELAY_MS;
    return;
  }

  const isReadFollowUp = options.readWithoutReply === true;
  const isMorningCheckin = options.morningCheckin === true;
  const activeTransport = transport;
  const deferToWake = (): void => {
    if (isReadFollowUp) {
      state.readFollowUpAt = undefined;
      saveState();
      return;
    }
    const deferredAt = nextSleepEndAt();
    state.busyReleaseAt = undefined;
    if (kind === 'followup') {
      state.followUpAt = deferredAt;
    } else {
      state.nextCheckinAt = deferredAt;
    }
    saveState();
  };
  const shouldCancel = (): boolean =>
    !transport ||
    !isEnabledAndConfigured() ||
    !isTransportConnected() ||
    (state.quietUntilReply && !(isMorningCheckin && state.quietReason === 'goodnight')) ||
    state.lastCreatorMessageAt >= triggeredAt ||
    isWithinQuietHours() ||
    (kind === 'checkin' && state.awaitingReply) ||
    (kind === 'followup' &&
      (isReadFollowUp
        ? !state.readFollowUpAt ||
          Boolean(state.readFollowUpSent) ||
          (state.lastBotMessageAt ?? 0) <= 0 ||
          state.lastCreatorMessageAt >= (state.lastBotMessageAt ?? 0)
        : !state.awaitingReply || state.followUpAt <= 0));

  try {
    const timeNote = buildCreatorTimeNote(state.lastCreatorMessageAt);
    const memoryBody = buildCreatorCheckinMemoryNote();
    const memoryNote =
      [timeNote, memoryBody].filter(Boolean).join('\n\n') || undefined;
    const mood = getCurrentMood({ silentHours: getCreatorSilentHours() });
    const chosenAngle =
      kind === 'checkin' && !isMorningCheckin
        ? pickCheckinAngle(state.lastCheckinAngle)
        : undefined;
    const raw = await generateCreatorCheckin({
      kind,
      memoryNote,
      moodNote: buildMoodPrompt(mood),
      scheduleNote: buildSchedulePrompt(getPartnerDayContext()),
      checkinAngle: chosenAngle,
      recentProactiveTexts: state.recentProactiveTexts,
      readWithoutReply: isReadFollowUp,
      morningCheckin: isMorningCheckin,
    });

    if (shouldCancel()) {
      if (isWithinQuietHours()) {
        deferToWake();
      } else if (!isTransportConnected()) {
        offlineRetryUntil = Date.now() + OFFLINE_RETRY_DELAY_MS;
      } else if (isMorningCheckin && state.lastCreatorMessageAt >= triggeredAt) {
        offlineRetryUntil = Date.now() + OFFLINE_RETRY_DELAY_MS;
      }
      return;
    }

    const parsed = parseReactionReply(raw);
    const rawText = splitReply(
      parsed.kind === 'text' ? parsed.text : '',
      PROACTIVE_MESSAGE_MAX_CHARS,
      { creatorStyle: true }
    )
      .join(' ')
      .trim();
    if (!rawText) {
      logger.error('Creator check-in message was empty');
      if (
        isMorningCheckin &&
        state.nextCheckinAt > 0 &&
        Date.now() - state.nextCheckinAt <= MAX_MORNING_CHECKIN_LATE_MS
      ) {
        offlineRetryUntil = Date.now() + 5 * 60_000;
      } else {
        resetAfterFailedCycle();
      }
      return;
    }
    const text = Math.random() < 0.65 ? stretchEndingLetter(rawText) : rawText;

    let sessionStarted = false;
    let sentId: string | undefined;
    try {
      if (activeTransport.beforeSendProactive) {
        sessionStarted = await activeTransport.beforeSendProactive(shouldCancel);
        if (!sessionStarted) {
          if (isWithinQuietHours()) {
            deferToWake();
          } else if (!isTransportConnected()) {
            offlineRetryUntil = Date.now() + OFFLINE_RETRY_DELAY_MS;
          } else if (isMorningCheckin && state.lastCreatorMessageAt >= triggeredAt) {
            offlineRetryUntil = Date.now() + OFFLINE_RETRY_DELAY_MS;
          }
          return;
        }
      }
      if (shouldCancel()) {
        if (isWithinQuietHours()) {
          deferToWake();
        } else if (!isTransportConnected()) {
          offlineRetryUntil = Date.now() + OFFLINE_RETRY_DELAY_MS;
        } else if (isMorningCheckin && state.lastCreatorMessageAt >= triggeredAt) {
          offlineRetryUntil = Date.now() + OFFLINE_RETRY_DELAY_MS;
        }
        return;
      }
      const sendResult = await activeTransport.sendText(text);
      if (typeof sendResult === 'string' && sendResult) {
        sentId = sendResult;
      }
    } finally {
      if (sessionStarted) {
        activeTransport.afterSendProactive?.();
      }
    }

    const sentAt = Date.now();
    offlineRetryUntil = 0;
    // Save assistant message and anti-repetition history, but never overwrite a reply/goodnight/focus that arrived mid-send.
    saveCreatorAssistantMessage(text);
    state.recentProactiveTexts = [
      ...(state.recentProactiveTexts ?? []),
      text,
    ].slice(-MAX_RECENT_PROACTIVE_TEXTS);
    if (chosenAngle) {
      state.lastCheckinAngle = chosenAngle;
    }
    if (
      state.lastCreatorMessageAt >= triggeredAt ||
      (state.quietUntilReply && !(isMorningCheckin && state.quietReason === 'goodnight'))
    ) {
      saveState();
      return;
    }
    state.awaitingReply = true;
    state.pendingCheckinAt = sentAt;
    if (kind === 'checkin') {
      assignFollowUp(rollFollowUp(sentAt));
      state.readFollowUpAt = undefined;
      state.readFollowUpSent = false;
      if (sentId && !isGoodnightText(text) && !isClosingOrYieldingBotMessage(text)) {
        state.lastBotMessageId = sentId;
        state.lastBotMessageAt = sentAt;
      } else {
        state.lastBotMessageId = undefined;
        state.lastBotMessageAt = undefined;
      }
    } else {
      state.followUpAt = 0;
      state.readFollowUpAt = undefined;
      state.readFollowUpSent = true;
      state.lastBotMessageId = undefined;
      state.lastBotMessageAt = sentAt;
      state.busyReleaseAt = undefined;
    }
    state.nextCheckinAt = 0;
    state.quietUntilReply = false;
    state.quietReason = undefined;
    saveState();
  } catch {
    logger.error('Could not send creator check-in');
    if (state.lastCreatorMessageAt >= triggeredAt) {
      return;
    }
    if (!isTransportConnected()) {
      offlineRetryUntil = Date.now() + OFFLINE_RETRY_DELAY_MS;
      return;
    }
    if (
      isMorningCheckin &&
      state.nextCheckinAt > 0 &&
      Date.now() - state.nextCheckinAt <= MAX_MORNING_CHECKIN_LATE_MS
    ) {
      offlineRetryUntil = Date.now() + 5 * 60_000;
      return;
    }
    resetAfterFailedCycle();
  }
}

async function processDue(): Promise<void> {
  if (processing) {
    return;
  }
  if (!transport || !isEnabledAndConfigured()) {
    return;
  }

  const now = Date.now();
  if (state.quietUntilReply) {
    if (state.quietReason !== 'goodnight' || state.nextCheckinAt <= 0) {
      return;
    }
    if (now - state.nextCheckinAt > MAX_MORNING_CHECKIN_LATE_MS) {
      state.nextCheckinAt = 0;
      saveState();
      return;
    }
    if (state.nextCheckinAt > now) {
      refreshSchedule();
      return;
    }
    if (now < offlineRetryUntil) {
      refreshSchedule();
      return;
    }
    if (!isTransportConnected()) {
      offlineRetryUntil = now + OFFLINE_RETRY_DELAY_MS;
      refreshSchedule();
      return;
    }
    if (hasPendingSleepReply() || isCreatorDmBusy()) {
      offlineRetryUntil = now + 30_000;
      refreshSchedule();
      return;
    }
    if (isWithinQuietHours(now)) {
      state.nextCheckinAt = nextSleepEndAt(now);
      saveState();
      refreshSchedule();
      return;
    }
    offlineRetryUntil = 0;
    processing = true;
    try {
      await sendProactive('checkin', now, { morningCheckin: true });
    } finally {
      processing = false;
      refreshSchedule();
    }
    return;
  }
  if (now < offlineRetryUntil) {
    refreshSchedule();
    return;
  }
  if (!isTransportConnected()) {
    offlineRetryUntil = now + OFFLINE_RETRY_DELAY_MS;
    refreshSchedule();
    return;
  }
  if (hasPendingSleepReply() || isCreatorDmBusy()) {
    offlineRetryUntil = now + 30_000;
    refreshSchedule();
    return;
  }
  offlineRetryUntil = 0;
  if (
    state.readFollowUpAt &&
    state.readFollowUpAt > 0 &&
    !state.readFollowUpSent &&
    state.readFollowUpAt <= now
  ) {
    const lastBotAt = state.lastBotMessageAt ?? 0;
    const isStaleRead =
      lastBotAt <= 0 ||
      now - lastBotAt > READ_FOLLOWUP_MAX_AGE_MS + READ_FOLLOWUP_MAX_MS;
    if (isStaleRead || state.lastCreatorMessageAt >= lastBotAt || isWithinQuietHours(now)) {
      state.readFollowUpAt = undefined;
      if (isStaleRead) {
        state.lastBotMessageId = undefined;
      }
      saveState();
      refreshSchedule();
      return;
    }
    processing = true;
    try {
      if (await hasCreatorRepliedSince(lastBotAt)) {
        scheduleNextAfterReply(Date.now());
        return;
      }
      await sendProactive('followup', now, { readWithoutReply: true });
    } finally {
      processing = false;
      refreshSchedule();
    }
    return;
  }

  if (applyBusyRelease(now)) {
    const activeTarget = state.awaitingReply
      ? state.followUpAt
      : state.nextCheckinAt;
    if (activeTarget > now) {
      refreshSchedule();
      return;
    }
  }

  if (state.awaitingReply) {
    if (state.followUpAt <= 0) {
      // Already sent the follow-up; wait for the creator's reply.
      return;
    }
    if (state.followUpAt > now) {
      refreshSchedule();
      return;
    }
    if (
      state.pendingCheckinAt > 0 &&
      now - state.pendingCheckinAt > MAX_STALE_PENDING_MS
    ) {
      state.followUpAt = 0;
      state.busyReleaseAt = undefined;
      saveState();
      return;
    }
    if (isWithinQuietHours(now)) {
      state.followUpAt = nextSleepEndAt(now);
      state.busyReleaseAt = undefined;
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
    assignNextCheckin(rollNextCheckin(now));
    saveState();
    refreshSchedule();
    return;
  }
  if (state.nextCheckinAt > now) {
    refreshSchedule();
    return;
  }
  if (isWithinQuietHours(now)) {
    state.nextCheckinAt = nextSleepEndAt(now);
    state.busyReleaseAt = undefined;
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
    configured: Boolean(config.creatorMemoryKey) && isAiConfigured(),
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
