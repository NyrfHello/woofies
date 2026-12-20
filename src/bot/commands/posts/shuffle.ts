import {
  ApplicationIntegrationType,
  InteractionContextType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import {
  buildPostMessage,
  fetchRandomPost,
  getLastPost,
  rememberLastPost,
} from '../../../poster.js';
import { recordPostSent } from '../../../stats.js';

/**
 * /shuffle
 * Sends another random post from the same subreddit as the last post.
 */
export const shuffleCommand = {
  data: new SlashCommandBuilder()
    .setName('shuffle')
    .setDescription('Send a different random post from the previous subreddit')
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
    await interaction.deferReply();

    const last = getLastPost(interaction.channelId);

    if (!last) {
      await interaction.editReply(
        'No previous post to shuffle from. Use `/post` or `/r` first.'
      );
      return;
    }

    const post = await fetchRandomPost(last.post.subreddit, last.post.id);

    if (!post) {
      await interaction.editReply(
        `Could not find another image post in r/${last.post.subreddit}.`
      );
      return;
    }

    const message = buildPostMessage(post);

    await interaction.editReply(
      `Posted another post from r/${post.subreddit}: **${post.title}**.`
    );
    await interaction.followUp(message);
    rememberLastPost(post, interaction.channelId);
    recordPostSent();
  },
};
