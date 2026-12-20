import {
  ApplicationIntegrationType,
  InteractionContextType,
  SlashCommandBuilder,
} from 'discord.js';
import { sendRandomSubredditPost } from './randompost.js';

/**
 * /r <subreddit>
 * Short alias for /randompost. Sends a random post from any subreddit.
 */
export const rCommand = {
  data: new SlashCommandBuilder()
    .setName('r')
    .setDescription('Send a random post from any subreddit (same as /randompost)')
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

  execute: sendRandomSubredditPost,
};
