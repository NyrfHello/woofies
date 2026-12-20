import {
  ApplicationIntegrationType,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { reschedule } from '../../../scheduler';
import { saveSettings, settings } from '../../../settings';
import { ensureSettingsAccess } from '../guards';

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

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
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
