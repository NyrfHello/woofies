import {
  ApplicationIntegrationType,
  InteractionContextType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import cronParser from 'cron-parser';
import { settings } from '../../../settings.js';

/**
 * /nextpost
 * Shows when the next scheduled posts are due.
 */
export const nextPostCommand = {
  data: new SlashCommandBuilder()
    .setName('nextpost')
    .setDescription('Show when the next scheduled posts are due')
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
    if (settings.paused) {
      await interaction.reply(
        [
          '**Next scheduled post**',
          '- Status: paused (use `/resume` to start posts again)',
          `- Schedule: \`${settings.postCron}\``,
          `- Timezone: \`${settings.timezone}\``,
          `- Channel: <#${settings.channelId}>`,
        ].join('\n')
      );
      return;
    }

    try {
      const interval = cronParser.parseExpression(settings.postCron, {
        tz: settings.timezone,
      });
      const upcoming: Date[] = [];

      for (let i = 0; i < 3; i++) {
        upcoming.push(interval.next().toDate());
      }

      await interaction.reply(
        [
          '**Next scheduled posts**',
          `- Schedule: \`${settings.postCron}\``,
          `- Timezone: \`${settings.timezone}\``,
          `- Channel: <#${settings.channelId}>`,
          ...upcoming.map((date, index) => {
            const seconds = Math.floor(date.getTime() / 1000);
            return `- ${index === 0 ? 'Next' : `#${index + 1}`}: <t:${seconds}:F> (<t:${seconds}:R>)`;
          }),
        ].join('\n')
      );
    } catch {
      await interaction.reply(
        `The saved schedule \`${settings.postCron}\` is invalid. Use \`/setschedule\` to fix it.`
      );
    }
  },
};
