import {
  ApplicationIntegrationType,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { settings } from '../../settings';

/**
 * /subreddits
 * Shows which subreddits the bot picks from.
 * The list comes from the SUBREDDITS value in your .env file and can be
 * changed in Discord with /addsubreddit and /removesubreddit.
 */
export const subredditsCommand = {
  data: new SlashCommandBuilder()
    .setName('subreddits')
    .setDescription('List the subreddits this bot posts from')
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
    const list = settings.subreddits.map((name) => `• r/${name}`).join('\n');

    await interaction.reply({
      content: `**Subreddits I pick from:**\n${list}`,
      flags: MessageFlags.Ephemeral,
    });
  },
};
