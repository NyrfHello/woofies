import {
  ApplicationIntegrationType,
  InteractionContextType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import {
  fetchRandomPost,
  buildPostMessage,
  rememberLastPost,
} from '../../../poster.js';
import { recordPostSent } from '../../../stats.js';

/**
 * Shared code for /randompost and its short alias /r.
 * Sends a random post from ANY subreddit, in any server channel or DM
 * where the app can be used.
 */
export async function sendRandomSubredditPost(
  interaction: ChatInputCommandInteraction
): Promise<void> {
  // Not ephemeral, so everyone in the chat can see the reply.
  await interaction.deferReply();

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

  const post = await fetchRandomPost(subreddit);

  if (!post) {
    await interaction.editReply(
      `Could not find an image post in r/${subreddit}. Try again or pick another subreddit.`
    );
    return;
  }

  const message = buildPostMessage(post);

  // Reply through the interaction so it works in servers, bot DMs, and
  // group DMs even when the app is installed to a user account.
  await interaction.editReply(
    `Posted **${post.title}** from r/${post.subreddit}.`
  );
  await interaction.followUp(message);
  rememberLastPost(post, interaction.channelId);
  recordPostSent();
}

/**
 * /randompost <subreddit>
 * Sends a random post from ANY subreddit.
 */
export const randomPostCommand = {
  data: new SlashCommandBuilder()
    .setName('randompost')
    .setDescription('Send a random post from any subreddit')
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
        .setDescription('Subreddit name, e.g. antimeme or r/antimeme')
        .setRequired(true)
    ),

  execute: sendRandomSubredditPost,
};
