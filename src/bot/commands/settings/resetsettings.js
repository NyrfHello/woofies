import {
  ApplicationIntegrationType,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import { applyBotStatus } from '../../presence.js';
import { reschedule } from '../../../scheduler.js';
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
    reschedule();
    refreshCreatorCheckins();

    try {
      applyBotStatus(interaction.client, settings.statusText);
    } catch {
      // The saved reset still succeeded even if the status update failed.
    }

    await interaction.reply({
      content: [
        '**Settings reset to .env defaults**',
        `- Channel: <#${settings.channelId}>`,
        `- Cron: \`${settings.postCron}\``,
        `- Timezone: \`${settings.timezone}\``,
        `- Subreddits (${settings.subreddits.length}): ${settings.subreddits.map((name) => `r/${name}`).join(', ')}`,
        `- Posting: ${settings.paused ? 'paused' : 'active'}`,
      ].join('\n'),
      flags: MessageFlags.Ephemeral,
    });
  },
};
