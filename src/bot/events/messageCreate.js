import { ChannelType } from 'discord.js';
import { config } from '../../config.js';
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
} from '../../ai/provider.js';
import {
  getReplyDelayMs,
  splitReply,
  stripReactionTags,
  waitWhileTyping,
} from '../../ai/response.js';
import { recordAiFailure, recordAiReply } from '../../stats.js';
import { logger } from '../../utils/logger.js';

/**
 * Removes message links, mentions, and channel markup before sending text to a provider.
 *
 * @param {string} value
 * @param {string} botId
 * @returns {string}
 */
function safePromptText(value, botId) {
  return value
    .replace(new RegExp(`<@!?${botId}>`, 'g'), '')
    .replace(/https?:\/\/\S+/gi, '[link removed]')
    .replace(/<@!?\d+>|<@&\d+>|<#\d+>/g, '[mention removed]')
    .replace(/@everyone|@here/gi, '[mention removed]')
    .trim();
}

/**
 * @param {string} text
 * @param {number} [limit]
 * @returns {string}
 */
function clampDiscordChars(text, limit = 2000) {
  if (text.length <= limit) return text;
  let end = limit;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) {
    end -= 1;
  }
  return text.slice(0, end);
}

/**
 * @param {import('discord.js').TextBasedChannel} channel
 * @returns {boolean}
 */
function canSend(channel) {
  if (!('send' in channel) || typeof channel.send !== 'function') return false;
  if (!('permissionsFor' in channel) || typeof channel.permissionsFor !== 'function') {
    return true;
  }
  const permissions = channel.permissionsFor(channel.client.user);
  if (!permissions?.has('ViewChannel')) return false;
  const sendPerm = channel.isThread() ? 'SendMessagesInThreads' : 'SendMessages';
  return Boolean(permissions.has(sendPerm));
}

/**
 * @param {import('discord.js').Message} message
 * @param {{ messages: { fetch(id: string): Promise<import('discord.js').Message> } }} channel
 * @param {string} botId
 * @returns {Promise<string | undefined>}
 */
async function fetchReplyContext(message, channel, botId) {
  if (!message.reference?.messageId) return undefined;
  try {
    const referenced = await channel.messages.fetch(message.reference.messageId);
    const referencedText = safePromptText(referenced.content, botId);
    return referencedText || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Builds the Discord adapter consumed by `src/creator/dmEngine.ts`.
 *
 * @param {import('discord.js').Client} client
 * @returns {import('../../creator/types.js').CreatorDmAdapter<import('discord.js').Message>}
 */
export function createDiscordCreatorDmAdapter(client) {
  const fetchDmChannel = async () => {
    const creator = await client.users.fetch(config.creatorUserId);
    return creator.createDM();
  };

  return {
    conversationKey: `dm:${config.creatorUserId}`,
    rateLimitKey: config.creatorUserId,
    isConnected: () => client.isReady(),
    async sendText(text) {
      if (!config.creatorUserId) {
        throw new Error('BOT_CREATOR_ID is not configured');
      }
      const channel = await fetchDmChannel();
      await channel.send({
        content: clampDiscordChars(text, 2000),
        allowedMentions: { parse: [], repliedUser: false },
      });
    },
    async sendTyping() {
      const channel = await fetchDmChannel();
      await channel.sendTyping();
    },
    async react(message, emoji) {
      await message.react(emoji);
    },
    async resolveReplyContext(message) {
      const botId = client.user?.id;
      if (!botId) return undefined;
      return fetchReplyContext(message, message.channel, botId);
    },
  };
}

/**
 * Registers the Discord creator DM adapter and resumes deferred sleep replies.
 *
 * @param {import('discord.js').Client} client
 * @returns {void}
 */
export function initCreatorSleepDelivery(client) {
  initSharedSleepDelivery(createDiscordCreatorDmAdapter(client));
}

/**
 * Extends the quiet window while the creator is still typing in their DM.
 *
 * @param {import('discord.js').Typing} typing
 * @returns {void}
 */
export function handleCreatorDmTyping(typing) {
  if (!isAiConfigured()) return;
  if (typing.user.bot || typing.user.id !== config.creatorUserId) return;
  if (typing.channel.type !== ChannelType.DM) return;

  handleCreatorTypingStarted();
}

/**
 * Handles only the message triggers listed in the AI chat plan.
 *
 * @param {import('discord.js').Message} message
 * @param {import('discord.js').Client} client
 * @returns {Promise<void>}
 */
export async function handleMessageCreate(message, client) {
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
  const channel = message.channel;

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
    /** @type {import('../../ai/provider.js').ChatMessage[]} */
    const prompt = [...getConversationHistory(conversationKey)];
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
        allowedMentions: { parse: [], repliedUser: false },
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
