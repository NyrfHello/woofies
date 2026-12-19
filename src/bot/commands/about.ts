import {
  ApplicationIntegrationType,
  InteractionContextType,
  MessageFlags,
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
    await interaction.reply({
      flags: MessageFlags.Ephemeral,
      content: [
        '**Woofies** is a small Discord bot that posts random Reddit image',
        'posts on a schedule and whenever you ask.',
        '',
        '- Slash commands work in servers, the bot\'s DMs, and group DMs',
        '- Built with TypeScript and discord.js v14',
        '- Posts come from the free Arctic Shift archive (see `/sources`)',
        '- Use `/help` to see all commands',
      ].join('\n'),
    });
  },
};
