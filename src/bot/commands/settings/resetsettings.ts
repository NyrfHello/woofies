import {
  ApplicationIntegrationType,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { applyBotStatus } from '../../presence';
import { reschedule } from '../../../scheduler';
import { resetSettings, settings } from '../../../settings';
import { ensureSettingsAccess } from '../guards';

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

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    if (!(await ensureSettingsAccess(interaction))) {
      return;
    }

    resetSettings();
    reschedule();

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
