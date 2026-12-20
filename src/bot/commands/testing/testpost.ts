import {
  ApplicationIntegrationType,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { buildTestMessage } from '../../../poster';

/**
 * /testpost
 * Checks that the bot can post in the current channel and sends a test card.
 * In servers this is limited to members with Manage Server.
 */
export const testPostCommand = {
  data: new SlashCommandBuilder()
    .setName('testpost')
    .setDescription('Check posting permissions and send a test card')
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
    // Server admins only. DMs and group DMs have no server roles to check.
    if (
      interaction.inGuild() &&
      !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)
    ) {
      await interaction.reply({
        content: 'Only server admins can use this command.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    // Make sure the app can actually view and send messages here.
    const missing =
      interaction.appPermissions?.missing([
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
      ]) ?? [];

    if (missing.length > 0) {
      await interaction.reply({
        content: `I can't post here: missing ${missing.join(', ')}.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.reply(buildTestMessage());
  },
};
