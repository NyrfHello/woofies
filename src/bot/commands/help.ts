import {
  ApplicationIntegrationType,
  InteractionContextType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';

/**
 * /help
 * Lists every command with a short reminder of what it does.
 */
export const helpCommand = {
  data: new SlashCommandBuilder()
    .setName('help')
    .setDescription('List all Woofies commands')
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
    await interaction.reply(
      [
        '**Woofies commands**',
        '',
        '**Posting**',
        '`/post` — send a random post from a configured subreddit',
        '`/randompost subreddit:<name>` — send a random post from any subreddit',
        '`/r subreddit:<name>` — short alias for `/randompost`',
        '`/postid id:<id>` — send a specific image post by its Reddit ID',
        '`/preview subreddit:<name>` — preview a random post without sending it',
        '',
        '**Info**',
        '`/ping` — check if the bot is online',
        '`/version` — show the bot version',
        '`/uptime` — show how long the bot has been online',
        '`/subreddits` — list the configured subreddits',
        '`/about` — what this bot is',
        '`/sources` — where posts come from',
        '`/status` — show current settings and pause state',
        '`/logs` — show anonymous usage stats and recent errors',
        '`/help` — show this list',
        '`/feedback` — where to report bugs or suggest ideas',
        '',
        '**Settings** (server admins / bot DM)',
        '`/addsubreddit subreddit:<name>` — add a subreddit to the pool',
        '`/removesubreddit subreddit:<name>` — remove a subreddit from the pool',
        '`/setchannel channel:<#channel>` — choose the scheduled post channel',
        '`/setschedule cron:<expression>` — change the cron schedule',
        '`/pause` — pause scheduled posts',
        '`/resume` — resume scheduled posts',
        '',
        '**Testing**',
        '`/testpost` — check posting permissions and send a test card',
      ].join('\n')
    );
  },
};
