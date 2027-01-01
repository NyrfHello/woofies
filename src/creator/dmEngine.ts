import { config } from '../config.js';
import type {
  CreatorDmAdapter,
  IncomingCreatorMessage,
  StoredMessageRef,
} from './types.js';
import {
  getConversationHistory,
  rememberConversationTurn,
} from '../ai/memory.js';
import {
  buildCreatorMemoryPrompt,
  buildCreatorTimeNote,
  isCreatorMemoryEnabled,
  saveCreatorMemoryTurn,
} from '../ai/creatorChat.js';
import { buildMoodPrompt, getCurrentMood, type MoodId } from '../ai/mood.js';
import {
  getStickerDelayMs,
  noteTextReplySent,
  pickMoodSticker,
  recordStickerSent,
  resetStickerState,
} from '../wa/stickers.js';
import {
  buildSchedulePrompt,
  getPartnerDayContext,
  getScheduleDelayMs,
  getSleepDeferAt,
  isUrgentOrSeriousText,
  shouldIgnoreWhileSleeping,
} from '../ai/schedule.js';
import {
  consumePendingSleepReply,
  enqueuePendingSleepReply,
  hasPartialSleepReply,
  hasPendingSleepReply,
  markSleepMessageKeysRead,
  startPendingSleepReplies,
  type PendingSleepReply,
  type SleepDeliveryResult,
} from '../ai/sleepQueue.js';
import {
  getCreatorSilentHours,
  getLastCreatorMessageAt,
  isGoodnightText,
  noteBotMessageSent,
  noteCreatorMessage,
} from '../creatorCheckins.js';
import {
  AiError,
  generateReply,
  isAiConfigured,
  type ChatMessage,
} from '../ai/provider.js';
import {
  ALLOWED_REACTION_EMOJIS,
  getCreatorDmTypingDelayMs,
  getCreatorReplyDelayMs,
  getInterBubblePauseMs,
  getReactionDelayMs,
  getResumeTypingDelayMs,
  getTypingStopPauseMs,
  parseReactionReply,
  shouldPauseWhileTyping,
  splitReply,
  stretchEndingLetter,
  stretchInlineShortWords,
  wait,
  waitWhileTyping,
} from '../ai/response.js';
import { recordAiFailure, recordAiReply } from '../stats.js';
import { logger } from '../utils/logger.js';

const USER_MINUTE_LIMIT = 3;
const MAX_ACTIVE_REQUESTS = 2;
const REQUEST_LIMIT_MS = 60_000;
const CREATOR_DM_QUIET_MS = 5_000;
const CREATOR_DM_TYPING_HOLD_MS = 10_000;
const ACTIVE_CHAT_WINDOW_MS = 5 * 60_000;
const RECENT_REPLY_CLOSING_WINDOW_MS = 10 * 60_000;
const SLEEP_BUSY_RETRY_MS = 15_000;
const CREATOR_STRETCH_CHANCE = 0.65;
const PLAIN_ACK_READ_ONLY_CHANCE = 0.45;
const MAX_PLAIN_ACK_STREAK = 2;
const TEXT_ONLY_RETRY_NOTE =
  'Balas dengan teks biasa saja kali ini. JANGAN gunakan tag [REACT:...], [reacted:...], [seen], atau emoji reaksi tunggal.';
const MISSED_SLEEP_NOTE =
  'Catatan: semalam/tadi kamu sempat ketiduran jadi chat creator baru kebaca dan kebalas sekarang. Selipin permintaan maaf kecil yang manis kalau pas.';

const cooldowns = new Map<string, number>();
const recentRequests = new Map<string, number[]>();
let activeRequests = 0;

function pruneRateLimitMaps(now: number, cooldownMs: number): void {
  const maxAge = Math.max(cooldownMs, REQUEST_LIMIT_MS);
  for (const [key, time] of cooldowns) {
    if (now - time >= maxAge) {
      cooldowns.delete(key);
    }
  }
  for (const [userId, times] of recentRequests) {
    const fresh = times.filter((time) => now - time < REQUEST_LIMIT_MS);
    if (fresh.length === 0) {
      recentRequests.delete(userId);
    } else if (fresh.length !== times.length) {
      recentRequests.set(userId, fresh);
    }
  }
}

/** Shared retry wait calculation across creator DM and public Discord chat. */
export function getAiRetryWaitMs(
  userId: string,
  conversationKey: string
): number {
  const now = Date.now();
  const cooldownMs = config.ai.cooldownSeconds * 1000;
  const previous = cooldowns.get(conversationKey) ?? 0;
  let waitMs = Math.max(0, previous + cooldownMs - now);

  const requests = (recentRequests.get(userId) ?? []).filter(
    (time) => now - time < REQUEST_LIMIT_MS
  );
  if (requests.length >= USER_MINUTE_LIMIT) {
    waitMs = Math.max(waitMs, requests[0] + REQUEST_LIMIT_MS - now);
  }

  if (activeRequests >= MAX_ACTIVE_REQUESTS) {
    waitMs = Math.max(waitMs, 2_000);
  }

  return Math.max(waitMs, 500);
}

/** Shared request slot reservation enforcing MAX_ACTIVE_REQUESTS globally. */
export function reserveAiRequest(
  userId: string,
  conversationKey: string
): boolean {
  const now = Date.now();
  const cooldownMs = config.ai.cooldownSeconds * 1000;
  pruneRateLimitMaps(now, cooldownMs);

  const previous = cooldowns.get(conversationKey) ?? 0;
  if (now - previous < cooldownMs || activeRequests >= MAX_ACTIVE_REQUESTS) {
    return false;
  }

  const requests = (recentRequests.get(userId) ?? []).filter(
    (time) => now - time < REQUEST_LIMIT_MS
  );
  if (requests.length >= USER_MINUTE_LIMIT) {
    return false;
  }

  requests.push(now);
  recentRequests.set(userId, requests);
  cooldowns.set(conversationKey, now);
  activeRequests += 1;
  return true;
}

/** Releases one previously reserved global AI request slot. */
export function releaseAiRequest(): void {
  activeRequests = Math.max(0, activeRequests - 1);
}

const QUESTION_PATTERN =
  /\?|\b(?:apa|apakah|kenapa|knp|mengapa|gimana|gmn|bagaimana|kapan|siapa|dimana|di\s+mana|kemana|ke\s+mana|berapa|yang\s+mana|yg\s+mana|what|why|how|when|who|where|which)\b/i;
const ASSISTANT_IMPLICIT_QUESTION_PATTERN =
  /\b(?:udah|sudah)\b.*\b(?:belom|belum)\b|\b(?:belom|belum|gak|ga|nggak|engga|enggak|kan|[a-z]+kah)(?:\s+(?:nih|ya+|sih|deh|dong|tuh|kamu|bae+|beb+|sayang+))?[^\p{L}\p{N}]*$/iu;
const CLOSING_ACK_TOKEN =
  '(?:ok+e*y*a*|okay+|okaey+|okie+|sip+|siap+|iya+|ya+p?|yup+|yep+|yes+|yoi+|ho+h+|he+h+|makasih+|makasi+|thanks+|thank\\s+you+|thx|tengkyu|noted|baik(?:lah)?|ya\\s*udah|udah)';
const CLOSING_FILLER_TOKEN =
  '(?:deh|ya+|nih|kok|dong|banget|bae+|beb+|sayang+|sya+|sha+|masha|saa+)';
// Deduplicated prefix token (omits `ya+`, which is already in CLOSING_ACK_TOKEN) to avoid exponential backtracking.
const LAST_CHAT_PREFIX_TOKEN =
  '(?:ok+e*y*a*|okay+|okaey+|okie+|sip+|siap+|iya+|yap?|yup+|yep+|yes+|yoi+|ho+h+|he+h+|makasih+|makasi+|thanks+|thank\\s+you+|thx|tengkyu|noted|baik(?:lah)?|ya\\s*udah|udah|deh|nih|kok|dong|banget|bae+|beb+|sayang+|sya+|sha+|masha|saa+|ini|dah|aku)';
const CLOSING_ACK_PATTERN = new RegExp(
  `^${CLOSING_ACK_TOKEN}(?:\\s+${CLOSING_ACK_TOKEN})*(?:\\s+${CLOSING_FILLER_TOKEN})*$`,
  'i'
);
const CLOSING_LOVE_PATTERN =
  /^(?:(?:ok+e*y*a*|okay+|iya+|ya+|gn+|good\s*night+|nighty\s*night+|sweet\s+dreams+)(?:\s+(?:too+|juga+|bae+|beb+|sayang+|sya+|sha+|masha|saa+))*[,\s]+)?(?:i\s+)?(?:love\s+(?:you+|u)|luv\s+u)(?:\s+(?:too+|more+|so\s+much))?(?:\s+(?:bae+|beb+|sayang+|sya+|sha+|masha|saa+))*$/i;
const CLOSING_LOVE_TOO_PATTERN = /\b(?:love\s+(?:you+|u)|luv\s+u)\s+too+\b/i;
const CLOSING_GOODNIGHT_PATTERN =
  /^(?:(?:ok+e*y*a*|okay+|iya+|ya+|ya\s*udah)(?:\s+(?:bae+|beb+|sayang+|sya+|sha+|masha|saa+))?[,\s]+)?(?:good\s*night+|nighty\s*night+|sweet\s+dreams+|gn+|selamat\s+tidur|met\s+tidur|(?:aku\s+)?(?:mau|pengen|otw)\s+(?:tidur|bobo)(?:\s+dulu+)?|(?:tidur|bobo)\s+dulu+)(?:\s+(?:too+|juga+|ya+|deh|bae+|beb+|sayang+|sya+|sha+|masha|saa+))*(?:[,\s]+(?:sweet\s+dreams+|(?:i\s+)?(?:love\s+(?:you+|u)|luv\s+u)(?:\s+(?:too+|more+|so\s+much))?))?(?:\s+(?:bae+|beb+|sayang+|sya+|sha+|masha|saa+))*$/i;
const CLOSING_GOODMORNING_PATTERN =
  /^(?:(?:ok+e*y*a*|okay+|iya+|ya+|ya\s*udah)(?:\s+(?:bae+|beb+|sayang+|sya+|sha+|masha|saa+))?[,\s]+)?(?:good\s*morning+|morning+|gm|selamat\s+pagi+|met\s+pagi+|pagi+)(?:\s+(?:too+|juga+|ya+|deh|bae+|beb+|sayang+|sya+|sha+|masha|saa+))*(?:[,\s]+have\s+a\s+(?:great|nice)\s+day(?:\s+(?:too+|juga+|ya+|bae+|beb+|sayang+|sya+|sha+|masha|saa+))*)?(?:[,\s]+(?:i\s+)?(?:love\s+(?:you+|u)|luv\s+u)(?:\s+(?:too+|more+|so\s+much))?)?(?:\s+(?:bae+|beb+|sayang+|sya+|sha+|masha|saa+))*$/i;
const GOODMORNING_TEXT_PATTERN =
  /\b(?:good\s*morning+|selamat\s+pagi+|met\s+pagi+)\b|^(?:(?:hai+|halo+|hey+|iya+|ya+|oke+|okay+|okey+|hehe+)\s+)*(?:morning+|gm|pagi+)(?:\s+(?:juga+|too+|ya+|bae+|beb+|sayang+|sya+|sha+|masha|saa+))*[^\p{L}\p{N}\n]*$/imu;
const EXPLICIT_LAST_CHAT_PATTERN = new RegExp(
  `^(?:${LAST_CHAT_PREFIX_TOKEN}[,\\s]+)*last\\s*chat+(?:s|nya+)?(?:[,\\s]+(?:di\\s+aku+|dulu+|aja+|${CLOSING_FILLER_TOKEN}))*$`,
  'i'
);
const ASSISTANT_LOVE_PATTERN = /\b(?:love\s+(?:you+|u)|luv\s+u)\b/i;
const ASSISTANT_LOVE_MORE_PATTERN = /\b(?:love\s+(?:you+|u)|luv\s+u)\s+more+\b/i;

function getLastAssistantMessage(messages: ChatMessage[]): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === 'assistant') {
      return messages[index].content;
    }
  }
  return null;
}

const SINGLE_TRAILING_EMOTICON_PATTERN =
  /(?:[:;]-?[)(pPdDoO3><|/\\*]+|[>^<;=~][wWoO_.-][><;=^~])$/;

/** Linear-time O(N) removal of trailing whitespace, emoticons, and non-alphanumeric punctuation. */
function stripTrailingDecoration(text: string): string {
  let end = text.trimEnd().length;
  while (end > 0) {
    const slice = text.slice(0, end);
    const trimmed = slice.trimEnd();
    if (trimmed.length !== end) {
      end = trimmed.length;
      continue;
    }
    const emoMatch = SINGLE_TRAILING_EMOTICON_PATTERN.exec(slice);
    if (emoMatch) {
      end = emoMatch.index;
      continue;
    }
    // Walk back one Unicode code point if it is not a letter, number, or whitespace.
    const prevCodeUnit = slice.charCodeAt(end - 1);
    const step =
      end >= 2 && prevCodeUnit >= 0xdc00 && prevCodeUnit <= 0xdfff ? 2 : 1;
    const ch = slice.slice(end - step, end);
    if (!/[\p{L}\p{N}\s]/u.test(ch)) {
      end -= step;
      continue;
    }
    break;
  }
  return text.slice(0, end).trim();
}

function isGoodmorningText(text: string): boolean {
  return GOODMORNING_TEXT_PATTERN.test(text.trim());
}

function isExplicitLastChatText(text: string): boolean {
  const lines = text
    .split(/\r?\n/)
    .map((line) => stripTrailingDecoration(line))
    .filter(Boolean);
  if (lines.length === 0) {
    return false;
  }
  const lastLine = lines[lines.length - 1];
  if (lastLine.length <= 60 && EXPLICIT_LAST_CHAT_PATTERN.test(lastLine)) {
    return true;
  }
  const commaIdx = lastLine.lastIndexOf(',');
  if (commaIdx > 0) {
    const prefix = stripTrailingDecoration(lastLine.slice(0, commaIdx));
    const tail = stripTrailingDecoration(lastLine.slice(commaIdx + 1));
    if (
      tail.length <= 60 &&
      EXPLICIT_LAST_CHAT_PATTERN.test(tail) &&
      (CLOSING_GOODNIGHT_PATTERN.test(prefix) ||
        CLOSING_GOODMORNING_PATTERN.test(prefix) ||
        CLOSING_LOVE_PATTERN.test(prefix) ||
        CLOSING_ACK_PATTERN.test(prefix))
    ) {
      return true;
    }
  }
  return false;
}

function isGreetingClosing(text: string, messages: ChatMessage[]): boolean {
  const cleaned = stripTrailingDecoration(text);
  if (!cleaned || cleaned.length > 60) {
    return false;
  }
  const lastAssistant = getLastAssistantMessage(messages);
  if (!lastAssistant) {
    return false;
  }
  if (
    QUESTION_PATTERN.test(lastAssistant) ||
    ASSISTANT_IMPLICIT_QUESTION_PATTERN.test(lastAssistant.trim())
  ) {
    return false;
  }
  if (
    CLOSING_LOVE_TOO_PATTERN.test(cleaned) &&
    !ASSISTANT_LOVE_MORE_PATTERN.test(lastAssistant)
  ) {
    return false;
  }
  return (
    (isGoodnightText(lastAssistant) && CLOSING_GOODNIGHT_PATTERN.test(cleaned)) ||
    (isGoodmorningText(lastAssistant) && CLOSING_GOODMORNING_PATTERN.test(cleaned))
  );
}

function isClosingPatternMatch(text: string): boolean {
  if (isExplicitLastChatText(text)) {
    return true;
  }
  const cleaned = stripTrailingDecoration(text);
  if (!cleaned || cleaned.length > 60) {
    return false;
  }
  return (
    CLOSING_GOODNIGHT_PATTERN.test(cleaned) ||
    CLOSING_GOODMORNING_PATTERN.test(cleaned) ||
    CLOSING_LOVE_PATTERN.test(cleaned) ||
    CLOSING_ACK_PATTERN.test(cleaned)
  );
}

function isClosingLastChat(text: string, messages: ChatMessage[]): boolean {
  if (isExplicitLastChatText(text)) {
    return true;
  }
  const cleaned = stripTrailingDecoration(text);
  if (!cleaned || cleaned.length > 60) {
    return false;
  }

  const lastAssistant = getLastAssistantMessage(messages);
  if (
    lastAssistant &&
    (QUESTION_PATTERN.test(lastAssistant) ||
      ASSISTANT_IMPLICIT_QUESTION_PATTERN.test(lastAssistant.trim()))
  ) {
    return false;
  }

  const hasLoveToo = CLOSING_LOVE_TOO_PATTERN.test(cleaned);
  const botSaidLoveMore = Boolean(
    lastAssistant && ASSISTANT_LOVE_MORE_PATTERN.test(lastAssistant)
  );
  // Let "i love you too" reach the model so it replies "i love you more" unless it already did.
  if (hasLoveToo && !botSaidLoveMore) {
    return false;
  }

  if (
    lastAssistant &&
    isGoodnightText(lastAssistant) &&
    CLOSING_GOODNIGHT_PATTERN.test(cleaned)
  ) {
    return true;
  }
  if (
    lastAssistant &&
    isGoodmorningText(lastAssistant) &&
    CLOSING_GOODMORNING_PATTERN.test(cleaned)
  ) {
    return true;
  }
  if (
    lastAssistant &&
    ASSISTANT_LOVE_PATTERN.test(lastAssistant) &&
    CLOSING_LOVE_PATTERN.test(cleaned)
  ) {
    return true;
  }
  return CLOSING_ACK_PATTERN.test(cleaned);
}

const PLAIN_ACK_TOKEN =
  '(?:ok+e*y*a*|okay+|okaey+|okie+|sip+|siap+|iya+|ya+p?|yup+|yep+|yes+|yoi+|noted|baik(?:lah)?|ya\\s*udah)';
const PLAIN_ACK_PATTERN = new RegExp(
  `^${PLAIN_ACK_TOKEN}(?:\\s+${PLAIN_ACK_TOKEN})*(?:\\s+${CLOSING_FILLER_TOKEN})*$`,
  'i'
);

function isPlainClosingAck(text: string): boolean {
  if (isExplicitLastChatText(text)) {
    return false;
  }
  const cleaned = stripTrailingDecoration(text);
  if (!cleaned || cleaned.length > 60) {
    return false;
  }
  // Exclude gratitude ("makasih", "thanks"), laughter ("heh"), and ambiguous "udah" so they still receive 🤍.
  return (
    PLAIN_ACK_PATTERN.test(cleaned) &&
    !CLOSING_GOODNIGHT_PATTERN.test(cleaned) &&
    !CLOSING_GOODMORNING_PATTERN.test(cleaned) &&
    !CLOSING_LOVE_PATTERN.test(cleaned)
  );
}

function choosePlainAckAction(): 'react' | 'seen' {
  if (lastPlainAckAction && plainAckStreak >= MAX_PLAIN_ACK_STREAK) {
    return lastPlainAckAction === 'react' ? 'seen' : 'react';
  }
  return Math.random() < PLAIN_ACK_READ_ONLY_CHANCE ? 'seen' : 'react';
}

function recordPlainAckAction(action: 'react' | 'seen'): void {
  if (lastPlainAckAction === action) {
    plainAckStreak += 1;
  } else {
    lastPlainAckAction = action;
    plainAckStreak = 1;
  }
}

function stretchCreatorBubbles(chunks: string[]): void {
  if (Math.random() >= CREATOR_STRETCH_CHANCE) {
    return;
  }
  for (let index = 0; index < chunks.length; index += 1) {
    chunks[index] =
      index === chunks.length - 1
        ? stretchEndingLetter(chunks[index])
        : stretchInlineShortWords(chunks[index]);
  }
}

function pickReactionEmoji(): string | null {
  const emojis: readonly string[] = ALLOWED_REACTION_EMOJIS;
  if (emojis.length === 0) {
    return null;
  }
  return emojis[Math.floor(Math.random() * emojis.length)];
}

function canAllowReactionOnly(
  text: string,
  messages: ChatMessage[],
  silentHours: number
): boolean {
  if (silentHours >= 2 && !isGreetingClosing(text, messages)) return false;
  if (isUrgentOrSeriousText(text)) return false;
  if (QUESTION_PATTERN.test(text)) return false;

  const lastAssistant = getLastAssistantMessage(messages);
  if (/^\[(?:react(?:ed)?:|seen\])/i.test(lastAssistant?.trim() ?? '')) {
    return false;
  }

  if (
    isGoodnightText(text) &&
    !(lastAssistant && isGoodnightText(lastAssistant))
  ) {
    return false;
  }

  return true;
}

function buildCreatorPromptForReply(
  currentText: string,
  conversationKey: string,
  replyContext?: string
): {
  prompt: ChatMessage[];
  memoryNote?: string;
  usesCreatorMemory: boolean;
} {
  const creatorPrompt = isCreatorMemoryEnabled()
    ? buildCreatorMemoryPrompt(currentText, replyContext)
    : null;

  if (creatorPrompt) {
    return {
      prompt: creatorPrompt.messages,
      memoryNote: creatorPrompt.memoryNote || undefined,
      usesCreatorMemory: true,
    };
  }

  const prompt = [...getConversationHistory(conversationKey)];
  prompt.push({
    role: 'user',
    content: replyContext
      ? `Replied-to message: ${replyContext}\n${currentText}`
      : currentText,
  });
  return { prompt, usesCreatorMemory: false };
}

interface QueuedCreatorMessage {
  ref: unknown;
  text: string;
  replyContext?: string;
  storedKeys?: StoredMessageRef[];
  alreadyRead?: boolean;
  silentHours: number;
  lastCreatorMessageAt: number;
  missedWhileSleeping?: boolean;
}

let activeAdapter: CreatorDmAdapter<unknown> | null = null;
let creatorBurst: QueuedCreatorMessage[] = [];
let creatorFlushTimer: ReturnType<typeof setTimeout> | null = null;
let creatorFlushing = false;
let creatorLastMessageAt = 0;
let creatorLastTypingAt = 0;
let creatorScheduleReadyAt = 0;
let creatorMessageVersion = 0;
let lastCreatorBotReplyAt = 0;
let lastPlainAckAction: 'react' | 'seen' | null = null;
let plainAckStreak = 0;
let sleepDeliverySending = false;
let stopped = false;

/** Registers or refreshes the active platform DM adapter (idempotent on reconnect). */
export function registerCreatorDmAdapter<TMessageRef>(
  adapter: CreatorDmAdapter<TMessageRef>
): void {
  activeAdapter = adapter as CreatorDmAdapter<unknown>;
  stopped = false;
  if (creatorBurst.length > 0 && !creatorFlushing) {
    scheduleCreatorFlush();
  }
}

function creatorQuietRemainingMs(): number {
  const now = Date.now();
  return Math.max(
    0,
    Math.max(
      creatorLastMessageAt + CREATOR_DM_QUIET_MS,
      creatorLastTypingAt + CREATOR_DM_TYPING_HOLD_MS
    ) - now
  );
}

function creatorScheduleRemainingMs(): number {
  if (creatorScheduleReadyAt <= 0) return 0;
  return Math.max(0, creatorScheduleReadyAt - Date.now());
}

async function waitUntilCreatorQuiet(): Promise<void> {
  while (!stopped && creatorQuietRemainingMs() > 0) {
    await wait(Math.min(creatorQuietRemainingMs() + 25, 250));
  }
}

async function waitForStickerDelay(
  delayMs: number,
  version: number
): Promise<boolean> {
  const deadline = Date.now() + delayMs;
  while (true) {
    if (stopped || creatorMessageVersion !== version || creatorQuietRemainingMs() > 0) {
      return false;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) return true;
    await wait(Math.min(remaining + 25, 250));
  }
}

async function waitForCreatorQuietDelay(
  delayMs: number,
  version: number
): Promise<boolean> {
  const deadline = Date.now() + delayMs;
  while (true) {
    if (stopped || creatorMessageVersion !== version) return false;
    const now = Date.now();
    const remaining = Math.max(deadline - now, creatorQuietRemainingMs());
    if (remaining <= 0) return true;
    await wait(Math.min(remaining + 25, 250));
  }
}

function scheduleCreatorFlush(): void {
  if (creatorFlushTimer) {
    clearTimeout(creatorFlushTimer);
    creatorFlushTimer = null;
  }
  if (stopped || !activeAdapter || creatorBurst.length === 0 || creatorFlushing) {
    return;
  }

  const delay =
    Math.max(creatorQuietRemainingMs(), creatorScheduleRemainingMs(), 0) + 25;
  creatorFlushTimer = setTimeout(() => {
    creatorFlushTimer = null;
    if (stopped) return;
    if (creatorScheduleRemainingMs() > 0) {
      scheduleCreatorFlush();
      return;
    }
    void flushCreatorBurst();
  }, delay);
  creatorFlushTimer.unref?.();
}

function isActiveCreatorChat(now = Date.now()): boolean {
  return (
    lastCreatorBotReplyAt > 0 &&
    now - lastCreatorBotReplyAt <= ACTIVE_CHAT_WINDOW_MS
  );
}

function collectUnread(batch: QueuedCreatorMessage[]): {
  unreadItems: QueuedCreatorMessage[];
  refs: unknown[];
  keys: StoredMessageRef[];
} {
  const unreadItems: QueuedCreatorMessage[] = [];
  const refs: unknown[] = [];
  const keys: StoredMessageRef[] = [];
  for (const item of batch) {
    if (item.alreadyRead) continue;
    unreadItems.push(item);
    refs.push(item.ref);
    if (item.storedKeys && item.storedKeys.length > 0) {
      keys.push(...item.storedKeys);
    }
  }
  return { unreadItems, refs, keys };
}

function markItemsRead(items: QueuedCreatorMessage[]): void {
  for (const item of items) {
    item.alreadyRead = true;
  }
}

/** True when creator DM flush, burst queue, or morning sleep delivery is currently active. */
export function isCreatorDmBusy(): boolean {
  const typingActive =
    creatorLastTypingAt > 0 && Date.now() - creatorLastTypingAt < 20_000;
  return (
    creatorFlushing ||
    creatorBurst.length > 0 ||
    sleepDeliverySending ||
    typingActive
  );
}

/** Handles one verified creator DM message across Discord or WhatsApp. */
export function handleCreatorInbound<TMessageRef>(
  msg: IncomingCreatorMessage<TMessageRef>
): void {
  if (stopped || !activeAdapter) return;

  const lastCreatorMessageAt = getLastCreatorMessageAt();
  const silentHours = getCreatorSilentHours();
  noteCreatorMessage(msg.text);

  const now = Date.now();
  const isFirstInQueue = creatorBurst.length === 0 && creatorScheduleReadyAt === 0;
  const urgent = isUrgentOrSeriousText(msg.text);
  const activeChat = isActiveCreatorChat(now);
  const dayContext = getPartnerDayContext(now);
  const incomingKeys = msg.storedKey ? [msg.storedKey] : undefined;

  if (
    isExplicitLastChatText(msg.text) &&
    !sleepDeliverySending &&
    !hasPartialSleepReply()
  ) {
    const deferred =
      dayContext.schedule === 'sleep' && hasPendingSleepReply()
        ? consumePendingSleepReply()
        : null;
    if (deferred) {
      const deferredKeys = (deferred.messageKeys ?? []).filter(
        (key): key is StoredMessageRef => key !== null
      );
      const mergedKeys = [...deferredKeys, ...(incomingKeys ?? [])];
      creatorBurst.push({
        ref: msg.ref,
        text: `${deferred.texts.join('\n')}\n${msg.text}`,
        replyContext: msg.replyContext,
        storedKeys: mergedKeys.length > 0 ? mergedKeys : undefined,
        silentHours: deferred.silentHours,
        lastCreatorMessageAt: deferred.lastCreatorMessageAt,
        missedWhileSleeping: true,
      });
    } else {
      creatorBurst.push({
        ref: msg.ref,
        text: msg.text,
        replyContext: msg.replyContext,
        storedKeys: incomingKeys,
        silentHours,
        lastCreatorMessageAt,
      });
    }
    creatorLastMessageAt = now;
    creatorLastTypingAt = 0;
    creatorMessageVersion += 1;
    creatorScheduleReadyAt = now;
    if (!creatorFlushing) scheduleCreatorFlush();
    return;
  }

  if (
    urgent &&
    hasPendingSleepReply() &&
    !sleepDeliverySending &&
    !hasPartialSleepReply()
  ) {
    const deferred = consumePendingSleepReply();
    if (deferred) {
      const deferredKeys = (deferred.messageKeys ?? []).filter(
        (key): key is StoredMessageRef => key !== null
      );
      const mergedKeys = [...deferredKeys, ...(incomingKeys ?? [])];
      creatorBurst.push({
        ref: msg.ref,
        text: `${deferred.texts.join('\n')}\n${msg.text}`,
        replyContext: msg.replyContext,
        storedKeys: mergedKeys.length > 0 ? mergedKeys : undefined,
        silentHours: deferred.silentHours,
        lastCreatorMessageAt: deferred.lastCreatorMessageAt,
        missedWhileSleeping: true,
      });
      creatorLastMessageAt = now;
      creatorLastTypingAt = 0;
      creatorMessageVersion += 1;
      creatorScheduleReadyAt = now;
      if (!creatorFlushing) scheduleCreatorFlush();
      return;
    }
  }

  if (!urgent && dayContext.schedule === 'sleep') {
    const recentReply =
      lastCreatorBotReplyAt > 0 &&
      now - lastCreatorBotReplyAt <= RECENT_REPLY_CLOSING_WINDOW_MS;
    if (!hasPendingSleepReply() && isClosingPatternMatch(msg.text)) {
      const { prompt } = buildCreatorPromptForReply(
        msg.text,
        activeAdapter.conversationKey
      );
      const allowSleepClosing = recentReply || isGreetingClosing(msg.text, prompt);
      if (
        allowSleepClosing &&
        isClosingLastChat(msg.text, prompt) &&
        canAllowReactionOnly(msg.text, prompt, silentHours)
      ) {
        creatorBurst.push({
          ref: msg.ref,
          text: msg.text,
          replyContext: msg.replyContext,
          storedKeys: incomingKeys,
          silentHours,
          lastCreatorMessageAt,
        });
        creatorLastMessageAt = now;
        creatorLastTypingAt = 0;
        creatorMessageVersion += 1;
        creatorScheduleReadyAt = now;
        if (!creatorFlushing) scheduleCreatorFlush();
        return;
      }
    }

    if (hasPendingSleepReply()) {
      enqueuePendingSleepReply(msg.text, {
        deliverAt: getSleepDeferAt(now),
        lastCreatorMessageAt,
        silentHours,
        now,
        storedKey: msg.storedKey,
        creatorKey: config.creatorMemoryKey,
      });
      return;
    }
    if (isFirstInQueue && !activeChat && shouldIgnoreWhileSleeping()) {
      enqueuePendingSleepReply(msg.text, {
        deliverAt: getSleepDeferAt(now),
        lastCreatorMessageAt,
        silentHours,
        now,
        storedKey: msg.storedKey,
        creatorKey: config.creatorMemoryKey,
      });
      return;
    }
  }

  creatorBurst.push({
    ref: msg.ref,
    text: msg.text,
    replyContext: msg.replyContext,
    storedKeys: incomingKeys,
    silentHours,
    lastCreatorMessageAt,
  });
  creatorLastMessageAt = now;
  creatorLastTypingAt = 0;
  creatorMessageVersion += 1;

  if (urgent) {
    creatorScheduleReadyAt = now;
  } else if (isFirstInQueue) {
    creatorScheduleReadyAt =
      now + getScheduleDelayMs(dayContext.schedule, activeChat);
  }

  if (!creatorFlushing) scheduleCreatorFlush();
}

/** Extends the quiet hold while the creator is actively typing. */
export function handleCreatorTypingStarted(): void {
  if (stopped) return;
  creatorLastTypingAt = Date.now();
  if (!creatorFlushing && creatorBurst.length > 0) {
    scheduleCreatorFlush();
  }
}

/** Ends the typing hold when the creator pauses/stops typing. */
export function handleCreatorTypingStopped(): void {
  creatorLastTypingAt = 0;
  if (!stopped && !creatorFlushing && creatorBurst.length > 0) {
    scheduleCreatorFlush();
  }
}

/** Stops timers and active bursts cleanly during shutdown without clearing sleepQueue. */
export function stopCreatorDmEngine(): void {
  stopped = true;
  creatorMessageVersion += 1;
  creatorBurst = [];
  creatorScheduleReadyAt = 0;
  lastPlainAckAction = null;
  plainAckStreak = 0;
  resetStickerState();
  if (creatorFlushTimer) {
    clearTimeout(creatorFlushTimer);
    creatorFlushTimer = null;
  }
}

async function flushCreatorBurst(): Promise<void> {
  if (creatorFlushing || creatorBurst.length === 0 || stopped || !activeAdapter) {
    return;
  }
  creatorFlushing = true;

  try {
    while (!stopped && activeAdapter && creatorBurst.length > 0) {
      const adapter = activeAdapter;
      if (sleepDeliverySending) {
        creatorScheduleReadyAt = Math.max(
          creatorScheduleReadyAt,
          Date.now() + 500
        );
        break;
      }
      if (adapter.isConnected?.() === false) {
        creatorScheduleReadyAt = Math.max(
          creatorScheduleReadyAt,
          Date.now() + 5_000
        );
        break;
      }

      await waitUntilCreatorQuiet();
      if (stopped || creatorBurst.length === 0) break;

      const batch = creatorBurst.splice(0);
      const version = creatorMessageVersion;
      const combinedText = batch.map((item) => item.text).join('\n');
      const lastItem = batch[batch.length - 1];

      const contexts: string[] = [];
      for (const item of batch) {
        const context =
          item.replyContext ?? (await adapter.resolveReplyContext?.(item.ref));
        if (context && !contexts.includes(context)) {
          contexts.push(context);
        }
      }
      const replyContext = contexts.length > 0 ? contexts.join('\n') : undefined;
      const { prompt, memoryNote, usesCreatorMemory } =
        buildCreatorPromptForReply(
          combinedText,
          adapter.conversationKey,
          replyContext
        );

      if (stopped) break;
      if (creatorMessageVersion !== version) {
        creatorBurst.unshift(...batch);
        continue;
      }

      let sessionOpened = false;
      try {
        const isExplicitLastChat = isExplicitLastChatText(lastItem.text);
        if (
          isExplicitLastChat ||
          (isClosingLastChat(combinedText, prompt) &&
            canAllowReactionOnly(combinedText, prompt, batch[0].silentHours))
        ) {
          const isPlainAck = !isExplicitLastChat && isPlainClosingAck(combinedText);
          const canSendSeen = adapter.supportsReadReceipts?.() === true;
          const ackAction =
            isPlainAck && canSendSeen ? choosePlainAckAction() : 'react';
          const reactOnlyEmoji = ackAction === 'react' ? pickReactionEmoji() : null;
          if (ackAction === 'seen' || reactOnlyEmoji) {
            if (
              !(await waitForCreatorQuietDelay(getReactionDelayMs(), version))
            ) {
              if (!stopped) creatorBurst.unshift(...batch);
              continue;
            }
            if (adapter.isConnected?.() === false) {
              if (!stopped) {
                creatorBurst.unshift(...batch);
                creatorScheduleReadyAt = Math.max(
                  creatorScheduleReadyAt,
                  Date.now() + 5_000
                );
              }
              break;
            }
            const unread = collectUnread(batch);
            if (adapter.onBatchOpened) {
              sessionOpened = true;
              await adapter.onBatchOpened(unread.refs, unread.keys);
              if (stopped) break;
              markItemsRead(unread.unreadItems);
            }
            getCurrentMood({
              lastUserMessage: combinedText,
              silentHours: batch[0].silentHours,
            });
            if (ackAction === 'seen') {
              const storedSeen = '[seen]';
              if (usesCreatorMemory) {
                saveCreatorMemoryTurn(combinedText, storedSeen);
              } else {
                rememberConversationTurn(
                  adapter.conversationKey,
                  combinedText,
                  storedSeen
                );
              }
              recordPlainAckAction('seen');
              continue;
            }
            try {
              await adapter.react(lastItem.ref, reactOnlyEmoji!);
              const storedReaction = `[reacted: ${reactOnlyEmoji!}]`;
              if (usesCreatorMemory) {
                saveCreatorMemoryTurn(combinedText, storedReaction);
              } else {
                rememberConversationTurn(
                  adapter.conversationKey,
                  combinedText,
                  storedReaction
                );
              }
              if (isPlainAck && canSendSeen) {
                recordPlainAckAction('react');
              }
              recordAiReply();
            } catch {
              logger.error('Could not add creator DM reaction');
            }
            continue;
          }
        }

        const isUrgent = isUrgentOrSeriousText(combinedText);
        const activeChat = isActiveCreatorChat();
        const followUpOpen = adapter.isSessionActive?.() === true;
        const preOpenDelayMs = followUpOpen
          ? 800 + Math.floor(Math.random() * 1_201)
          : adapter.getPreOpenDelayMs
            ? adapter.getPreOpenDelayMs(isUrgent, activeChat)
            : getCreatorDmTypingDelayMs(isUrgent, activeChat);

        if (!(await waitForCreatorQuietDelay(preOpenDelayMs, version))) {
          if (!stopped) creatorBurst.unshift(...batch);
          continue;
        }

        const unread = collectUnread(batch);
        if (adapter.onBatchOpened) {
          sessionOpened = true;
          await adapter.onBatchOpened(unread.refs, unread.keys);
          markItemsRead(unread.unreadItems);
        }

        const afterReadPauseMs = adapter.getAfterReadPauseMs
          ? adapter.getAfterReadPauseMs(isUrgent, activeChat)
          : 0;
        if (afterReadPauseMs > 0) {
          if (!(await waitForCreatorQuietDelay(afterReadPauseMs, version))) {
            if (!stopped) creatorBurst.unshift(...batch);
            continue;
          }
        }

        if (
          !reserveAiRequest(adapter.rateLimitKey, adapter.conversationKey)
        ) {
          if (!stopped) {
            creatorBurst.unshift(...batch);
            creatorScheduleReadyAt = Math.max(
              creatorScheduleReadyAt,
              Date.now() +
                getAiRetryWaitMs(adapter.rateLimitKey, adapter.conversationKey)
            );
          }
          break;
        }

        const sentChunks: string[] = [];
        let lastSentId: string | undefined;
        let lastSendStartedAt = 0;
        let aborted = false;
        let stickerMood: MoodId | null = null;
        try {
          const timeNote = buildCreatorTimeNote(batch[0].lastCreatorMessageAt);
          const missedSleepNote = batch.some((item) => item.missedWhileSleeping)
            ? MISSED_SLEEP_NOTE
            : undefined;
          const combinedMemoryNote =
            [timeNote, missedSleepNote, memoryNote]
              .filter(Boolean)
              .join('\n\n') || undefined;
          const mood = getCurrentMood({
            lastUserMessage: combinedText,
            silentHours: batch[0].silentHours,
          });
          const scheduleNote = isUrgent
            ? undefined
            : buildSchedulePrompt(getPartnerDayContext());

          let response = await generateReply(prompt, {
            creatorDm: true,
            memoryNote: combinedMemoryNote,
            moodNote: buildMoodPrompt(mood),
            scheduleNote,
            allowReactionOnly: false,
          });
          let parsed = parseReactionReply(response);
          if (parsed.kind === 'reaction' || !parsed.text) {
            response = await generateReply(prompt, {
              creatorDm: true,
              memoryNote: [combinedMemoryNote, TEXT_ONLY_RETRY_NOTE]
                .filter(Boolean)
                .join('\n\n'),
              moodNote: buildMoodPrompt(mood),
              scheduleNote,
              allowReactionOnly: false,
            });
            parsed = parseReactionReply(response);
          }

          if (parsed.kind === 'reaction' || !parsed.text) {
            throw new AiError('AI returned empty text reply', undefined, false);
          }

          const chunks = splitReply(parsed.text, config.ai.maxReplyChars, {
            creatorStyle: !isUrgent,
          });
          if (!chunks.length) throw new Error('Empty AI response');
          if (!isUrgent) {
            stretchCreatorBubbles(chunks);
          }

          const isCancelled = (): boolean =>
            stopped || creatorMessageVersion !== version;
          for (let index = 0; index < chunks.length; index += 1) {
            const prePauseMs = index > 0 ? getInterBubblePauseMs() : 0;
            if (!(await waitForCreatorQuietDelay(prePauseMs, version))) {
              aborted = true;
              break;
            }
            await adapter.sendTyping();
            if (
              index === 0 &&
              shouldPauseWhileTyping(chunks[index].length, isUrgent, activeChat)
            ) {
              if (adapter.sendTypingPaused) {
                await adapter.sendTypingPaused();
              }
              if (
                !(await waitForCreatorQuietDelay(getTypingStopPauseMs(), version))
              ) {
                aborted = true;
                break;
              }
              await adapter.sendTyping();
              await waitWhileTyping(
                getResumeTypingDelayMs(
                  chunks[index].length,
                  config.ai.maxReplyChars
                ),
                () => adapter.sendTyping(),
                isCancelled
              );
            } else {
              await waitWhileTyping(
                getCreatorReplyDelayMs(
                  chunks[index].length,
                  config.ai.maxReplyChars
                ),
                () => adapter.sendTyping(),
                isCancelled
              );
            }
            if (isCancelled()) {
              aborted = true;
              break;
            }
            lastSendStartedAt = Date.now();
            const sendResult = await adapter.sendText(chunks[index]);
            if (typeof sendResult === 'string' && sendResult) {
              lastSentId = sendResult;
            }
            sentChunks.push(chunks[index]);
            lastCreatorBotReplyAt = Date.now();
          }

          if (aborted && sentChunks.length === 0) {
            if (!stopped) creatorBurst.unshift(...batch);
            continue;
          }

          const storedAssistantText = sentChunks.join('\n');
          if (storedAssistantText) {
            if (usesCreatorMemory) {
              saveCreatorMemoryTurn(combinedText, storedAssistantText);
            } else {
              rememberConversationTurn(
                adapter.conversationKey,
                combinedText,
                storedAssistantText
              );
            }
            if (
              !aborted &&
              !isCancelled() &&
              lastSendStartedAt > 0 &&
              getLastCreatorMessageAt() < lastSendStartedAt
            ) {
              noteBotMessageSent(lastSentId, storedAssistantText, lastCreatorBotReplyAt);
            }
            recordAiReply();
          }
          if (aborted) continue;
          if (storedAssistantText) {
            stickerMood = mood;
          }
        } catch (error) {
          recordAiFailure();
          const safeError =
            error instanceof AiError ? error.message : 'AI request failed';
          logger.error(safeError);
          if (!stopped && adapter.isConnected?.() !== false) {
            try {
              await adapter.sendText(
                'maaf yaa, ai-nya lagi error bentar. coba chat lagi sebentar ya :<'
              );
            } catch {
              logger.error('Could not send AI failure reply');
            }
          }
        } finally {
          releaseAiRequest();
        }

        let stickerSentThisTurn = false;
        if (
          stickerMood &&
          !stopped &&
          creatorMessageVersion === version &&
          !isUrgent &&
          config.wa.stickersEnabled &&
          adapter.sendSticker &&
          adapter.isConnected?.() !== false
        ) {
          const picked = pickMoodSticker(stickerMood, {
            stickersDir: config.wa.stickersDir,
          });
          if (picked) {
            const stickerDelayOk = await waitForStickerDelay(
              getStickerDelayMs(),
              version
            );
            if (
              stickerDelayOk &&
              !stopped &&
              creatorMessageVersion === version &&
              adapter.isConnected?.() !== false
            ) {
              try {
                await adapter.sendSticker({
                  buffer: picked.buffer,
                  isAnimated: picked.isAnimated,
                });
                if (!stopped) {
                  recordStickerSent(stickerMood, picked.filePath);
                  lastCreatorBotReplyAt = Date.now();
                  stickerSentThisTurn = true;
                }
                logger.info(
                  `Sent creator sticker (${stickerMood}, ${picked.buffer.length}B)`
                );
              } catch {
                logger.error('Could not send creator DM sticker');
              }
            }
          }
        }
        if (stickerMood && !stickerSentThisTurn && !stopped) {
          noteTextReplySent();
        }
      } finally {
        if (sessionOpened) {
          adapter.onReplySent?.();
        }
      }
    }
  } finally {
    creatorFlushing = false;
    if (stopped) {
      creatorBurst = [];
      creatorScheduleReadyAt = 0;
    } else if (creatorBurst.length > 0) {
      scheduleCreatorFlush();
    } else {
      creatorScheduleReadyAt = 0;
    }
  }
}

async function deliverPendingSleepReply(
  pending: PendingSleepReply,
  isCurrent: () => boolean
): Promise<SleepDeliveryResult> {
  const adapter = activeAdapter;
  if (stopped) {
    return {
      status: 'busy',
      retryAfterMs: SLEEP_BUSY_RETRY_MS,
      remainingChunks: pending.remainingChunks,
      sentChunks: pending.sentChunks,
    };
  }
  if (!isAiConfigured()) return { status: 'retry' };
  if (!adapter || !config.creatorMemoryKey) return { status: 'busy', retryAfterMs: SLEEP_BUSY_RETRY_MS };
  if (
    pending.creatorKey &&
    pending.creatorKey !== config.creatorMemoryKey
  ) {
    logger.error('Discarded deferred sleep reply belonging to a different creator key');
    return { status: 'done' };
  }
  if (adapter.isConnected?.() === false) {
    return { status: 'busy', retryAfterMs: SLEEP_BUSY_RETRY_MS };
  }
  if (
    creatorFlushing ||
    creatorBurst.length > 0 ||
    activeRequests >= MAX_ACTIVE_REQUESTS
  ) {
    return { status: 'busy' };
  }

  const processedCount = Math.min(
    pending.texts.length,
    pending.remainingChunks && pending.remainingChunks.length > 0
      ? (pending.remainingChunksForCount ?? pending.texts.length)
      : pending.texts.length
  );
  const combinedText = pending.texts.slice(0, processedCount).join('\n').trim();
  if (!combinedText) return { status: 'done' };

  activeRequests += 1;
  let chunks: string[] = [];
  const priorSentChunks =
    pending.remainingChunks && pending.remainingChunks.length > 0
      ? [...(pending.sentChunks ?? [])]
      : [];
  const sentChunks = [...priorSentChunks];
  let lastSentId: string | undefined;
  let lastSendStartedAt = 0;
  let sentNewCount = 0;
  let markedSending = false;
  let sessionOpened = false;
  const isResumingChunks = Boolean(
    pending.remainingChunks && pending.remainingChunks.length > 0
  );

  try {
    let usesCreatorMemory = false;
    const isUrgent = isUrgentOrSeriousText(combinedText);
    if (isResumingChunks && pending.remainingChunks) {
      chunks = [...pending.remainingChunks];
      usesCreatorMemory = isCreatorMemoryEnabled();
      sleepDeliverySending = true;
      markedSending = true;
    } else {
      const built = buildCreatorPromptForReply(
        combinedText,
        adapter.conversationKey
      );
      usesCreatorMemory = built.usesCreatorMemory;
      const timeNote = buildCreatorTimeNote(pending.lastCreatorMessageAt);
      const combinedMemoryNote =
        [timeNote, MISSED_SLEEP_NOTE, built.memoryNote]
          .filter(Boolean)
          .join('\n\n') || undefined;
      const mood = getCurrentMood({
        lastUserMessage: combinedText,
        silentHours: pending.silentHours,
      });
      const scheduleNote = isUrgent
        ? undefined
        : buildSchedulePrompt(getPartnerDayContext());

      let response = await generateReply(built.prompt, {
        creatorDm: true,
        memoryNote: combinedMemoryNote,
        moodNote: buildMoodPrompt(mood),
        scheduleNote,
        allowReactionOnly: false,
      });
      if (!isCurrent() || stopped) {
        return {
          status: 'busy',
          retryAfterMs: SLEEP_BUSY_RETRY_MS,
          sentChunks: sentChunks.length > 0 ? sentChunks : undefined,
        };
      }

      let parsed = parseReactionReply(response);
      if (parsed.kind === 'reaction' || !parsed.text) {
        response = await generateReply(built.prompt, {
          creatorDm: true,
          memoryNote: [combinedMemoryNote, TEXT_ONLY_RETRY_NOTE]
            .filter(Boolean)
            .join('\n\n'),
          moodNote: buildMoodPrompt(mood),
          scheduleNote,
          allowReactionOnly: false,
        });
        if (!isCurrent() || stopped) {
          return {
            status: 'busy',
            retryAfterMs: SLEEP_BUSY_RETRY_MS,
            sentChunks: sentChunks.length > 0 ? sentChunks : undefined,
          };
        }
        parsed = parseReactionReply(response);
      }
      const text = parsed.kind === 'text' ? parsed.text : '';
      chunks = splitReply(text, config.ai.maxReplyChars, {
        creatorStyle: !isUrgent,
      });
      if (!chunks.length) {
        logger.error('Deferred sleep reply was empty');
        return { status: 'retry' };
      }
      if (!isUrgent) {
        stretchCreatorBubbles(chunks);
      }
    }

    if (!isCurrent() || stopped) {
      return {
        status: 'busy',
        retryAfterMs: SLEEP_BUSY_RETRY_MS,
        remainingChunks: chunks,
        sentChunks: sentChunks.length > 0 ? sentChunks : undefined,
      };
    }
    if (adapter.isConnected?.() === false || creatorFlushing || creatorBurst.length > 0) {
      return {
        status: 'busy',
        retryAfterMs: SLEEP_BUSY_RETRY_MS,
        remainingChunks: chunks,
        sentChunks: sentChunks.length > 0 ? sentChunks : undefined,
      };
    }

    sleepDeliverySending = true;
    markedSending = true;

    if (adapter.onBatchOpened) {
      const unreadKeys =
        !pending.messageKeysRead && priorSentChunks.length === 0
          ? (pending.messageKeys ?? [])
              .slice(0, processedCount)
              .filter((key): key is StoredMessageRef => key !== null)
          : [];
      sessionOpened = true;
      await adapter.onBatchOpened([], unreadKeys);
      if (!pending.messageKeysRead && priorSentChunks.length === 0) {
        markSleepMessageKeysRead();
      }
    }

    if (!isResumingChunks && adapter.getAfterReadPauseMs) {
      const pauseMs = adapter.getAfterReadPauseMs(isUrgent, false);
      if (pauseMs > 0) {
        await wait(pauseMs);
      }
    }

    for (let index = 0; index < chunks.length; index += 1) {
      if (!isCurrent() || stopped) {
        return {
          status: 'busy',
          retryAfterMs: SLEEP_BUSY_RETRY_MS,
          remainingChunks: chunks.slice(sentNewCount),
          sentChunks: sentChunks.length > 0 ? sentChunks : undefined,
        };
      }
      if (adapter.isConnected?.() === false) {
        return {
          status: 'busy',
          retryAfterMs: SLEEP_BUSY_RETRY_MS,
          remainingChunks: chunks.slice(sentNewCount),
          sentChunks: sentChunks.length > 0 ? sentChunks : undefined,
        };
      }
      const chunk = chunks[index];
      if (index > 0) {
        await wait(getInterBubblePauseMs());
      }
      await adapter.sendTyping();
      await waitWhileTyping(
        getCreatorReplyDelayMs(chunk.length, config.ai.maxReplyChars),
        () => adapter.sendTyping(),
        () => stopped || !isCurrent()
      );
      if (!isCurrent() || stopped) {
        return {
          status: 'busy',
          retryAfterMs: SLEEP_BUSY_RETRY_MS,
          remainingChunks: chunks.slice(sentNewCount),
          sentChunks: sentChunks.length > 0 ? sentChunks : undefined,
        };
      }
      if (adapter.isConnected?.() === false) {
        return {
          status: 'busy',
          retryAfterMs: SLEEP_BUSY_RETRY_MS,
          remainingChunks: chunks.slice(sentNewCount),
          sentChunks: sentChunks.length > 0 ? sentChunks : undefined,
        };
      }
      lastSendStartedAt = Date.now();
      const sendResult = await adapter.sendText(chunk);
      if (typeof sendResult === 'string' && sendResult) {
        lastSentId = sendResult;
      }
      sentChunks.push(chunk);
      sentNewCount += 1;
      lastCreatorBotReplyAt = Date.now();
    }

    const storedAssistantText = sentChunks.join('\n');
    if (usesCreatorMemory) {
      saveCreatorMemoryTurn(combinedText, storedAssistantText);
    } else {
      rememberConversationTurn(
        adapter.conversationKey,
        combinedText,
        storedAssistantText
      );
    }
    if (
      isCurrent() &&
      !stopped &&
      lastSendStartedAt > 0 &&
      getLastCreatorMessageAt() < lastSendStartedAt
    ) {
      noteBotMessageSent(lastSentId, storedAssistantText, lastCreatorBotReplyAt);
    }
    recordAiReply();
    return { status: 'done' };
  } catch {
    logger.error('Pending creator sleep reply delivery failed');
    const remainingChunks =
      sentChunks.length > 0 && chunks.length > 0 && sentNewCount < chunks.length
        ? chunks.slice(sentNewCount)
        : undefined;
    if (adapter.isConnected?.() === false) {
      return {
        status: 'busy',
        retryAfterMs: SLEEP_BUSY_RETRY_MS,
        remainingChunks,
        sentChunks: sentChunks.length > 0 ? sentChunks : undefined,
      };
    }
    return {
      status: 'retry',
      remainingChunks,
      sentChunks: sentChunks.length > 0 ? sentChunks : undefined,
    };
  } finally {
    if (sessionOpened) {
      adapter.onReplySent?.();
    }
    if (markedSending) sleepDeliverySending = false;
    releaseAiRequest();
  }
}

/** Registers the adapter and resumes any deferred sleep replies (idempotent on reconnect). */
export function initCreatorSleepDelivery<TMessageRef>(
  adapter: CreatorDmAdapter<TMessageRef>
): void {
  registerCreatorDmAdapter(adapter);
  startPendingSleepReplies((pending, isCurrent) =>
    deliverPendingSleepReply(pending, isCurrent)
  );
}
