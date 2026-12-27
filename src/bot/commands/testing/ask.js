import {
  ApplicationIntegrationType,
  ChannelType,
  InteractionContextType,
  SlashCommandBuilder,
} from 'discord.js';
import { config } from '../../../config.js';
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

      await interaction.deferReply();
      const safeText = messageText
        .replace(/https?:\/\/\S+/gi, '[link removed]')
        .replace(/<@!?\d+>|<@&\d+>|<#\d+>/g, '[mention removed]')
        .replace(/@everyone|@here/gi, '[mention removed]');
      const isGroupDm = interaction.channel?.type === ChannelType.GroupDM;
      const conversationKey = interaction.guildId
        ? `${interaction.guildId}:${interaction.channelId}:${interaction.user.id}`
        : isGroupDm
          ? `group-dm:${interaction.channelId}:${interaction.user.id}`
          : `dm:${interaction.user.id}`;
      const creatorDm =
        interaction.channel?.type === ChannelType.DM &&
        isCreatorUser(interaction.user.id);
      const lastCreatorMessageAt = creatorDm ? getLastCreatorMessageAt() : 0;
      const silentHours = creatorDm ? getCreatorSilentHours() : 0;
      if (creatorDm) {
        noteCreatorMessage(safeText);
      }
      const creatorPrompt =
        creatorDm && isCreatorMemoryEnabled()
          ? buildCreatorMemoryPrompt(safeText)
          : null;

      try {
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
        if (!bubbles.length) {
          bubbles.push('hmm, i got a little stuck there. try asking me again? ^w^');
        }
        if (
          creatorDm &&
          !isUrgentOrSeriousText(safeText) &&
          Math.random() < 0.65
        ) {
          bubbles[bubbles.length - 1] = stretchEndingLetter(
            bubbles[bubbles.length - 1]
          );
        }
        const reply = bubbles.join('\n');

        for (let index = 0; index < bubbles.length; index += 1) {
          await new Promise((resolve) =>
            setTimeout(
              resolve,
              getReplyDelayMs(bubbles[index].length, config.ai.maxReplyChars)
            )
          );
          const replyOptions = {
            content: bubbles[index],
            allowedMentions: { parse: [] },
          };
          if (index === 0) {
            await interaction.editReply(replyOptions);
          } else {
            await interaction.followUp(replyOptions);
          }
        }

        if (creatorPrompt) {
          saveCreatorMemoryTurn(safeText, reply);
        } else {
          rememberConversationTurn(conversationKey, safeText, reply);
        }
        recordAiReply();
      } catch {
        recordAiFailure();
        await interaction.editReply(
          'my ai service is having trouble right now. please try again in a little bit.'
        );
      }
      return;
    }

    await interaction.reply('hi! pass a `message` to ask me something :>');
  },
};
