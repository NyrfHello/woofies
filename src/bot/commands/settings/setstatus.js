import {
  ApplicationIntegrationType,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import { applyBotStatus } from '../../presence.js';
import { saveSettings, settings } from '../../../settings.js';
import { ensureSettingsAccess } from '../guards.js';

/**
 * /setstatus <text>
 * Admin-only: changes the bot's custom status text at runtime.
 */
export const setStatusCommand = {
  data: new SlashCommandBuilder()
    .setName('setstatus')
    .setDescription('Change the bot custom status text')
    .setIntegrationTypes(ApplicationIntegrationType.GuildInstall)
    .setContexts(
      InteractionContextType.Guild,
      InteractionContextType.BotDM
    )
    .addStringOption((option) =>
      option
        .setName('text')
        .setDescription('New status text (1-128 characters)')
        .setMaxLength(128)
        .setRequired(true)
    ),

  async execute(interaction) {
    if (!(await ensureSettingsAccess(interaction))) {
      return;
    }

    const text = interaction.options
      .getString('text', true)
      .replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ')
      .trim();

    if (text.length < 1 || text.length > 128) {
      await interaction.reply({
        content: 'Status text must be between 1 and 128 characters.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    settings.statusText = text;
    saveSettings();

    try {
      applyBotStatus(interaction.client, text);
    } catch {
      await interaction.reply({
        content: 'Saved the status text, but could not update Discord right now.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.reply({
      content: `Bot status updated to: ${text}`,
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] },
    });
  },
};
