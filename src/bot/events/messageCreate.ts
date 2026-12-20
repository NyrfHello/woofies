import {
  ChannelType,
  type Client,
  type Message,
  type MessageCreateOptions,
  type Message as DiscordMessage,
  type TextBasedChannel,
} from 'discord.js';
import { config } from '../../config.js';
import {
  getConversationHistory,
  rememberConversationTurn,
} from '../../ai/memory.js';
import { AiError, generateReply, type ChatMessage } from '../../ai/provider.js';
import { recordAiFailure, recordAiReply } from '../../stats.js';
import { logger } from '../../utils/logger.js';

const USER_MINUTE_LIMIT = 3;
const MAX_ACTIVE_REQUESTS = 2;
const REQUEST_LIMIT_MS = 60_000;
const cooldowns = new Map<string, number>();
const recentRequests = new Map<string, number[]>();
let activeRequests = 0;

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

/** Splits text at a word boundary and keeps at most two Discord messages. */
function splitReply(value: string): string[] {
  const text = value
    .replace(/@everyone|@here/gi, '@\u200beveryone')
    .replace(/<@!?\d+>|<@&\d+>/g, '[mention removed]')
    .trim()
    .slice(0, config.ai.maxReplyChars);
  if (!text) return [];
  if (text.length <= 2000) return [text];

  const firstSpace = text.lastIndexOf(' ', 2000);
  const splitAt = firstSpace > 1000 ? firstSpace : 2000;
  return [text.slice(0, splitAt).trim(), text.slice(splitAt).trim()].filter(Boolean);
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
    : `dm:${message.author.id}`;
  if (!reserveRequest(message.author.id, conversationKey)) return;

  try {
    const history = getConversationHistory(conversationKey);
    const prompt: ChatMessage[] = [...history];

    if (message.reference?.messageId) {
      try {
        const referenced = await channel.messages.fetch(message.reference.messageId);
        const replyContext = safePromptText(referenced.content, client.user.id);
        if (replyContext) prompt.push({ role: 'user', content: `Replied-to message: ${replyContext}` });
      } catch {
        // A missing referenced message does not prevent an answer.
      }
    }

    prompt.push({ role: 'user', content: currentText });
    await channel.sendTyping();
    const response = await generateReply(prompt);
    const chunks = splitReply(response);
    if (!chunks.length) throw new Error('Empty AI response');

    for (let index = 0; index < chunks.length; index += 1) {
      const options = {
        content: chunks[index],
        allowedMentions: { parse: [] as never[], repliedUser: false },
      };
      if (index === 0) await message.reply(options);
      else await channel.send(options);
    }
    rememberConversationTurn(conversationKey, currentText, chunks.join('\n'));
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
