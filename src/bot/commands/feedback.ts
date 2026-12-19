import {
  ApplicationIntegrationType,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';

/**
 * /feedback
 * Points people to the GitHub issues page.
 */
export const feedbackCommand = {
  data: new SlashCommandBuilder()
    .setName('feedback')
    .setDescription('Report a bug or suggest an idea')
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
    await interaction.reply({
      flags: MessageFlags.Ephemeral,
      content:
        'Found a bug or have an idea? Open an issue on GitHub:\n' +
        'https://github.com/NyrfHello/woofies/issues',
    });
  },
};
