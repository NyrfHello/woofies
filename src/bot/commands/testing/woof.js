import {
  ApplicationIntegrationType,
  InteractionContextType,
  SlashCommandBuilder,
} from 'discord.js';
import { config } from '../../../config.js';
import {
  getConversationHistory,
  rememberConversationTurn,
} from '../../../ai/memory.js';
import { generateReply, isAiConfigured } from '../../../ai/provider.js';
import { recordAiFailure, recordAiReply } from '../../../stats.js';

/**
 * Users who already got the introduction. This is kept in memory only,
 * so it resets when the bot restarts.
 */
const greetedUsers = new Set();

/**
 * /woof
 * Without a message, greet the user. With a message, use AI chat.
 */
export const woofCommand = {
  data: new SlashCommandBuilder()
    .setName('woof')
    .setDescription('ask me anything and I will woof at you :3')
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
          ephemeral: true,
        });
        return;
      }

      await interaction.deferReply({ ephemeral: true });
      const safeText = messageText
        .replace(/https?:\/\/\S+/gi, '[link removed]')
        .replace(/<@!?\d+>|<@&\d+>|<#\d+>/g, '[mention removed]')
        .replace(/@everyone|@here/gi, '[mention removed]');
      const conversationKey = interaction.guildId
        ? `${interaction.guildId}:${interaction.channelId}:${interaction.user.id}`
        : `dm:${interaction.user.id}`;

      try {
        const history = getConversationHistory(conversationKey);
        const reply = (await generateReply([
          ...history,
          { role: 'user', content: safeText },
        ])).slice(0, config.ai.maxReplyChars);

        await interaction.editReply({
          content: reply || 'hmm, i got a little stuck there. try asking me again? ^w^',
          allowedMentions: { parse: [] },
        });
        rememberConversationTurn(conversationKey, safeText, reply);
        recordAiReply();
      } catch {
        recordAiFailure();
        await interaction.editReply(
          'my ai service is having trouble right now. please try again in a little bit.'
        );
      }
      return;
    }

    if (greetedUsers.has(interaction.user.id)) {
      await interaction.reply('woof woof :3');
      return;
    }

    greetedUsers.add(interaction.user.id);
    await interaction.reply(
      'howdy! i am woofies :3, you very personal friend that also posts random reddit images whenever you ask. ^w^'
    );
  },
};
