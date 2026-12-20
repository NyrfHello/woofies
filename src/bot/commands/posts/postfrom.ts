import {
  ApplicationIntegrationType,
  InteractionContextType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import {
  buildPostMessage,
  fetchRandomPost,
  rememberLastPost,
} from '../../../poster.js';
import { recordPostSent } from '../../../stats.js';

/**
 * /postfrom
 * Picks one random post from up to 5 subreddits supplied in the command.
 */
export const postFromCommand = {
  data: new SlashCommandBuilder()
    .setName('postfrom')
    .setDescription('Send a random post from up to 5 chosen subreddits')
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
        .setDescription('First subreddit, e.g. aww or r/aww')
        .setRequired(true)
    )
    .addStringOption((option) =>
      option
        .setName('subreddit2')
        .setDescription('Second subreddit (optional)')
        .setRequired(false)
    )
    .addStringOption((option) =>
      option
        .setName('subreddit3')
        .setDescription('Third subreddit (optional)')
        .setRequired(false)
    )
    .addStringOption((option) =>
      option
        .setName('subreddit4')
        .setDescription('Fourth subreddit (optional)')
        .setRequired(false)
    )
    .addStringOption((option) =>
      option
        .setName('subreddit5')
        .setDescription('Fifth subreddit (optional)')
        .setRequired(false)
    ),

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    await interaction.deferReply();

    const names: string[] = [];

    for (const optionName of [
      'subreddit',
      'subreddit2',
      'subreddit3',
      'subreddit4',
      'subreddit5',
    ]) {
      const raw = interaction.options.getString(optionName);
      if (!raw) continue;

      const name = raw.trim().replace(/^r\//i, '');
      if (!/^[A-Za-z0-9_]+$/.test(name)) {
        await interaction.editReply(
          `"${raw}" is not a valid subreddit name. Try something like \`aww\`.`
        );
        return;
      }

      if (!names.some((item) => item.toLowerCase() === name.toLowerCase())) {
        names.push(name);
      }
    }

    // Try the chosen subreddits in random order until one has a usable post.
    names.sort(() => Math.random() - 0.5);

    let post = null;
    for (const name of names) {
      post = await fetchRandomPost(name);
      if (post) break;
    }

    if (!post) {
      await interaction.editReply(
        'Could not find an image post in any of those subreddits.'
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
