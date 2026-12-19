import {
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  type ChatInputCommandInteraction,
} from 'discord.js';

/**
 * Settings commands change the bot for everyone, so they are restricted:
 * - in a server: only members with Manage Server (or administrators)
 * - in the bot's own DM: allowed
 * - in other DMs and group DMs: blocked
 *
 * Returns true if the user is allowed to continue.
 * If not, sends an ephemeral explanation and returns false.
 */
export async function ensureSettingsAccess(
  interaction: ChatInputCommandInteraction
): Promise<boolean> {
  if (interaction.context === InteractionContextType.Guild) {
    if (
      interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)
    ) {
      return true;
    }

    await interaction.reply({
      content: 'Only server admins can change bot settings.',
      flags: MessageFlags.Ephemeral,
    });
    return false;
  }

  if (interaction.context === InteractionContextType.BotDM) {
    return true;
  }

  await interaction.reply({
    content: "Change bot settings from a server or the bot's DM.",
    flags: MessageFlags.Ephemeral,
  });
  return false;
}
