import {
  ApplicationIntegrationType,
  InteractionContextType,
  SlashCommandBuilder,
} from 'discord.js';
import { BOT_VERSION } from '../../../version.js';

/**
 * /version
 * Shows which version of the bot is running.
 */
export const versionCommand = {
  data: new SlashCommandBuilder()
    .setName('version')
    .setDescription('Show the bot version')
    .setIntegrationTypes(
      ApplicationIntegrationType.GuildInstall,
      ApplicationIntegrationType.UserInstall
    )
    .setContexts(
      InteractionContextType.Guild,
      InteractionContextType.BotDM,
      InteractionContextType.PrivateChannel
    ),

  async execute(interaction) {
    await interaction.reply(`**Woofies** v${BOT_VERSION}`);
  },
};
