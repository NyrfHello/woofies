import { MessageFlags } from 'discord.js';
import { config } from '../../config.js';

/**
 * Global settings and stats affect every guild and both Discord/WhatsApp modes,
 * so mutations are restricted strictly to the configured creator ID (fail closed).
 *
 * @param {import('discord.js').ChatInputCommandInteraction} interaction
 * @returns {Promise<boolean>}
 */
export async function ensureSettingsAccess(interaction) {
  if (config.creatorUserId && interaction.user.id === config.creatorUserId) {
    return true;
  }

  await interaction.reply({
    content: 'Only my creator can change global bot settings.',
    flags: MessageFlags.Ephemeral,
  });
  return false;
}
