import {
  ApplicationIntegrationType,
  InteractionContextType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { stats } from '../../../stats.js';

/**
 * /poststats
 * Shows totals for sent posts and failed post fetches.
 */
export const postStatsCommand = {
  data: new SlashCommandBuilder()
    .setName('poststats')
    .setDescription('Show post delivery and failure totals')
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
    const attempts = stats.postsSent + stats.postFetchFailures;
    const successRate =
      attempts > 0
        ? `${((stats.postsSent / attempts) * 100).toFixed(1)}%`
        : 'N/A';
    const sinceSeconds = Math.floor(Date.parse(stats.since) / 1000);
    const sinceText = Number.isFinite(sinceSeconds)
      ? `<t:${sinceSeconds}:f>`
      : stats.since;

    await interaction.reply(
      [
        '**Woofies post stats**',
        `- Posts sent: ${stats.postsSent}`,
        `- Failed post fetches: ${stats.postFetchFailures}`,
        `- Success rate: ${successRate}`,
        `- Stats since: ${sinceText}`,
      ].join('\n')
    );
  },
};
