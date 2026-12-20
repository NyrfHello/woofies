import {
  ApplicationIntegrationType,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import { reschedule } from '../../../scheduler.js';
import { saveSettings, settings } from '../../../settings.js';
import { ensureSettingsAccess } from '../guards.js';

/**
 * /resume
 * Restarts scheduled posts after /pause.
 */
export const resumeCommand = {
  data: new SlashCommandBuilder()
    .setName('resume')
    .setDescription('Resume scheduled posts')
    .setIntegrationTypes(
      ApplicationIntegrationType.GuildInstall,
      ApplicationIntegrationType.UserInstall
    )
    .setContexts(
      InteractionContextType.Guild,
      InteractionContextType.BotDM,
      InteractionContextType.PrivateChannel
    ),

  async execute(interaction) {
    if (!(await ensureSettingsAccess(interaction))) {
      return;
    }

    if (!settings.paused) {
      await interaction.reply({
        content: 'Scheduled posts are already running.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    settings.paused = false;
    saveSettings();
    reschedule();

    await interaction.reply({
      content: `Scheduled posts resumed (schedule: \`${settings.postCron}\`).`,
      flags: MessageFlags.Ephemeral,
    });
  },
};
