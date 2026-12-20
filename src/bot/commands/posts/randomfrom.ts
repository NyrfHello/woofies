import {
  ApplicationIntegrationType,
  InteractionContextType,
  SlashCommandBuilder,
} from 'discord.js';
import { sendRandomSubredditPost } from './randompost.js';

/**
 * /randomfrom <subreddit>
 * Same behavior as /randompost and /r.
 */
export const randomFromCommand = {
  data: new SlashCommandBuilder()
    .setName('randomfrom')
    .setDescription('Send a random post from a subreddit (same as /r)')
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
