import {
  ApplicationIntegrationType,
  InteractionContextType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { checkArchiveHealth } from '../../../reddit.js';
import { settings } from '../../../settings.js';
import { formatLastError, stats } from '../../../stats.js';

/**
 * /health
 * Shows whether Discord, the scheduler, and the post archive are working.
 */
export const healthCommand = {
  data: new SlashCommandBuilder()
    .setName('health')
    .setDescription('Check bot, scheduler, and archive status')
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
    await interaction.deferReply();

    const archive = await checkArchiveHealth();
    const archiveText = archive.ok
      ? `reachable (${archive.latencyMs}ms)`
      : `unreachable (${archive.latencyMs}ms)`;

    await interaction.editReply(
      [
        '**Woofies health**',
        `- Discord connection: online (${interaction.client.ws.ping}ms)`,
        `- Scheduler: ${settings.paused ? 'paused' : 'active'} (\`${settings.postCron}\`)`,
        `- Archive API: ${archiveText}`,
        `- Posts sent: ${stats.postsSent}`,
        `- Failed post fetches: ${stats.postFetchFailures}`,
        `- Last error: ${formatLastError()}`,
      ].join('\n')
    );
  },
};
