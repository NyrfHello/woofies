import {
  ApplicationIntegrationType,
  InteractionContextType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { getSubredditSummary } from '../../../reddit.js';
import { settings } from '../../../settings.js';

/**
 * /subredditinfo <subreddit>
 * Shows whether a subreddit has recent still-image posts in the archive.
 */
export const subredditInfoCommand = {
  data: new SlashCommandBuilder()
    .setName('subredditinfo')
    .setDescription('Check whether Woofies can fetch posts from a subreddit')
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
    await interaction.deferReply();

    const subreddit = interaction.options
      .getString('subreddit', true)
      .trim()
      .replace(/^r\//i, '');

    if (!/^[A-Za-z0-9_]+$/.test(subreddit)) {
      await interaction.editReply(
        `"${subreddit}" is not a valid subreddit name. Try something like \`aww\`.`
      );
      return;
    }

    const summary = await getSubredditSummary(subreddit);

    if (!summary) {
      await interaction.editReply(
        `Could not reach the post archive to check r/${subreddit}. Try again in a moment.`
      );
      return;
    }

    const inPool = settings.subreddits.some(
      (name) => name.toLowerCase() === subreddit.toLowerCase()
    );

    await interaction.editReply(
      [
        `**r/${subreddit}**`,
        `- In the scheduled post pool: ${inPool ? 'yes' : 'no'}`,
        `- Recent posts checked: ${summary.checked}`,
        `- Still-image posts found: ${summary.imagePosts}`,
        `- Usable by Woofies: ${summary.imagePosts > 0 ? 'yes' : 'no recent image posts'}`,
      ].join('\n')
    );
  },
};
