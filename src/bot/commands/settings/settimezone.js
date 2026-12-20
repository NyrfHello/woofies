import {
  ApplicationIntegrationType,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import { reschedule } from '../../../scheduler.js';
import { normalizeTimezone, saveSettings, settings } from '../../../settings.js';
import { ensureSettingsAccess } from '../guards.js';

/**
 * /settimezone <timezone>
 * Admin-only: changes the timezone used by scheduled posts.
 */
export const setTimezoneCommand = {
  data: new SlashCommandBuilder()
    .setName('settimezone')
    .setDescription('Change the timezone used by scheduled posts')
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
        .setName('timezone')
        .setDescription('IANA timezone, e.g. UTC or Europe/London')
        .setRequired(true)
    ),

  async execute(interaction) {
    if (!(await ensureSettingsAccess(interaction))) {
      return;
    }

    const input = interaction.options.getString('timezone', true).trim();
    const timezone = normalizeTimezone(input);

    if (!timezone) {
      await interaction.reply({
        content: `"${input}" is not a valid timezone. Try \`UTC\`, \`Europe/London\`, or \`America/New_York\`.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    settings.timezone = timezone;
    saveSettings();
    reschedule();

    await interaction.reply({
      content: `Timezone updated to \`${timezone}\`. Scheduled posts and \`/nextpost\` now use it.`,
      flags: MessageFlags.Ephemeral,
    });
  },
};
