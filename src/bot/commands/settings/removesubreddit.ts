import {
  ApplicationIntegrationType,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { saveSettings, settings } from '../../../settings';
import { ensureSettingsAccess } from '../guards';

/**
 * /removesubreddit <subreddit>
 * Removes a subreddit from the pool used by /post and scheduled posts.
 */
export const removeSubredditCommand = {
  data: new SlashCommandBuilder()
    .setName('removesubreddit')
    .setDescription('Remove a subreddit from the scheduled post pool')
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
        .setName('subreddit')
        .setDescription('Subreddit name, e.g. aww or r/aww')
        .setRequired(true)
    ),

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    if (!(await ensureSettingsAccess(interaction))) {
      return;
    }

    const name = interaction.options
      .getString('subreddit', true)
      .trim()
      .replace(/^r\//i, '')
      .toLowerCase();

    const index = settings.subreddits.findIndex(
      (item) => item.toLowerCase() === name
    );

    if (index === -1) {
      await interaction.reply({
        content: `r/${name} is not in the list.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (settings.subreddits.length <= 1) {
      await interaction.reply({
        content: 'At least one subreddit must stay in the list.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const [removed] = settings.subreddits.splice(index, 1);
    saveSettings();

    await interaction.reply({
      content: `Removed r/${removed}. Now using ${settings.subreddits.length} subreddits.`,
      flags: MessageFlags.Ephemeral,
    });
  },
};
