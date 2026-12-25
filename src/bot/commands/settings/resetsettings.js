import {
  ApplicationIntegrationType,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import { applyBotStatus } from '../../presence.js';
import { refreshCreatorCheckins } from '../../../creatorCheckins.js';
import { resetSettings, settings } from '../../../settings.js';
import { ensureSettingsAccess } from '../guards.js';

/**
 * /resetsettings
 * Admin-only: resets settings back to the values from .env.
 */
export const resetSettingsCommand = {
  data: new SlashCommandBuilder()
    .setName('resetsettings')
    .setDescription('Reset bot settings back to .env defaults')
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

    resetSettings();
    refreshCreatorCheckins();

    try {
      applyBotStatus(interaction.client, settings.statusText);
    } catch {
      // The saved reset still succeeded even if the status update failed.
    }

    await interaction.reply({
      content: [
        '**Settings reset to .env defaults**',
        `- Status text: ${settings.statusText}`,
        `- Creator check-ins: ${settings.creatorCheckinsEnabled ? 'enabled' : 'disabled'}`,
      ].join('\n'),
      flags: MessageFlags.Ephemeral,
    });
  },
};
