import {
  ApplicationIntegrationType,
  InteractionContextType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { formatLastError, stats } from '../../../stats.js';
import { settings } from '../../../settings.js';

/**
 * /status
 * Shows the current schedule, channel, subreddit list, pause state, and errors.
 */
export const statusCommand = {
  data: new SlashCommandBuilder()
    .setName('status')
    .setDescription('Show the bot\'s current posting settings')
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
    const subreddits = settings.subreddits
      .map((name) => `r/${name}`)
      .join(', ');

    await interaction.reply(
      [
        '**Woofies status**',
        `- Schedule: ${settings.paused ? 'paused' : 'active'}`,
        `- Cron: \`${settings.postCron}\``,
        `- Timezone: \`${settings.timezone}\``,
        `- Channel: <#${settings.channelId}>`,
        `- Subreddits (${settings.subreddits.length}): ${subreddits}`,
        `- Posts sent: ${stats.postsSent}`,
        `- Failed post fetches: ${stats.postFetchFailures}`,
        `- Last error: ${formatLastError()}`,
        '',
        'Admins can change these with `/addsubreddit`, `/removesubreddit`,',
        '`/setchannel`, `/setschedule`, `/settimezone`, `/setstatus`, `/pause`,',
        'and `/resume`. Use `/diagnose` to check setup and `/logs` for stats.',
      ].join('\n')
    );
  },
};
