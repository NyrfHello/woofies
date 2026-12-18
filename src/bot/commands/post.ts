import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { config } from '../../config';
import { sendRandomPost } from '../../poster';

/**
 * /post
 * Sends one random Reddit post right now, into the channel where
 * the command was used. Great for testing without waiting 6 hours.
 */
export const postCommand = {
  data: new SlashCommandBuilder()
    .setName('post')
    .setDescription('Send a random Reddit post right now'),

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    await interaction.deferReply();

    const post = await sendRandomPost(interaction.client, interaction.channelId);

    if (!post) {
      await interaction.editReply(
        'Could not find a usable post right now. Try again in a moment.'
      );
      return;
    }

    await interaction.editReply(
      `Posted **${post.title}** from r/${post.subreddit} (one of ${config.subreddits.length} subreddits).`
    );
  },
};
