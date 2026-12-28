import {
  ApplicationIntegrationType,
  InteractionContextType,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';

/**
 * /invite
 * Shows install links for adding Woofies to a server or user account.
 */
export const inviteCommand = {
  data: new SlashCommandBuilder()
    .setName('invite')
    .setDescription('Get links to add Woofies to your account or server')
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
    const appId = interaction.applicationId;
    const permissions =
      PermissionFlagsBits.ViewChannel |
      PermissionFlagsBits.SendMessages |
      PermissionFlagsBits.SendMessagesInThreads;

    const userInstallUrl =
      `https://discord.com/oauth2/authorize?client_id=${appId}` +
      '&integration_type=1&scope=applications.commands';
    const serverInstallUrl =
      `https://discord.com/oauth2/authorize?client_id=${appId}` +
      `&scope=bot%20applications.commands&permissions=${permissions}`;

    await interaction.reply(
      [
        '**Add Woofies**',
        `- Use anywhere on your account: [Add to my account](${userInstallUrl})`,
        `- Add to a server: [Invite to a server](${serverInstallUrl})`,
      ].join('\n')
    );
  },
};
