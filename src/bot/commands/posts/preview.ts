import {
  ApplicationIntegrationType,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { previewRandomPost } from '../../../poster.js';

/**
 * /preview <subreddit>
 * Shows a candidate post in an ephemeral reply without posting it.
 */
export const previewCommand = {
  data: new SlashCommandBuilder()
    .setName('preview')
    .setDescription('Preview a random post without sending it')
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
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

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

    const post = await previewRandomPost(subreddit);

    if (!post) {
      await interaction.editReply(
        `Could not find an image post in r/${subreddit}. Try again or pick another subreddit.`
      );
      return;
    }

    const title = post.title.replace(/\[/g, '\\[').replace(/\]/g, '\\]');

    await interaction.editReply({
      content: [
        '**Preview only — nothing was posted.**',
        '',
        `[${title}](${post.permalink})`,
        `r/${post.subreddit} • ${post.upvotes} upvotes`,
        `[Open image](${post.imageUrl})`,
      ].join('\n'),
    });
  },
};
