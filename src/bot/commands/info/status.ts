import {
  ApplicationIntegrationType,
  InteractionContextType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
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
    await interaction.reply(
      [
        '**Woofies status**',
        `- AI chat: ${isAiConfigured() ? 'configured' : 'off / not configured'}`,
        `- Creator check-ins: ${settings.creatorCheckinsEnabled ? 'enabled' : 'disabled'}`,
        `- Custom status: ${settings.statusText}`,
        `- AI replies: ${stats.aiReplies}`,
        `- AI failures: ${stats.aiFailures}`,
        `- Last error: ${formatLastError()}`,
        '',
        'Admins can change settings with `/setstatus`, `/resetstats`, and',
        '`/resetsettings`. Use `/logs` and `/errors` for anonymous stats.',
      ].join('\n')
    );
  },
};
