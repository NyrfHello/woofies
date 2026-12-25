import {
  ApplicationIntegrationType,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import { config } from '../../../config.js';
import { saveSettings, settings } from '../../../settings.js';
import {
  getCreatorCheckinStatus,
  refreshCreatorCheckins,
} from '../../../creatorCheckins.js';

/**
 * /creatorconf
 * Creator-only: toggles random DM check-ins on or off.
 */
export const creatorConfCommand = {
  data: new SlashCommandBuilder()
    .setName('creatorconf')
    .setDescription('Turn creator-only DM check-ins on or off')
    .addBooleanOption((option) =>
      option
        .setName('enabled')
        .setDescription('turn check-ins on or off (omit to toggle)')
        .setRequired(false)
    )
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
    if (!config.creatorUserId) {
      await interaction.reply({
        content: 'Creator check-ins are not configured (missing creator ID).',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (interaction.user.id !== config.creatorUserId) {
      await interaction.reply({
        content: 'Only my creator can use this command.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const requested = interaction.options.getBoolean('enabled');
    settings.creatorCheckinsEnabled =
      requested === null || requested === undefined
        ? !settings.creatorCheckinsEnabled
        : requested;
    saveSettings();
    refreshCreatorCheckins();

    const status = getCreatorCheckinStatus();
    const lines = [
      `Creator check-ins are now **${status.enabled ? 'on' : 'off'}**.`,
    ];

    if (status.enabled && !status.configured) {
      lines.push('AI chat is not configured, so check-ins cannot run yet.');
    } else if (status.enabled) {
      if (status.quietUntilReply) {
        const reason =
          status.quietReason === 'focus'
            ? 'a focus-mode message'
            : 'a good night message';
        lines.push(
          `Paused after ${reason}; wait until you message me again.`
        );
      } else if (status.awaitingReply && status.followUpAt > 0) {
        lines.push(
          `Waiting for your reply; follow-up <t:${Math.floor(status.followUpAt / 1000)}:R>.`
        );
      } else if (status.awaitingReply) {
        lines.push('Waiting for your reply before I check in again.');
      } else if (status.nextCheckinAt > 0) {
        lines.push(
          `Next check-in <t:${Math.floor(status.nextCheckinAt / 1000)}:R>.`
        );
      }
    }

    if (status.enabled) {
      lines.push(
        `Random check-in every ${status.minHours}–${status.maxHours}h; follow-up after ${status.followUpMinHours}–${status.followUpMaxHours}h.`
      );
    }

    await interaction.reply({
      content: lines.join('\n'),
      flags: MessageFlags.Ephemeral,
    });
  },
};
