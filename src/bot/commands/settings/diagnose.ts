import {
  ApplicationIntegrationType,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import cron from 'node-cron';
import { checkArchiveHealth } from '../../../reddit';
import { normalizeTimezone, settings } from '../../../settings';
import { formatLastError } from '../../../stats';
import { ensureSettingsAccess } from '../guards';

/**
 * /diagnose
 * Admin-only check of the configured channel, schedule, timezone, and archive.
 */
export const diagnoseCommand = {
  data: new SlashCommandBuilder()
    .setName('diagnose')
    .setDescription('Check channel, schedule, timezone, and archive setup')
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

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const channel = await interaction.client.channels
      .fetch(settings.channelId)
      .catch(() => null);
    const channelOk = Boolean(channel && channel.isSendable());
    const cronOk = cron.validate(settings.postCron);
    const timezoneOk = normalizeTimezone(settings.timezone) !== null;
    const archive = await checkArchiveHealth();

    await interaction.editReply(
      [
        '**Woofies diagnostics**',
        `- Scheduled channel: ${channelOk ? 'OK' : 'FAIL — missing or cannot receive messages'}`,
        `- Schedule (cron): ${cronOk ? 'OK' : 'FAIL — invalid expression'}`,
        `- Timezone: ${timezoneOk ? `OK (\`${settings.timezone}\`)` : 'FAIL — invalid timezone'}`,
        `- Posting state: ${settings.paused ? 'paused' : 'active'}`,
        `- Archive API: ${archive.ok ? `OK (${archive.latencyMs}ms)` : 'FAIL — unreachable'}`,
        `- Last error: ${formatLastError()}`,
      ].join('\n')
    );
  },
};
