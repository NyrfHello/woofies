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
import type { CreatorDmAdapter } from '../../creator/types.js';
import {
  handleCreatorInbound,
  handleCreatorTypingStarted,
  initCreatorSleepDelivery as initSharedSleepDelivery,
  registerCreatorDmAdapter,
  releaseAiRequest,
  reserveAiRequest,
} from '../../creator/dmEngine.js';
import {
  getConversationHistory,
  rememberConversationTurn,
} from '../../ai/memory.js';
import { isCreatorUser } from '../../ai/creatorChat.js';
import {
  AiError,
  generateReply,
  isAiConfigured,
  type ChatMessage,
} from '../../ai/provider.js';
import {
  getReplyDelayMs,
  splitReply,
  stripReactionTags,
  waitWhileTyping,
} from '../../ai/response.js';
import { recordAiFailure, recordAiReply } from '../../stats.js';
import { logger } from '../../utils/logger.js';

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

function clampDiscordChars(text: string, limit = 2000): string {
  if (text.length <= limit) return text;
  let end = limit;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) {
    end -= 1;
  }
  return text.slice(0, end);
}

function canSend(channel: TextBasedChannel): boolean {
  if (!('send' in channel) || typeof channel.send !== 'function') return false;
  if (!('permissionsFor' in channel) || typeof channel.permissionsFor !== 'function') {
    return true;
  }
  const permissions = channel.permissionsFor(channel.client.user);
  if (!permissions?.has('ViewChannel')) return false;
  const sendPerm = channel.isThread() ? 'SendMessagesInThreads' : 'SendMessages';
  return Boolean(permissions.has(sendPerm));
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
    return undefined;
  }
}

/** Builds the Discord adapter consumed by `src/creator/dmEngine.ts`. */
export function createDiscordCreatorDmAdapter(
  client: Client
): CreatorDmAdapter<Message> {
  const fetchDmChannel = async () => {
    const creator = await client.users.fetch(config.creatorUserId);
    return creator.createDM();
  };

  return {
    conversationKey: `dm:${config.creatorUserId}`,
    rateLimitKey: config.creatorUserId,
    isConnected: () => client.isReady(),
    async sendText(text: string): Promise<void> {
      if (!config.creatorUserId) {
        throw new Error('BOT_CREATOR_ID is not configured');
      }
      const channel = await fetchDmChannel();
      await channel.send({
        content: clampDiscordChars(text, 2000),
        allowedMentions: { parse: [], repliedUser: false },
      });
    },
    async sendTyping(): Promise<void> {
      const channel = await fetchDmChannel();
      await channel.sendTyping();
    },
    async react(message: Message, emoji: string): Promise<void> {
      await message.react(emoji);
    },
    async resolveReplyContext(message: Message): Promise<string | undefined> {
      const botId = client.user?.id;
      if (!botId) return undefined;
      return fetchReplyContext(
        message,
        message.channel as unknown as SendableChannel,
        botId
      );
    },
  };
}

/** Registers the Discord creator DM adapter and resumes deferred sleep replies. */
export function initCreatorSleepDelivery(client: Client): void {
  initSharedSleepDelivery(createDiscordCreatorDmAdapter(client));
}

/** Extends the quiet window while the creator is still typing in their DM. */
export function handleCreatorDmTyping(typing: Typing): void {
  if (!isAiConfigured()) return;
  if (typing.user.bot || typing.user.id !== config.creatorUserId) return;
  if (typing.channel.type !== ChannelType.DM) return;

  handleCreatorTypingStarted();
}

/** Handles only the message triggers listed in the AI chat plan. */
export async function handleMessageCreate(
  message: Message,
  client: Client
): Promise<void> {
  if (!isAiConfigured()) return;
  if (
    message.author.bot ||
    message.webhookId ||
    message.system ||
    message.author.id === client.user?.id
  ) {
    return;
  }
  if (!client.user || !message.content.trim()) return;
  if (
    message.inGuild() &&
    (message.channel.isThread()
      ? Boolean(message.channel.parent?.nsfw)
      : message.channel.isTextBased() &&
        'nsfw' in message.channel &&
        Boolean(message.channel.nsfw))
  ) {
    return;
  }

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

  const isCreatorDm = isOneToOneDm && isCreatorUser(message.author.id);
  if (isCreatorDm) {
    registerCreatorDmAdapter(createDiscordCreatorDmAdapter(client));
    handleCreatorInbound({ ref: message, text: currentText });
    return;
  }

  const conversationKey = message.inGuild()
    ? `${message.guildId}:${message.channelId}:${message.author.id}`
    : isGroupDm
      ? `group-dm:${message.channelId}:${message.author.id}`
      : `dm:${message.author.id}`;
  if (!reserveAiRequest(message.author.id, conversationKey)) return;

  try {
    const replyContext = await fetchReplyContext(message, channel, client.user.id);
    const prompt: ChatMessage[] = [...getConversationHistory(conversationKey)];
    prompt.push({
      role: 'user',
      content: replyContext
        ? `Replied-to message: ${replyContext}\n${currentText}`
        : currentText,
    });

    await channel.sendTyping();
    const response = await generateReply(prompt, {
      creatorDm: false,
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
    const safeError =
      error instanceof AiError ? error.message : 'AI request failed';
    logger.error(safeError);
    try {
      await message.reply({
        content:
          'My AI service is having trouble right now. Please try again in a little bit.',
        allowedMentions: { parse: [], repliedUser: false },
      });
    } catch {
      logger.error('Could not send AI failure reply');
    }
  } finally {
    releaseAiRequest();
  }
}
