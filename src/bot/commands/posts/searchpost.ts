import {
  ApplicationIntegrationType,
  InteractionContextType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import {
  buildPostMessage,
  fetchSearchPost,
  rememberLastPost,
} from '../../../poster.js';
import { recordPostSent } from '../../../stats.js';

/**
 * /searchpost <subreddit> <keyword>
 * Sends a random still-image post whose title contains the keyword.
 */
export const searchPostCommand = {
  data: new SlashCommandBuilder()
    .setName('searchpost')
    .setDescription('Send a random image post matching a keyword')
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
    )
    .addStringOption((option) =>
      option
        .setName('keyword')
        .setDescription('Word or phrase to look for in the post title')
        .setRequired(true)
    ),

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    await interaction.deferReply();

    const subreddit = interaction.options
      .getString('subreddit', true)
      .trim()
      .replace(/^r\//i, '');
    const keyword = interaction.options.getString('keyword', true).trim();

    if (!/^[A-Za-z0-9_]+$/.test(subreddit)) {
      await interaction.editReply(
        `"${subreddit}" is not a valid subreddit name. Try something like \`aww\`.`
      );
      return;
    }

    if (keyword.length === 0 || keyword.length > 100) {
      await interaction.editReply(
        'Give a keyword between 1 and 100 characters long.'
      );
      return;
    }

    const post = await fetchSearchPost(subreddit, keyword);

    if (!post) {
      await interaction.editReply(
        `Could not find an image post in r/${subreddit} with "${keyword}" in the title.`
      );
      return;
    }

    const message = buildPostMessage(post);

    await interaction.editReply(
      `Posted **${post.title}** from r/${post.subreddit}.`
    );
    await interaction.followUp(message);
    rememberLastPost(post, interaction.channelId);
    recordPostSent();
  },
};
