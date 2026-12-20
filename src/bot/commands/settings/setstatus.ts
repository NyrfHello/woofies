import {
  ApplicationIntegrationType,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { applyBotStatus } from '../../presence';
import { saveSettings, settings } from '../../../settings';
import { ensureSettingsAccess } from '../guards';

/**
 * /setstatus <text>
 * Admin-only: changes the bot's custom status text at runtime.
 */
export const setStatusCommand = {
  data: new SlashCommandBuilder()
    .setName('setstatus')
    .setDescription('Change the bot custom status text')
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
        .setName('text')
        .setDescription('New status text (1-128 characters)')
        .setRequired(true)
    ),

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    if (!(await ensureSettingsAccess(interaction))) {
      return;
    }

    const text = interaction.options.getString('text', true).trim();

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
    });
  },
};
