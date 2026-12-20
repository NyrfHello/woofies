import {
  ApplicationIntegrationType,
  InteractionContextType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { formatLastError, stats } from '../../../stats.js';

/**
 * /logs
 * Shows anonymous usage stats, server count, and the latest error.
 */
export const logsCommand = {
  data: new SlashCommandBuilder()
    .setName('logs')
    .setDescription('Show anonymous usage stats and recent errors')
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
    const usage = Object.entries(stats.commandUsage)
      .filter(([, count]) => count > 0)
      .sort((a, b) => b[1] - a[1]);

    const totalCommands = usage.reduce((sum, [, count]) => sum + count, 0);
    const sinceSeconds = Math.floor(Date.parse(stats.since) / 1000);
    const sinceText = Number.isFinite(sinceSeconds)
      ? `<t:${sinceSeconds}:f>`
      : stats.since;

    const lines = [
      '**Woofies logs**',
      `- Stats since: ${sinceText}`,
      `- Servers bot is in: ${interaction.client.guilds.cache.size}`,
      `- Commands used: ${totalCommands}`,
      `- \`/r\` used: ${stats.commandUsage.r ?? 0}`,
      `- \`/randompost\` used: ${stats.commandUsage.randompost ?? 0}`,
      `- Posts sent: ${stats.postsSent}`,
      `- Failed post fetches: ${stats.postFetchFailures}`,
      `- Last error: ${formatLastError()}`,
      '',
      '**Command usage**',
      ...(usage.length > 0
        ? usage.map(([name, count]) => `\`/${name}\`: ${count}`)
        : ['No commands used yet.']),
    ];

    await interaction.reply(lines.join('\n'));
  },
};
