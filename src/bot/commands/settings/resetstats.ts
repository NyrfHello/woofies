import {
  ApplicationIntegrationType,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { resetStats } from '../../../stats';
import { ensureSettingsAccess } from '../guards';

/**
 * /resetstats
 * Clears the anonymous counters and recent error history.
 */
export const resetStatsCommand = {
  data: new SlashCommandBuilder()
    .setName('resetstats')
    .setDescription('Reset anonymous usage stats and error history')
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

    resetStats();

    await interaction.reply({
      content: 'Anonymous stats and recent error history have been reset.',
      flags: MessageFlags.Ephemeral,
    });
  },
};
