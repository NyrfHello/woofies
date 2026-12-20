import {
  ApplicationIntegrationType,
  InteractionContextType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { BOT_VERSION } from '../../version';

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
        '- Added `/health`, `/nextpost`, `/invite`, `/changelog`, `/lastpost`, and `/subredditinfo`',
        '- `/help` can now show details for one command',
        '- Added anonymous `/logs` stats and error details in `/status`',
        '- Kept the Discord connection warm and handled expired interactions quietly',
        '- Added `/r`, `/version`, `/uptime`, and made info replies public',
        '- Fixed dead image links and added the custom bot status',
      ].join('\n')
    );
  },
};
