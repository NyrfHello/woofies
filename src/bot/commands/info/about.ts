import {
  ApplicationIntegrationType,
  InteractionContextType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';

/**
 * /about
 * A short introduction to the bot.
 */
export const aboutCommand = {
  data: new SlashCommandBuilder()
    .setName('about')
    .setDescription('What is Woofies?')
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
      [
        '**Woofies** is a small AI chat Discord bot.',
        '',
        "- Mention me in a server/group DM, message my DM, or use `/woof`",
        '- Built with TypeScript and discord.js v14',
        '- Reddit posting has been moved to Redgrep',
        '- Use `/help` to see all commands',
      ].join('\n')
    );
  },
};
