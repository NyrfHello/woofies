import {
  ApplicationIntegrationType,
  ChannelType,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import { config } from '../../../config.js';
import {
  releaseAiRequest,
  reserveAiRequest,
} from '../../../creator/dmEngine.js';
import {
  getConversationHistory,
  rememberConversationTurn,
} from '../../../ai/memory.js';
import {
  buildCreatorMemoryPrompt,
  buildCreatorTimeNote,
  isCreatorMemoryEnabled,
  isCreatorUser,
  saveCreatorMemoryTurn,
} from '../../../ai/creatorChat.js';
import { buildMoodPrompt, getCurrentMood } from '../../../ai/mood.js';
import {
  buildSchedulePrompt,
  getPartnerDayContext,
  isUrgentOrSeriousText,
} from '../../../ai/schedule.js';
import {
  getCreatorSilentHours,
  getLastCreatorMessageAt,
  noteCreatorMessage,
} from '../../../creatorCheckins.js';
import { generateReply, isAiConfigured } from '../../../ai/provider.js';
import {
  getCreatorDmTypingDelayMs,
  getReplyDelayMs,
  parseReactionReply,
  splitReply,
  stretchEndingLetter,
  wait,
} from '../../../ai/response.js';
import { recordAiFailure, recordAiReply } from '../../../stats.js';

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
 * /ask
 * Without a message, reply with a short greeting. With a message, use AI chat.
 */
export const askCommand = {
  data: new SlashCommandBuilder()
    .setName('ask')
    .setDescription('ask me anything!')
    .addStringOption((option) =>
      option
        .setName('message')
        .setDescription('something you want to ask Woofies')
        .setMaxLength(1800)
    )
    .setIntegrationTypes(
      ApplicationIntegrationType.GuildInstall,
      ApplicationIntegrationType.UserInstall
    )
    .setContexts(
      InteractionContextType.Guild,
      InteractionContextType.BotDM,
      InteractionContextType.PrivateChannel
    ),

  async execute(interaction) {
    const messageText = interaction.options.getString('message')?.trim();

    if (messageText) {
      if (!config.ai.enabled || !isAiConfigured()) {
        await interaction.reply({
          content: 'my ai chat is turned off or not configured right now :c',
        });
        return;
      }

      const channel = interaction.channel;
      const isNsfw = channel?.isThread?.()
        ? Boolean(channel.parent?.nsfw)
        : Boolean(channel && 'nsfw' in channel && channel.nsfw);
      if (isNsfw) {
        await interaction.reply({
          content: "i can't chat in nsfw channels :c",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const isGroupDm = channel?.type === ChannelType.GroupDM;
      const isBotDm = interaction.context === InteractionContextType.BotDM;
      const conversationKey = interaction.guildId
        ? `${interaction.guildId}:${interaction.channelId}:${interaction.user.id}`
        : isGroupDm
          ? `group-dm:${interaction.channelId}:${interaction.user.id}`
          : isBotDm
            ? `dm:${interaction.user.id}`
            : `private-dm:${interaction.channelId}:${interaction.user.id}`;
      // Strictly require BotDM context so third-party PrivateChannel DMs never leak creator mode.
      const creatorDm = isBotDm && isCreatorUser(interaction.user.id);

      if (!reserveAiRequest(interaction.user.id, conversationKey)) {
        await interaction.reply({
          content: 'slow down a little bit, try again in a few seconds :>',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      let deferred = false;
      let sentCount = 0;
      try {
        await interaction.deferReply();
        deferred = true;
        const safeText = messageText
          .replace(/https?:\/\/\S+/gi, '[link removed]')
          .replace(/<@!?\d+>|<@&\d+>|<#\d+>/g, '[mention removed]')
          .replace(/@everyone|@here/gi, '[mention removed]');
        const lastCreatorMessageAt = creatorDm ? getLastCreatorMessageAt() : 0;
        const silentHours = creatorDm ? getCreatorSilentHours() : 0;
        const creatorPrompt =
          creatorDm && isCreatorMemoryEnabled()
            ? buildCreatorMemoryPrompt(safeText)
            : null;
        if (creatorDm) {
          await wait(getCreatorDmTypingDelayMs());
        }
        const moodNote = creatorDm
          ? buildMoodPrompt(
              getCurrentMood({ lastUserMessage: safeText, silentHours })
            )
          : undefined;
        const scheduleNote =
          creatorDm && !isUrgentOrSeriousText(safeText)
            ? buildSchedulePrompt(getPartnerDayContext())
            : undefined;
        const timeNote = creatorDm
          ? buildCreatorTimeNote(lastCreatorMessageAt)
          : undefined;
        const memoryNote = creatorDm
          ? [timeNote, creatorPrompt?.memoryNote].filter(Boolean).join('\n\n') ||
            undefined
          : undefined;
        let response;
        if (creatorPrompt) {
          response = await generateReply(creatorPrompt.messages, {
            creatorDm: true,
            memoryNote,
            moodNote,
            scheduleNote,
          });
        } else {
          response = await generateReply([
            ...getConversationHistory(conversationKey),
            { role: 'user', content: safeText },
          ], { creatorDm, memoryNote, moodNote, scheduleNote });
        }
        const parsed = parseReactionReply(response);
        const cleanResponse = parsed.kind === 'text' ? parsed.text : '';
        const bubbles = splitReply(
          cleanResponse,
          config.ai.maxReplyChars,
          creatorDm && !isUrgentOrSeriousText(safeText)
            ? { creatorStyle: true }
            : undefined
        );
        const isFallback = bubbles.length === 0;
        if (isFallback) {
          bubbles.push('hmm, i got a little stuck there. try asking me again? ^w^');
        } else if (
          creatorDm &&
          !isUrgentOrSeriousText(safeText) &&
          bubbles[bubbles.length - 1].length <= 1900 &&
          Math.random() < 0.65
        ) {
          bubbles[bubbles.length - 1] = stretchEndingLetter(
            bubbles[bubbles.length - 1]
          );
        }
        const finalBubbles = bubbles.map((bubble) => clampDiscordChars(bubble, 2000));
        const reply = finalBubbles.join('\n');

        for (let index = 0; index < finalBubbles.length; index += 1) {
          await new Promise((resolve) =>
            setTimeout(
              resolve,
              getReplyDelayMs(finalBubbles[index].length, config.ai.maxReplyChars)
            )
          );
          const replyOptions = {
            content: finalBubbles[index],
            allowedMentions: { parse: [] },
          };
          if (index === 0) {
            await interaction.editReply(replyOptions);
          } else {
            await interaction.followUp(replyOptions);
          }
          sentCount += 1;
        }

        if (!isFallback) {
          if (creatorDm) {
            noteCreatorMessage(safeText);
          }
          if (creatorPrompt) {
            saveCreatorMemoryTurn(safeText, reply);
          } else {
            rememberConversationTurn(conversationKey, safeText, reply);
          }
          recordAiReply();
        }
      } catch {
        recordAiFailure();
        if (!deferred) {
          return;
        }
        const errorText =
          'my ai service is having trouble right now. please try again in a little bit.';
        try {
          if (sentCount === 0) {
            await interaction.editReply(errorText);
          } else {
            await interaction.followUp({ content: errorText, flags: MessageFlags.Ephemeral });
          }
        } catch {
          // Ignore follow-up errors after partial send.
        }
      } finally {
        releaseAiRequest();
      }
      return;
    }

    await interaction.reply('hi! pass a `message` to ask me something :>');
  },
};
