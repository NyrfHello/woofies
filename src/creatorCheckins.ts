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
  busyReleaseAt?: number;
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
    state.busyReleaseAt = undefined;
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
  assignNextCheckin(rollNextCheckin(now));
  saveState();
}

function resetAfterFailedCycle(): void {
  state.awaitingReply = false;
  state.pendingCheckinAt = 0;
  state.followUpAt = 0;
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
  triggeredAt: number
): Promise<void> {
  if (!transport || !config.creatorMemoryKey || !isEnabledAndConfigured()) {
    return;
  }
  if (!isTransportConnected()) {
    offlineRetryUntil = Date.now() + OFFLINE_RETRY_DELAY_MS;
    return;
  }

  const activeTransport = transport;
  const deferToWake = (): void => {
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
    state.quietUntilReply ||
    state.lastCreatorMessageAt >= triggeredAt ||
    isWithinQuietHours() ||
    (kind === 'checkin' && state.awaitingReply) ||
    (kind === 'followup' && (!state.awaitingReply || state.followUpAt <= 0));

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
      scheduleNote: buildSchedulePrompt(getPartnerDayContext()),
    });

    if (shouldCancel()) {
      if (isWithinQuietHours()) {
        deferToWake();
      } else if (!isTransportConnected()) {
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
      resetAfterFailedCycle();
      return;
    }
    const text = Math.random() < 0.65 ? stretchEndingLetter(rawText) : rawText;

    let sessionStarted = false;
    try {
      if (activeTransport.beforeSendProactive) {
        sessionStarted = await activeTransport.beforeSendProactive(shouldCancel);
        if (!sessionStarted) {
          if (isWithinQuietHours()) {
            deferToWake();
          } else if (!isTransportConnected()) {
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
        }
        return;
      }
      await activeTransport.sendText(text);
    } finally {
      if (sessionStarted) {
        activeTransport.afterSendProactive?.();
      }
    }

    const sentAt = Date.now();
    offlineRetryUntil = 0;
    // Save assistant message, but never overwrite a reply/goodnight/focus that arrived mid-send.
    saveCreatorAssistantMessage(text);
    if (state.lastCreatorMessageAt >= triggeredAt || state.quietUntilReply) {
      return;
    }
    state.awaitingReply = true;
    state.pendingCheckinAt = sentAt;
    if (kind === 'checkin') {
      assignFollowUp(rollFollowUp(sentAt));
    } else {
      state.followUpAt = 0;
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
    resetAfterFailedCycle();
  }
}

async function processDue(): Promise<void> {
  if (processing) {
    return;
  }
  if (!transport || !isEnabledAndConfigured() || state.quietUntilReply) {
    return;
  }

  const now = Date.now();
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
