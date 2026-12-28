import {
  ApplicationIntegrationType,
  InteractionContextType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { isCreatorUser } from '../../../ai/creatorChat.js';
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
    const isCreator = isCreatorUser(interaction.user.id);
    const usage = Object.entries(stats.commandUsage)
      .filter(([name, count]) => count > 0 && (isCreator || name !== 'creatorconf'))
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
      ...(isCreator
        ? [
            `- AI replies: ${stats.aiReplies}`,
            `- AI failures: ${stats.aiFailures}`,
          ]
        : []),
      `- Last error: ${formatLastError(!isCreator)}`,
      '',
      '**Command usage**',
      ...(usage.length > 0
        ? usage.map(([name, count]) => `\`/${name}\`: ${count}`)
        : ['No commands used yet.']),
    ];

    await interaction.reply({
      content: lines.join('\n'),
      allowedMentions: { parse: [] },
    });
  },
};
