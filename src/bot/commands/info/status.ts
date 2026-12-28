import {
  ApplicationIntegrationType,
  InteractionContextType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { isCreatorUser } from '../../../ai/creatorChat.js';
import { isAiConfigured } from '../../../ai/provider.js';
import { formatLastError, stats } from '../../../stats.js';
import { settings } from '../../../settings.js';

/**
 * /status
 * Shows current AI chat, check-in, custom status, and error summary.
 */
export const statusCommand = {
  data: new SlashCommandBuilder()
    .setName('status')
    .setDescription("Show the bot's current settings")
    .setIntegrationTypes(
      ApplicationIntegrationType.GuildInstall,
      ApplicationIntegrationType.UserInstall
    )
    .setContexts(
      InteractionContextType.Guild,
      InteractionContextType.BotDM,
      InteractionContextType.PrivateChannel
    ),

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    const isCreator = isCreatorUser(interaction.user.id);
    const lines = [
      '**Woofies status**',
      `- AI chat: ${isAiConfigured() ? 'configured' : 'off / not configured'}`,
      ...(isCreator
        ? [
            `- Creator check-ins: ${settings.creatorCheckinsEnabled ? 'enabled' : 'disabled'}`,
            `- AI replies: ${stats.aiReplies}`,
            `- AI failures: ${stats.aiFailures}`,
          ]
        : []),
      `- Custom status: ${settings.statusText}`,
      `- Last error: ${formatLastError(!isCreator)}`,
      '',
      'Use `/logs` and `/errors` for anonymous stats.',
    ];
    await interaction.reply({
      content: lines.join('\n'),
      allowedMentions: { parse: [] },
    });
  },
};
