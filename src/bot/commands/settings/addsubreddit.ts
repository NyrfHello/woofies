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
 * /addsubreddit <subreddit>
 * Adds a subreddit to the pool used by /post and scheduled posts.
 */
export const addSubredditCommand = {
  data: new SlashCommandBuilder()
    .setName('addsubreddit')
    .setDescription('Add a subreddit to the scheduled post pool')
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

    if (!/^[a-z0-9_]+$/.test(name)) {
      await interaction.reply({
        content: `"${name}" is not a valid subreddit name. Try something like \`aww\`.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (settings.subreddits.some((item) => item.toLowerCase() === name)) {
      await interaction.reply({
        content: `r/${name} is already in the list.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    settings.subreddits.push(name);
    saveSettings();

    await interaction.reply({
      content: `Added r/${name}. Now using ${settings.subreddits.length} subreddits.`,
      flags: MessageFlags.Ephemeral,
    });
  },
};
