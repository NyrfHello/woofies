import {
  ApplicationIntegrationType,
  InteractionContextType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { stats } from '../../../stats.js';

/**
 * /errors
 * Shows the newest few generic errors. No names, links, or IDs are stored.
 */
export const errorsCommand = {
  data: new SlashCommandBuilder()
    .setName('errors')
    .setDescription('Show recent sanitized errors')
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
    const recent = [...stats.recentErrors].reverse();

    if (recent.length === 0) {
      await interaction.reply('No errors have been recorded.');
      return;
    }

    await interaction.reply(
      [
        '**Recent errors**',
        ...recent.map((entry) => {
          const seconds = Math.floor(Date.parse(entry.at) / 1000);
          const time = Number.isFinite(seconds)
            ? `<t:${seconds}:R>`
            : entry.at;
          return `- ${time} — ${entry.message}`;
        }),
      ].join('\n')
    );
  },
};
