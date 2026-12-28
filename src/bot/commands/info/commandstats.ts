import {
  ApplicationIntegrationType,
  InteractionContextType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { isCreatorUser } from '../../../ai/creatorChat.js';
import { stats } from '../../../stats.js';

/**
 * /commandstats <command>
 * Shows how many times one slash command has been used.
 */
export const commandStatsCommand = {
  data: new SlashCommandBuilder()
    .setName('commandstats')
    .setDescription('Show how many times one command has been used')
    .setIntegrationTypes(
      ApplicationIntegrationType.GuildInstall,
      ApplicationIntegrationType.UserInstall
    )
    .setContexts(
      InteractionContextType.Guild,
      InteractionContextType.BotDM,
      InteractionContextType.PrivateChannel
    )
    .addStringOption((option) =>
      option
        .setName('command')
        .setDescription('Command name, e.g. ask or ping')
        .setMaxLength(64)
        .setRequired(true)
    ),

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    const name = interaction.options
      .getString('command', true)
      .trim()
      .replace(/^\//, '')
      .toLowerCase();

    const isCreator = isCreatorUser(interaction.user.id);
    const hidden = !isCreator && name === 'creatorconf';
    const uses =
      !hidden && Object.hasOwn(stats.commandUsage, name)
        ? stats.commandUsage[name]
        : 0;
    const total = Object.entries(stats.commandUsage)
      .filter(([cmd]) => isCreator || cmd !== 'creatorconf')
      .reduce((sum, [, count]) => sum + count, 0);
    const share = total > 0 ? `${((uses / total) * 100).toFixed(1)}%` : 'N/A';
    const sinceSeconds = Math.floor(Date.parse(stats.since) / 1000);
    const sinceText = Number.isFinite(sinceSeconds)
      ? `<t:${sinceSeconds}:f>`
      : stats.since;

    await interaction.reply({
      content: [
        `**/${name} usage**`,
        `- Used: ${uses} time${uses === 1 ? '' : 's'}`,
        `- Share of commands: ${share}`,
        `- Stats since: ${sinceText}`,
      ].join('\n'),
      allowedMentions: { parse: [] },
    });
  },
};
