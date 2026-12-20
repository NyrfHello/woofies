import {
  ApplicationIntegrationType,
  ChannelType,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { saveSettings, settings } from '../../../settings';
import { ensureSettingsAccess } from '../guards';

/**
 * /setchannel <channel>
 * Chooses where scheduled posts are sent.
 */
export const setChannelCommand = {
  data: new SlashCommandBuilder()
    .setName('setchannel')
    .setDescription('Choose the channel where scheduled posts are sent')
    .setIntegrationTypes(
      ApplicationIntegrationType.GuildInstall,
      ApplicationIntegrationType.UserInstall
    )
    .setContexts(
      InteractionContextType.Guild,
      InteractionContextType.BotDM,
      InteractionContextType.PrivateChannel
    )
    .addChannelOption((option) =>
      option
        .setName('channel')
        .setDescription('Server text channel for scheduled posts')
        .setRequired(true)
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
    ),

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    if (!(await ensureSettingsAccess(interaction))) {
      return;
    }

    const selected = interaction.options.getChannel('channel');

    if (!selected) {
      await interaction.reply({
        content: 'Pick a server text channel where the bot can send messages.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const channel = await interaction.client.channels
      .fetch(selected.id)
      .catch(() => null);

    if (!channel || !channel.isSendable()) {
      await interaction.reply({
        content: 'Pick a server text channel where the bot can send messages.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const me = interaction.guild?.members.me;
    const missing =
      me && 'permissionsFor' in channel
        ? channel
            .permissionsFor(me)
            ?.missing([
              PermissionFlagsBits.ViewChannel,
              PermissionFlagsBits.SendMessages,
            ]) ?? []
        : [];

    if (missing.length > 0) {
      await interaction.reply({
        content: `I can't post in <#${channel.id}>: missing ${missing.join(', ')}.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    settings.channelId = channel.id;
    saveSettings();

    await interaction.reply({
      content: `Scheduled posts will now be sent to <#${channel.id}>.`,
      flags: MessageFlags.Ephemeral,
    });
  },
};
