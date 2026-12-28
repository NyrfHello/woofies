import {
  MessageFlags,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { config } from '../../config.js';

/**
 * Global settings and stats affect every guild and both Discord/WhatsApp modes,
 * so mutations are restricted strictly to the configured creator ID (fail closed).
 */
export async function ensureSettingsAccess(
  interaction: ChatInputCommandInteraction
): Promise<boolean> {
  if (config.creatorUserId && interaction.user.id === config.creatorUserId) {
    return true;
  }

  await interaction.reply({
    content: 'Only my creator can change global bot settings.',
    flags: MessageFlags.Ephemeral,
  });
  return false;
}
