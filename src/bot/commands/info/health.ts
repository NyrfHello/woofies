import {
  ApplicationIntegrationType,
  InteractionContextType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { isCreatorUser } from '../../../ai/creatorChat.js';
import { isAiConfigured } from '../../../ai/provider.js';
import { settings } from '../../../settings.js';
import { formatLastError, stats } from '../../../stats.js';

/**
 * /health
 * Shows whether Discord and AI chat are configured and ready.
 */
export const healthCommand = {
  data: new SlashCommandBuilder()
    .setName('health')
    .setDescription('Check Discord and AI chat status')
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
    await interaction.reply({
      content: [
        '**Woofies health**',
        `- Discord connection: online (${interaction.client.ws.ping}ms)`,
        `- AI chat: ${isAiConfigured() ? 'configured' : 'off / not configured'}`,
        ...(isCreator
          ? [
              `- Creator check-ins: ${settings.creatorCheckinsEnabled ? 'enabled' : 'disabled'}`,
              `- AI replies: ${stats.aiReplies}`,
              `- AI failures: ${stats.aiFailures}`,
            ]
          : []),
        `- Last error: ${formatLastError(!isCreator)}`,
      ].join('\n'),
      allowedMentions: { parse: [] },
    });
  },
};
