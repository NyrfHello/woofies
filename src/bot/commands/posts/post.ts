import {
  ApplicationIntegrationType,
  InteractionContextType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { settings } from '../../../settings.js';
import { recordPostSent } from '../../../stats.js';
import {
  buildPostMessage,
  fetchConfiguredRandomPost,
  rememberLastPost,
} from '../../../poster.js';

/**
 * /post
 * Sends one random Reddit post right now, in the channel or DM where
 * the command was used. Great for testing without waiting 6 hours.
 */
export const postCommand = {
  data: new SlashCommandBuilder()
    .setName('post')
    .setDescription('Send a random Reddit post right now')
    // Works when the app is installed to a server or to a user account.
    .setIntegrationTypes(
      ApplicationIntegrationType.GuildInstall,
      ApplicationIntegrationType.UserInstall
    )
    // Usable in servers, the bot's DM, and any other DM / group DM.
    .setContexts(
      InteractionContextType.Guild,
      InteractionContextType.BotDM,
      InteractionContextType.PrivateChannel
    ),

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    await interaction.deferReply();

    const post = await fetchConfiguredRandomPost();

    if (!post) {
      await interaction.editReply(
        'Could not find a usable post right now. Try again in a moment.'
      );
      return;
    }

    const message = buildPostMessage(post);

    // Reply through the interaction (not channel.send), so it works even
    // when the app was installed to a user account and is not in the server.
    await interaction.editReply(
      `Posted **${post.title}** from r/${post.subreddit} (one of ${settings.subreddits.length} subreddits).`
    );
    await interaction.followUp(message);
    rememberLastPost(post, interaction.channelId);
    recordPostSent();
  },
};
