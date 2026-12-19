import {
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { fetchRandomPost, buildPostEmbed } from '../../poster';

/**
 * /randompost <subreddit>
 * Sends a random post from ANY subreddit, in any channel the bot can post in.
 */
export const randomPostCommand = {
  data: new SlashCommandBuilder()
    .setName('randompost')
    .setDescription('Send a random post from any subreddit')
    .addStringOption((option) =>
      option
        .setName('subreddit')
        .setDescription('Subreddit name, e.g. antimeme or r/antimeme')
        .setRequired(true)
    ),

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    // Accept both "antimeme" and "r/antimeme"
    const subreddit = interaction.options
      .getString('subreddit', true)
      .trim()
      .replace(/^r\//i, '');

    // Reddit names only contain letters, numbers and underscores.
    if (!/^[A-Za-z0-9_]+$/.test(subreddit)) {
      await interaction.editReply(
        `"${subreddit}" is not a valid subreddit name. Try something like \`antimeme\`.`
      );
      return;
    }

    const channel = interaction.channel;

    if (!channel || !channel.isSendable()) {
      await interaction.editReply('I can only post in a normal text channel.');
      return;
    }

    // Fetch a post from the requested subreddit.
    const post = await fetchRandomPost(subreddit);

    if (!post) {
      await interaction.editReply(
        `Could not find a usable image post in r/${subreddit}. Try again in a moment.`
      );
      return;
    }

    await channel.send({ embeds: [buildPostEmbed(post)] });

    await interaction.editReply(
      `Posted **${post.title}** from r/${post.subreddit}.`
    );
  },
};
