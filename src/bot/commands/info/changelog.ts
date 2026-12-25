import {
  ApplicationIntegrationType,
  InteractionContextType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { BOT_VERSION } from '../../../version.js';

/**
 * /changelog
 * Shows a short list of recent bot updates.
 */
export const changelogCommand = {
  data: new SlashCommandBuilder()
    .setName('changelog')
    .setDescription('Show recent Woofies updates')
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
        `**Woofies changelog (v${BOT_VERSION})**`,
        '- Moved Reddit posting commands and scheduler out to Redgrep',
        '- Focused Woofies on AI chat, slash commands, and status utilities',
        '- `/help` supports command details and page buttons',
        '- Added anonymous `/logs`, `/errors`, `/commandstats`, and `/resetstats`',
        '- Kept the Discord connection warm and handled expired interactions quietly',
      ].join('\n')
    );
  },
};
