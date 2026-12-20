import {
  ApplicationIntegrationType,
  InteractionContextType,
  SlashCommandBuilder,
} from 'discord.js';

/**
 * Users who already got the introduction. This is kept in memory only,
 * so it resets when the bot restarts.
 */
const greetedUsers = new Set();

/**
 * /woof
 * First use shows a short introduction; later uses just woof back.
 */
export const woofCommand = {
  data: new SlashCommandBuilder()
    .setName('woof')
    .setDescription('ask me anything and I will woof at you :3')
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
    if (greetedUsers.has(interaction.user.id)) {
      await interaction.reply('*woofs* at you cutely >:3');
      return;
    }

    greetedUsers.add(interaction.user.id);
    await interaction.reply(
      'howdy! i am woofies :3, you very personal friend that also posts random reddit images whenever you ask. ^w^'
    );
  },
};
