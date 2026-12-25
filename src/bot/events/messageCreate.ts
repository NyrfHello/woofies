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
import { buildMoodPrompt, getCurrentMood } from '../../ai/mood.js';
import {
  buildSchedulePrompt,
  getCurrentSchedule,
  getScheduleDelayMs,
  isUrgentOrSeriousText,
} from '../../ai/schedule.js';
import {
  getCreatorSilentHours,
  getLastCreatorMessageAt,
  noteCreatorMessage,
} from '../../creatorCheckins.js';
import { AiError, generateReply, type ChatMessage } from '../../ai/provider.js';
import {
  getCreatorDmTypingDelayMs,
  getReplyDelayMs,
  splitReply,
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
const cooldowns = new Map<string, number>();
const recentRequests = new Map<string, number[]>();
let activeRequests = 0;

interface QueuedCreatorMessage {
  message: Message;
  text: string;
  botId: string;
  silentHours: number;
  lastCreatorMessageAt: number;
}

let creatorBurst: QueuedCreatorMessage[] = [];
let creatorFlushTimer: ReturnType<typeof setTimeout> | null = null;
let creatorFlushing = false;
let creatorLastMessageAt = 0;
let creatorLastTypingAt = 0;
let creatorScheduleReadyAt = 0;
let creatorMessageVersion = 0;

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

function reserveRequest(userId: string, conversationKey: string): boolean {
  const now = Date.now();
  const cooldownMs = config.ai.cooldownSeconds * 1000;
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
  if (replyContext) {
    prompt.push({ role: 'user', content: `Replied-to message: ${replyContext}` });
  }
  prompt.push({ role: 'user', content: currentText });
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

function queueCreatorDmMessage(
  message: Message,
  text: string,
  botId: string,
  silentHours: number,
  lastCreatorMessageAt: number
): void {
  const now = Date.now();
  const isFirstInQueue = creatorBurst.length === 0 && creatorScheduleReadyAt === 0;
  creatorBurst.push({ message, text, botId, silentHours, lastCreatorMessageAt });
  creatorLastMessageAt = now;
  // Sending a message ends the current typing session.
  creatorLastTypingAt = 0;
  creatorMessageVersion += 1;

  if (isUrgentOrSeriousText(text)) {
    // Urgent/serious/technical messages bypass busy and sleep delays right away.
    creatorScheduleReadyAt = now;
  } else if (isFirstInQueue) {
    creatorScheduleReadyAt = now + getScheduleDelayMs(getCurrentSchedule(now));
  }

  if (!creatorFlushing) scheduleCreatorFlush();
}

/** Extends the quiet window while the creator is still typing in their DM. */
export function handleCreatorDmTyping(typing: Typing): void {
  if (!config.ai.enabled || !config.ai.apiKey || !config.ai.model) return;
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
  let reserved = false;

  try {
    while (creatorBurst.length > 0) {
      await waitUntilCreatorQuiet();
      if (creatorBurst.length === 0) break;

      const conversationKey = `dm:${config.creatorUserId}`;
      if (!reserved) {
        if (!reserveRequest(config.creatorUserId, conversationKey)) {
          creatorBurst = [];
          break;
        }
        reserved = true;
      }

      const batch = creatorBurst.splice(0);
      const version = creatorMessageVersion;
      const combinedText = batch.map((item) => item.text).join('\n');
      const lastItem = batch[batch.length - 1];
      const lastMessage = lastItem.message;
      const channel = lastMessage.channel as unknown as SendableChannel;

      const ready = await waitForCreatorQuietDelay(
        getCreatorDmTypingDelayMs(),
        version
      );
      if (!ready) {
        creatorBurst.unshift(...batch);
        continue;
      }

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

      try {
        await channel.sendTyping();
        const timeNote = buildCreatorTimeNote(batch[0].lastCreatorMessageAt);
        const combinedMemoryNote =
          [timeNote, memoryNote].filter(Boolean).join('\n\n') || undefined;
        const mood = getCurrentMood({
          lastUserMessage: combinedText,
          silentHours: batch[0].silentHours,
        });
        const scheduleNote = isUrgentOrSeriousText(combinedText)
          ? undefined
          : buildSchedulePrompt(getCurrentSchedule());
        const response = await generateReply(prompt, {
          creatorDm: true,
          memoryNote: combinedMemoryNote,
          moodNote: buildMoodPrompt(mood),
          scheduleNote,
        });
        const chunks = splitReply(response, config.ai.maxReplyChars);
        if (!chunks.length) throw new Error('Empty AI response');

        const sentChunks: string[] = [];
        let aborted = false;
        for (let index = 0; index < chunks.length; index += 1) {
          if (!(await waitForCreatorQuietDelay(0, version))) {
            aborted = true;
            break;
          }
          await channel.sendTyping();
          await waitWhileTyping(
            getReplyDelayMs(chunks[index].length, config.ai.maxReplyChars),
            () => channel.sendTyping()
          );
          if (creatorMessageVersion !== version) {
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
            content: 'My AI service is having trouble right now. Please try again in a little bit.',
            allowedMentions: { parse: [], repliedUser: false },
          });
        } catch {
          logger.error('Could not send AI failure reply');
        }
      }
    }
  } finally {
    if (reserved) activeRequests -= 1;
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
  if (!config.ai.enabled || !config.ai.apiKey || !config.ai.model) return;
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
    const chunks = splitReply(response, config.ai.maxReplyChars);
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
