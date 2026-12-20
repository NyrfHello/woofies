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
 * /pause
 * Stops scheduled posts until /resume is used. Manual commands still work.
 */
export const pauseCommand = {
  data: new SlashCommandBuilder()
    .setName('pause')
    .setDescription('Pause scheduled posts')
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

    if (settings.paused) {
      await interaction.reply({
        content: 'Scheduled posts are already paused.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    settings.paused = true;
    saveSettings();
    reschedule();

    await interaction.reply({
      content: 'Scheduled posts are paused. Use `/resume` to start them again.',
      flags: MessageFlags.Ephemeral,
    });
  },
};
