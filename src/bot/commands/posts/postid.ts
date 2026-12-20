import {
  ApplicationIntegrationType,
  InteractionContextType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { buildPostMessage, rememberLastPost } from '../../../poster.js';
import { getPostById } from '../../../reddit.js';
import { recordPostSent } from '../../../stats.js';

/**
 * /postid <id>
 * Sends one specific image post by its Reddit ID.
 */
export const postIdCommand = {
  data: new SlashCommandBuilder()
    .setName('postid')
    .setDescription('Send a specific image post by its Reddit ID')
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
        .setName('id')
        .setDescription('Reddit post ID, e.g. 1yc78t8')
        .setRequired(true)
    ),

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    await interaction.deferReply();

    const id = interaction.options.getString('id', true).trim().toLowerCase();

    // Reddit post IDs are short base36 numbers (letters and digits, max 13).
    if (!/^[0-9a-z]{1,13}$/.test(id)) {
      await interaction.editReply(
        `"${id}" is not a valid Reddit post ID. Example: \`1yc78t8\`.`
      );
      return;
    }

    const post = await getPostById(id);

    if (!post) {
      await interaction.editReply(
        `Could not find an image post with ID \`${id}\`.`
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
