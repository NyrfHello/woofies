import {
  ApplicationIntegrationType,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import cron from 'node-cron';
import { reschedule } from '../../../scheduler';
import { saveSettings, settings } from '../../../settings';
import { ensureSettingsAccess } from '../guards';

/**
 * /setschedule <cron>
 * Changes how often scheduled posts run, using a standard cron expression.
 */
export const setScheduleCommand = {
  data: new SlashCommandBuilder()
    .setName('setschedule')
    .setDescription('Change when scheduled posts run (cron expression)')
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
        .setName('cron')
        .setDescription('Cron schedule, e.g. 0 */6 * * * (every 6 hours)')
        .setRequired(true)
    ),

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    if (!(await ensureSettingsAccess(interaction))) {
      return;
    }

    const expression = interaction.options.getString('cron', true).trim();

    if (!cron.validate(expression)) {
      await interaction.reply({
        content:
          'That is not a valid cron expression. Example: `0 */6 * * *` (every 6 hours).',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    settings.postCron = expression;
    saveSettings();
    reschedule();

    const note = settings.paused
      ? '\nPosting is currently paused — use `/resume` to start it.'
      : '';

    await interaction.reply({
      content: `Schedule updated to \`${expression}\`.${note}`,
      flags: MessageFlags.Ephemeral,
    });
  },
};
