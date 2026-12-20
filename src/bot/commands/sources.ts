import {
  ApplicationIntegrationType,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';

/**
 * /sources
 * Explains where the posts come from and how one is picked.
 */
export const sourcesCommand = {
  data: new SlashCommandBuilder()
    .setName('sources')
    .setDescription('Where does Woofies get its posts?')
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
    await interaction.reply({
      flags: MessageFlags.Ephemeral,
      content: [
        '**Where posts come from**',
        '',
        'Woofies uses the free [Arctic Shift](https://arctic-shift.photon-reddit.com)',
        'archive API, so no Reddit API key or login is needed.',
        '',
        'For each pick, the bot downloads up to 1000 recent posts from a',
        'subreddit, skips GIFs, videos, and posts without a still image,',
        'checks that the chosen image link still works, and picks one at',
        'random. It does not filter by upvote count.',
        '',
        'Normal activity is not logged; only errors and anonymous command',
        'names are printed to the console.',
      ].join('\n'),
    });
  },
};
