import {
  ApplicationIntegrationType,
  escapeMarkdown,
  InteractionContextType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { getLastPost } from '../../../poster.js';

/**
 * /lastpost
 * Shows the most recently sent post in this chat or globally.
 */
export const lastPostCommand = {
  data: new SlashCommandBuilder()
    .setName('lastpost')
    .setDescription('Show the most recently sent post')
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
    const entry = getLastPost(interaction.channelId);

    if (!entry) {
      await interaction.reply(
        'No posts have been sent since the bot started.'
      );
      return;
    }

    const { post } = entry;
    const title = escapeMarkdown(post.title.slice(0, 200))
      .replace(/\[/g, '\\[')
      .replace(/\]/g, '\\]');
    const sentSeconds = Math.floor(entry.sentAt / 1000);

    await interaction.reply(
      [
        '**Most recent post**',
        `- [${title}](${post.permalink})`,
        `- r/${post.subreddit} • ${post.upvotes} upvotes`,
        `- Sent <t:${sentSeconds}:R>`,
        `- [Open image](${post.imageUrl})`,
      ].join('\n')
    );
  },
};
