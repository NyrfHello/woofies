import {
  ApplicationIntegrationType,
  InteractionContextType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';

/**
 * /ping
 * A tiny health check. If the bot answers, it is online.
 */
export const pingCommand = {
  data: new SlashCommandBuilder()
    .setName('ping')
    .setDescription('Check if the bot is online')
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
    await interaction.reply(
      `Pong! WebSocket latency: ${interaction.client.ws.ping}ms`
    );
  },
};
