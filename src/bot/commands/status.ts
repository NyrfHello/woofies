import {
  ApplicationIntegrationType,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { settings } from '../../settings';

/**
 * /status
 * Shows the current schedule, channel, subreddit list, and pause state.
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

    await interaction.reply({
      flags: MessageFlags.Ephemeral,
      content: [
        '**Woofies status**',
        `- Schedule: ${settings.paused ? 'paused' : 'active'}`,
        `- Cron: \`${settings.postCron}\``,
        `- Channel: <#${settings.channelId}>`,
        `- Subreddits (${settings.subreddits.length}): ${subreddits}`,
        '',
        'Admins can change these with `/addsubreddit`, `/removesubreddit`,',
        '`/setchannel`, `/setschedule`, `/pause`, and `/resume`.',
      ].join('\n'),
    });
  },
};
