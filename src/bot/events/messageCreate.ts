import {
  ChannelType,
  type Client,
  type Message,
  type MessageCreateOptions,
  type Message as DiscordMessage,
  type TextBasedChannel,
  type Typing,
} from 'discord.js';
import { config } from '../../config.js';
import {
  getConversationHistory,
  rememberConversationTurn,
} from '../../ai/memory.js';
import {
  buildCreatorMemoryPrompt,
  buildCreatorTimeNote,
  isCreatorMemoryEnabled,
  isCreatorUser,
  saveCreatorMemoryTurn,
} from '../../ai/creatorChat.js';
import { buildMoodPrompt, getCurrentMood, type MoodId } from '../../ai/mood.js';
import {
  buildSchedulePrompt,
  getPartnerDayContext,
  getScheduleDelayMs,
  getSleepDeferAt,
  isUrgentOrSeriousText,
  shouldIgnoreWhileSleeping,
} from '../../ai/schedule.js';
import {
  consumePendingSleepReply,
  enqueuePendingSleepReply,
  hasPartialSleepReply,
  hasPendingSleepReply,
  startPendingSleepReplies,
  type PendingSleepReply,
  type SleepDeliveryResult,
} from '../../ai/sleepQueue.js';
import {
  getCreatorSilentHours,
  getLastCreatorMessageAt,
  isGoodnightText,
  noteCreatorMessage,
} from '../../creatorCheckins.js';
import {
  AiError,
  generateReply,
  isAiConfigured,
  type ChatMessage,
} from '../../ai/provider.js';
import {
  ALLOWED_REACTION_EMOJIS,
  getCreatorDmTypingDelayMs,
  getCreatorReplyDelayMs,
  getInterBubblePauseMs,
  getReactionDelayMs,
  getReplyDelayMs,
  getResumeTypingDelayMs,
  getTypingStopPauseMs,
  parseReactionReply,
  shouldPauseWhileTyping,
  splitReply,
  stretchEndingLetter,
  stretchInlineShortWords,
  stripReactionTags,
  wait,
  waitWhileTyping,
} from '../../ai/response.js';
import { recordAiFailure, recordAiReply } from '../../stats.js';
import { logger } from '../../utils/logger.js';

const USER_MINUTE_LIMIT = 3;
const MAX_ACTIVE_REQUESTS = 2;
const REQUEST_LIMIT_MS = 60_000;
const CREATOR_DM_QUIET_MS = 5_000;
const CREATOR_DM_TYPING_HOLD_MS = 10_000;
const ACTIVE_CHAT_WINDOW_MS = 5 * 60_000;
const RECENT_REPLY_CLOSING_WINDOW_MS = 10 * 60_000;
const TEXT_ONLY_RETRY_NOTE =
  'Balas dengan teks biasa saja kali ini. JANGAN gunakan tag [REACT:...], [reacted:...], atau emoji reaksi tunggal.';
const cooldowns = new Map<string, number>();
const recentRequests = new Map<string, number[]>();
let activeRequests = 0;

const MISSED_SLEEP_NOTE =
  'Catatan: semalam/tadi kamu sempat ketiduran jadi chat creator baru kebaca dan kebalas sekarang. Selipin permintaan maaf kecil yang manis kalau pas.';

interface QueuedCreatorMessage {
  message: Message;
  text: string;
  botId: string;
  silentHours: number;
  lastCreatorMessageAt: number;
  missedWhileSleeping?: boolean;
}

let creatorBurst: QueuedCreatorMessage[] = [];
let creatorFlushTimer: ReturnType<typeof setTimeout> | null = null;
let creatorFlushing = false;
let creatorLastMessageAt = 0;
let creatorLastTypingAt = 0;
let creatorScheduleReadyAt = 0;
let creatorMessageVersion = 0;
let lastCreatorBotReplyAt = 0;
let sleepDeliverySending = false;

const QUESTION_PATTERN =
  /\?|\b(?:apa|apakah|kenapa|knp|mengapa|gimana|gmn|bagaimana|kapan|siapa|dimana|di\s+mana|kemana|ke\s+mana|berapa|yang\s+mana|yg\s+mana|what|why|how|when|who|where|which)\b/i;
const ASSISTANT_IMPLICIT_QUESTION_PATTERN =
  /\b(?:udah|sudah)\b.*\b(?:belom|belum)\b|\b(?:belom|belum|gak|ga|nggak|engga|enggak|kan|[a-z]+kah)(?:\s+(?:nih|ya+|sih|deh|dong|tuh|kamu|bae+|beb+|sayang+))?[^\p{L}\p{N}]*$/iu;

function getLastAssistantMessage(messages: ChatMessage[]): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === 'assistant') {
      return messages[index].content;
    }
  }
  return null;
}

const CLOSING_ACK_TOKEN =
  '(?:ok+e*y*a*|okay+|okaey+|okie+|sip+|siap+|iya+|ya+p?|yup+|yep+|yes+|yoi+|ho+h+|he+h+|makasih+|makasi+|thanks+|thank\\s+you+|thx|tengkyu|noted|baik(?:lah)?|ya\\s*udah|udah)';
const CLOSING_FILLER_TOKEN =
  '(?:deh|ya+|nih|kok|dong|banget|bae+|beb+|sayang+|sya+|sha+|masha|saa+)';
const CLOSING_ACK_PATTERN = new RegExp(
  `^${CLOSING_ACK_TOKEN}(?:\\s+${CLOSING_ACK_TOKEN})*(?:\\s+${CLOSING_FILLER_TOKEN})*$`,
  'i'
);
const CLOSING_LOVE_PATTERN =
  /^(?:(?:ok+e*y*a*|okay+|iya+|ya+|gn|good\s*night|nighty\s*night|sweet\s+dreams)(?:\s+(?:bae+|beb+|sayang+|sya+|sha+|masha|saa+))?[,\s]+)?(?:i\s+)?(?:love\s+(?:you|u)|luv\s+u)(?:\s+(?:too|more|so\s+much))?(?:\s+(?:bae+|beb+|sayang+|sya+|sha+|masha|saa+))*$/i;
const CLOSING_GOODNIGHT_PATTERN =
  /^(?:(?:ok+e*y*a*|okay+|iya+|ya+|ya\s*udah)(?:\s+(?:bae+|beb+|sayang+|sya+|sha+|masha|saa+))?[,\s]+)?(?:good\s*night|nighty\s*night|sweet\s+dreams|gn|selamat\s+tidur|met\s+tidur|(?:aku\s+)?(?:mau|pengen|otw)\s+(?:tidur|bobo)(?:\s+dulu)?|(?:tidur|bobo)\s+dulu)(?:\s+(?:ya+|deh|bae+|beb+|sayang+|sya+|sha+|masha|saa+))*(?:[,\s]+(?:i\s+)?(?:love\s+(?:you|u)|luv\s+u)(?:\s+(?:too|more|so\s+much))?)?(?:\s+(?:bae+|beb+|sayang+|sya+|sha+|masha|saa+))*$/i;
const ASSISTANT_LOVE_PATTERN = /\b(?:love\s+(?:you|u)|luv\s+u)\b/i;

function stripTrailingDecoration(text: string): string {
  return text
    .trim()
    .replace(
      /(?:\s*(?:[:;][)(pPdDoO3><|/\\]+|[>^<;=][wWoO_.-][><;=^]|[:;=]-?[)(pPdDoO]+|[^\p{L}\p{N}\s]+))+$/gu,
      ''
    )
    .trim();
}

function isClosingPatternMatch(text: string): boolean {
  const cleaned = stripTrailingDecoration(text);
  if (!cleaned || cleaned.length > 60) {
    return false;
  }
  return (
    CLOSING_GOODNIGHT_PATTERN.test(cleaned) ||
    CLOSING_LOVE_PATTERN.test(cleaned) ||
    CLOSING_ACK_PATTERN.test(cleaned)
  );
}

function isClosingLastChat(text: string, messages: ChatMessage[]): boolean {
  const cleaned = stripTrailingDecoration(text);
  if (!cleaned || cleaned.length > 60) {
    return false;
  }

  const lastAssistant = getLastAssistantMessage(messages);
  if (
    lastAssistant &&
    isGoodnightText(lastAssistant) &&
    CLOSING_GOODNIGHT_PATTERN.test(cleaned)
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
  // Don't treat "iya"/"udah"/"ok" as a closing last-chat when answering a question.
  if (
    lastAssistant &&
    (QUESTION_PATTERN.test(lastAssistant) ||
      ASSISTANT_IMPLICIT_QUESTION_PATTERN.test(lastAssistant.trim()))
  ) {
    return false;
  }
  return CLOSING_ACK_PATTERN.test(cleaned);
}

function stretchCreatorBubbles(chunks: string[]): void {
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
  silentHours: number,
  mood: MoodId
): boolean {
  if (mood === 'ngambek_tipis') return false;
  if (silentHours >= 2) return false;
  if (isUrgentOrSeriousText(text)) return false;
  if (QUESTION_PATTERN.test(text)) return false;

  const lastAssistant = getLastAssistantMessage(messages);
  if (/^\[react(?:ed)?:/i.test(lastAssistant?.trim() ?? '')) {
    return false;
  }

  // Only allow reaction-only on good night if Masha already replied good night.
  if (isGoodnightText(text) && !(lastAssistant && isGoodnightText(lastAssistant))) {
    return false;
  }

  return true;
}

interface SendableChannel {
  sendTyping(): Promise<void>;
  send(options: MessageCreateOptions): Promise<DiscordMessage>;
  messages: { fetch(id: string): Promise<DiscordMessage> };
}

/** Removes message links, mentions, and channel markup before sending text to a provider. */
function safePromptText(value: string, botId: string): string {
  return value
    .replace(new RegExp(`<@!?${botId}>`, 'g'), '')
    .replace(/https?:\/\/\S+/gi, '[link removed]')
    .replace(/<@!?\d+>|<@&\d+>|<#\d+>/g, '[mention removed]')
    .replace(/@everyone|@here/gi, '[mention removed]')
    .trim();
}

function canSend(channel: TextBasedChannel): boolean {
  if (!('send' in channel) || typeof channel.send !== 'function') return false;
  if (!('permissionsFor' in channel) || typeof channel.permissionsFor !== 'function') return true;
  const permissions = channel.permissionsFor(channel.client.user);
  return Boolean(permissions?.has('SendMessages'));
}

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

function getRetryWaitMs(userId: string, conversationKey: string): number {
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

function reserveRequest(userId: string, conversationKey: string): boolean {
  const now = Date.now();
  const cooldownMs = config.ai.cooldownSeconds * 1000;
  pruneRateLimitMaps(now, cooldownMs);

  const previous = cooldowns.get(conversationKey) ?? 0;
  if (now - previous < cooldownMs || activeRequests >= MAX_ACTIVE_REQUESTS) return false;

  const requests = (recentRequests.get(userId) ?? []).filter((time) => now - time < REQUEST_LIMIT_MS);
  if (requests.length >= USER_MINUTE_LIMIT) return false;

  requests.push(now);
  recentRequests.set(userId, requests);
  cooldowns.set(conversationKey, now);
  activeRequests += 1;
  return true;
}

async function fetchReplyContext(
  message: Message,
  channel: SendableChannel,
  botId: string
): Promise<string | undefined> {
  if (!message.reference?.messageId) return undefined;
  try {
    const referenced = await channel.messages.fetch(message.reference.messageId);
    const referencedText = safePromptText(referenced.content, botId);
    return referencedText || undefined;
  } catch {
    // A missing referenced message does not prevent an answer.
    return undefined;
  }
}

function buildPromptForReply(
  currentText: string,
  conversationKey: string,
  isCreatorDm: boolean,
  replyContext?: string
): {
  prompt: ChatMessage[];
  memoryNote?: string;
  usesCreatorMemory: boolean;
} {
  const creatorPrompt =
    isCreatorDm && isCreatorMemoryEnabled()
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
  while (creatorQuietRemainingMs() > 0) {
    await wait(Math.min(creatorQuietRemainingMs() + 25, 250));
  }
}

async function waitForCreatorQuietDelay(
  delayMs: number,
  version: number
): Promise<boolean> {
  const deadline = Date.now() + delayMs;
  while (true) {
    if (creatorMessageVersion !== version) return false;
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
  if (creatorBurst.length === 0 || creatorFlushing) return;

  const delay =
    Math.max(creatorQuietRemainingMs(), creatorScheduleRemainingMs(), 0) + 25;
  creatorFlushTimer = setTimeout(() => {
    creatorFlushTimer = null;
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

function queueCreatorDmMessage(
  message: Message,
  text: string,
  botId: string,
  silentHours: number,
  lastCreatorMessageAt: number
): void {
  const now = Date.now();
  const isFirstInQueue = creatorBurst.length === 0 && creatorScheduleReadyAt === 0;
  const urgent = isUrgentOrSeriousText(text);
  const activeChat = isActiveCreatorChat(now);
  const dayContext = getPartnerDayContext(now);

  // Urgent DMs pull forward any messages deferred while sleeping (unless sending already started).
  if (
    urgent &&
    hasPendingSleepReply() &&
    !sleepDeliverySending &&
    !hasPartialSleepReply()
  ) {
    const deferred = consumePendingSleepReply();
    if (deferred) {
      creatorBurst.push({
        message,
        text: `${deferred.texts.join('\n')}\n${text}`,
        botId,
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

  // Non-urgent DMs during sleep: allow closing last-chat reactions right after a recent reply.
  if (!urgent && dayContext.schedule === 'sleep') {
    const recentReply =
      lastCreatorBotReplyAt > 0 &&
      now - lastCreatorBotReplyAt <= RECENT_REPLY_CLOSING_WINDOW_MS;
    if (recentReply && !hasPendingSleepReply() && isClosingPatternMatch(text)) {
      const conversationKey = `dm:${config.creatorUserId}`;
      const { prompt } = buildPromptForReply(text, conversationKey, true);
      if (isClosingLastChat(text, prompt)) {
        const mood = getCurrentMood({ lastUserMessage: text, silentHours });
        if (canAllowReactionOnly(text, prompt, silentHours, mood)) {
          creatorBurst.push({ message, text, botId, silentHours, lastCreatorMessageAt });
          creatorLastMessageAt = now;
          creatorLastTypingAt = 0;
          creatorMessageVersion += 1;
          creatorScheduleReadyAt = now;
          if (!creatorFlushing) scheduleCreatorFlush();
          return;
        }
      }
    }

    if (hasPendingSleepReply()) {
      enqueuePendingSleepReply(text, {
        deliverAt: getSleepDeferAt(now),
        lastCreatorMessageAt,
        silentHours,
        now,
      });
      return;
    }
    if (isFirstInQueue && !activeChat && shouldIgnoreWhileSleeping()) {
      enqueuePendingSleepReply(text, {
        deliverAt: getSleepDeferAt(now),
        lastCreatorMessageAt,
        silentHours,
        now,
      });
      return;
    }
  }

  creatorBurst.push({ message, text, botId, silentHours, lastCreatorMessageAt });
  creatorLastMessageAt = now;
  // Sending a message ends the current typing session.
  creatorLastTypingAt = 0;
  creatorMessageVersion += 1;

  if (urgent) {
    // Urgent/serious/technical messages bypass busy and sleep delays right away.
    creatorScheduleReadyAt = now;
  } else if (isFirstInQueue) {
    creatorScheduleReadyAt = now + getScheduleDelayMs(dayContext.schedule, activeChat);
  }

  if (!creatorFlushing) scheduleCreatorFlush();
}

async function deliverPendingSleepReply(
  client: Client,
  pending: PendingSleepReply,
  isCurrent: () => boolean
): Promise<SleepDeliveryResult> {
  if (!isAiConfigured()) {
    return { status: 'retry' };
  }
  if (!config.creatorUserId) return { status: 'done' };
  if (
    creatorFlushing ||
    creatorBurst.length > 0 ||
    activeRequests >= MAX_ACTIVE_REQUESTS
  ) {
    return { status: 'busy' };
  }

  const conversationKey = `dm:${config.creatorUserId}`;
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
  let sentNewCount = 0;
  let markedSending = false;
  try {
    let usesCreatorMemory = false;
    if (pending.remainingChunks && pending.remainingChunks.length > 0) {
      chunks = [...pending.remainingChunks];
      usesCreatorMemory = isCreatorMemoryEnabled();
      sleepDeliverySending = true;
      markedSending = true;
    } else {
      const built = buildPromptForReply(combinedText, conversationKey, true);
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
      const scheduleNote = isUrgentOrSeriousText(combinedText)
        ? undefined
        : buildSchedulePrompt(getPartnerDayContext());

      let response = await generateReply(built.prompt, {
        creatorDm: true,
        memoryNote: combinedMemoryNote,
        moodNote: buildMoodPrompt(mood),
        scheduleNote,
        allowReactionOnly: false,
      });
      if (!isCurrent()) return { status: 'done' };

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
        if (!isCurrent()) return { status: 'done' };
        parsed = parseReactionReply(response);
      }
      const text = parsed.kind === 'text' ? parsed.text : '';
      chunks = splitReply(text, config.ai.maxReplyChars);
      if (!chunks.length) {
        logger.error('Deferred sleep reply was empty');
        return { status: 'retry' };
      }
      if (!isUrgentOrSeriousText(combinedText)) {
        stretchCreatorBubbles(chunks);
      }
    }

    if (!isCurrent()) return { status: 'done' };
    sleepDeliverySending = true;
    markedSending = true;

    const creator = await client.users.fetch(config.creatorUserId);
    const channel = await creator.createDM();
    for (let index = 0; index < chunks.length; index += 1) {
      const chunk = chunks[index];
      if (index > 0) {
        await wait(getInterBubblePauseMs());
      }
      await channel.sendTyping();
      await waitWhileTyping(
        getCreatorReplyDelayMs(chunk.length, config.ai.maxReplyChars),
        () => channel.sendTyping()
      );
      await channel.send({
        content: chunk,
        allowedMentions: { parse: [], repliedUser: false },
      });
      sentChunks.push(chunk);
      sentNewCount += 1;
      lastCreatorBotReplyAt = Date.now();
    }

    const storedAssistantText = sentChunks.join('\n');
    if (usesCreatorMemory) {
      saveCreatorMemoryTurn(combinedText, storedAssistantText);
    } else {
      rememberConversationTurn(conversationKey, combinedText, storedAssistantText);
    }
    recordAiReply();
    return { status: 'done' };
  } catch {
    logger.error('Pending creator sleep reply delivery failed');
    const remainingChunks =
      sentChunks.length > 0 && chunks.length > 0 && sentNewCount < chunks.length
        ? chunks.slice(sentNewCount)
        : undefined;
    return {
      status: 'retry',
      remainingChunks,
      sentChunks: sentChunks.length > 0 ? sentChunks : undefined,
    };
  } finally {
    if (markedSending) sleepDeliverySending = false;
    activeRequests -= 1;
  }
}

/** Resumes any creator DMs deferred during sleep hours after startup. */
export function initCreatorSleepDelivery(client: Client): void {
  startPendingSleepReplies((pending, isCurrent) =>
    deliverPendingSleepReply(client, pending, isCurrent)
  );
}

/** Extends the quiet window while the creator is still typing in their DM. */
export function handleCreatorDmTyping(typing: Typing): void {
  if (!isAiConfigured()) return;
  if (typing.user.bot || typing.user.id !== config.creatorUserId) return;
  if (typing.channel.type !== ChannelType.DM) return;

  creatorLastTypingAt = Date.now();
  if (!creatorFlushing && creatorBurst.length > 0) {
    scheduleCreatorFlush();
  }
}

async function flushCreatorBurst(): Promise<void> {
  if (creatorFlushing || creatorBurst.length === 0) return;
  creatorFlushing = true;

  try {
    while (creatorBurst.length > 0) {
      await waitUntilCreatorQuiet();
      if (creatorBurst.length === 0) break;

      const conversationKey = `dm:${config.creatorUserId}`;
      const batch = creatorBurst.splice(0);
      const version = creatorMessageVersion;
      const combinedText = batch.map((item) => item.text).join('\n');
      const lastItem = batch[batch.length - 1];
      const lastMessage = lastItem.message;
      const channel = lastMessage.channel as unknown as SendableChannel;

      const contexts: string[] = [];
      for (const item of batch) {
        const context = await fetchReplyContext(
          item.message,
          channel,
          item.botId
        );
        if (context && !contexts.includes(context)) {
          contexts.push(context);
        }
      }
      const replyContext = contexts.length > 0 ? contexts.join('\n') : undefined;
      const { prompt, memoryNote, usesCreatorMemory } = buildPromptForReply(
        combinedText,
        conversationKey,
        true,
        replyContext
      );

      if (creatorMessageVersion !== version) {
        creatorBurst.unshift(...batch);
        continue;
      }

      if (isClosingLastChat(combinedText, prompt)) {
        const moodForReaction = getCurrentMood({
          lastUserMessage: combinedText,
          silentHours: batch[0].silentHours,
        });
        if (
          canAllowReactionOnly(
            combinedText,
            prompt,
            batch[0].silentHours,
            moodForReaction
          )
        ) {
          const reactOnlyEmoji = pickReactionEmoji();
          if (reactOnlyEmoji) {
            if (!(await waitForCreatorQuietDelay(getReactionDelayMs(), version))) {
              creatorBurst.unshift(...batch);
              continue;
            }
            try {
              await lastMessage.react(reactOnlyEmoji);
              const storedReaction = `[reacted: ${reactOnlyEmoji}]`;
              if (usesCreatorMemory) {
                saveCreatorMemoryTurn(combinedText, storedReaction);
              } else {
                rememberConversationTurn(
                  conversationKey,
                  combinedText,
                  storedReaction
                );
              }
              recordAiReply();
            } catch {
              logger.error('Could not add Discord reaction');
            }
            continue;
          }
        }
      }

      const isUrgent = isUrgentOrSeriousText(combinedText);
      const activeChat = isActiveCreatorChat();
      const ready = await waitForCreatorQuietDelay(
        getCreatorDmTypingDelayMs(isUrgent, activeChat),
        version
      );
      if (!ready) {
        creatorBurst.unshift(...batch);
        continue;
      }

      if (!reserveRequest(config.creatorUserId, conversationKey)) {
        creatorBurst.unshift(...batch);
        creatorScheduleReadyAt = Math.max(
          creatorScheduleReadyAt,
          Date.now() + getRetryWaitMs(config.creatorUserId, conversationKey)
        );
        break;
      }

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

        const chunks = splitReply(parsed.text, config.ai.maxReplyChars);
        if (!chunks.length) throw new Error('Empty AI response');
        if (!isUrgent) {
          stretchCreatorBubbles(chunks);
        }

        const sentChunks: string[] = [];
        let aborted = false;
        const isCancelled = (): boolean => creatorMessageVersion !== version;
        for (let index = 0; index < chunks.length; index += 1) {
          const prePauseMs = index > 0 ? getInterBubblePauseMs() : 0;
          if (!(await waitForCreatorQuietDelay(prePauseMs, version))) {
            aborted = true;
            break;
          }
          await channel.sendTyping();
          if (
            index === 0 &&
            shouldPauseWhileTyping(chunks[index].length, isUrgent, activeChat)
          ) {
            // Stop refreshing typing long enough (~11.5–14s) for Discord's ~10s indicator to fade out.
            if (!(await waitForCreatorQuietDelay(getTypingStopPauseMs(), version))) {
              aborted = true;
              break;
            }
            await channel.sendTyping();
            await waitWhileTyping(
              getResumeTypingDelayMs(chunks[index].length, config.ai.maxReplyChars),
              () => channel.sendTyping(),
              isCancelled
            );
          } else {
            await waitWhileTyping(
              getCreatorReplyDelayMs(chunks[index].length, config.ai.maxReplyChars),
              () => channel.sendTyping(),
              isCancelled
            );
          }
          if (isCancelled()) {
            aborted = true;
            break;
          }
          const options = {
            content: chunks[index],
            allowedMentions: { parse: [] as never[], repliedUser: false },
          };
          // Creator DMs read more naturally without a reply-quote line.
          await channel.send(options);
          sentChunks.push(chunks[index]);
          lastCreatorBotReplyAt = Date.now();
        }

        if (aborted && sentChunks.length === 0) {
          creatorBurst.unshift(...batch);
          continue;
        }

        const storedAssistantText = sentChunks.join('\n');
        if (storedAssistantText) {
          if (usesCreatorMemory) {
            saveCreatorMemoryTurn(combinedText, storedAssistantText);
          } else {
            rememberConversationTurn(
              conversationKey,
              combinedText,
              storedAssistantText
            );
          }
          recordAiReply();
        }
        if (aborted) continue;
      } catch (error) {
        recordAiFailure();
        const safeError = error instanceof AiError ? error.message : 'AI request failed';
        logger.error(safeError);
        try {
          await channel.send({
            content: 'maaf yaa, ai-nya lagi error bentar. coba chat lagi sebentar ya :<',
            allowedMentions: { parse: [], repliedUser: false },
          });
        } catch {
          logger.error('Could not send AI failure reply');
        }
      } finally {
        activeRequests -= 1;
      }
    }
  } finally {
    creatorFlushing = false;
    if (creatorBurst.length > 0) {
      scheduleCreatorFlush();
    } else {
      creatorScheduleReadyAt = 0;
    }
  }
}

/** Handles only the message triggers listed in the AI chat plan. */
export async function handleMessageCreate(message: Message, client: Client): Promise<void> {
  if (!isAiConfigured()) return;
  if (message.author.bot || message.webhookId || message.system || message.author.id === client.user?.id) return;
  if (!client.user || !message.content.trim()) return;
  if (message.inGuild() && message.channel.isTextBased() && 'nsfw' in message.channel && message.channel.nsfw) return;

  const isGroupDm = message.channel.type === ChannelType.GroupDM;
  const isOneToOneDm = message.channel.type === ChannelType.DM;
  const mentioned = message.mentions.users.has(client.user.id);
  if (message.inGuild() && !mentioned) return;
  if (isGroupDm && !mentioned) return;
  if (!message.inGuild() && !isGroupDm && !isOneToOneDm) return;
  if (!message.channel.isTextBased() || !canSend(message.channel)) return;
  const channel = message.channel as unknown as SendableChannel;

  const currentText = safePromptText(message.content, client.user.id);
  if (!currentText) return;

  const conversationKey = message.inGuild()
    ? `${message.guildId}:${message.channelId}:${message.author.id}`
    : isGroupDm
      ? `group-dm:${message.channelId}:${message.author.id}`
      : `dm:${message.author.id}`;
  const isCreatorDm = isOneToOneDm && isCreatorUser(message.author.id);
  if (isCreatorDm) {
    const lastCreatorMessageAt = getLastCreatorMessageAt();
    const silentHours = getCreatorSilentHours();
    noteCreatorMessage(currentText);
    queueCreatorDmMessage(
      message,
      currentText,
      client.user.id,
      silentHours,
      lastCreatorMessageAt
    );
    return;
  }
  if (!reserveRequest(message.author.id, conversationKey)) return;

  try {
    const replyContext = await fetchReplyContext(message, channel, client.user.id);
    const { prompt, memoryNote } = buildPromptForReply(
      currentText,
      conversationKey,
      false,
      replyContext
    );

    await channel.sendTyping();
    const response = await generateReply(prompt, {
      creatorDm: false,
      memoryNote,
    });
    const cleanText = stripReactionTags(response);
    const chunks = splitReply(cleanText, config.ai.maxReplyChars);
    if (!chunks.length) throw new Error('Empty AI response');

    for (let index = 0; index < chunks.length; index += 1) {
      await channel.sendTyping();
      await waitWhileTyping(
        getReplyDelayMs(chunks[index].length, config.ai.maxReplyChars),
        () => channel.sendTyping()
      );
      const options = {
        content: chunks[index],
        allowedMentions: { parse: [] as never[], repliedUser: false },
      };
      if (index === 0) await message.reply(options);
      else await channel.send(options);
    }

    const storedAssistantText = chunks.join('\n');
    rememberConversationTurn(conversationKey, currentText, storedAssistantText);
    recordAiReply();
  } catch (error) {
    recordAiFailure();
    const safeError = error instanceof AiError ? error.message : 'AI request failed';
    logger.error(safeError);
    try {
      await message.reply({
        content: 'My AI service is having trouble right now. Please try again in a little bit.',
        allowedMentions: { parse: [], repliedUser: false },
      });
    } catch {
      logger.error('Could not send AI failure reply');
    }
  } finally {
    activeRequests -= 1;
  }
}
