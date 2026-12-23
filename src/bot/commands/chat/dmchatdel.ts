import {
  ApplicationIntegrationType,
  ChannelType,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { config } from '../../../config.js';
import { logger } from '../../../utils/logger.js';

const FETCH_LIMIT = 100;
const DELETE_CONCURRENCY = 5;

/**
 * /dmchatdel
 * Deletes the bot's own messages in the current friend DM. Never deletes the
 * friend's messages, and never runs in the creator's DM.
 */
export const dmChatDelCommand = {
  data: new SlashCommandBuilder()
    .setName('dmchatdel')
    .setDescription('Delete my messages in this DM')
    .setIntegrationTypes(
      ApplicationIntegrationType.GuildInstall,
      ApplicationIntegrationType.UserInstall
    )
    .setContexts(InteractionContextType.BotDM),

  async execute(interaction: ChatInputCommandInteraction) {
    const channel = interaction.channel;

    if (!channel || channel.type !== ChannelType.DM) {
      await interaction.reply({
        content: 'This command only works in a private DM with me.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (!config.creatorUserId) {
      await interaction.reply({
        content:
          'I cannot safely run this because my creator ID is not configured.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (
      channel.recipientId === config.creatorUserId ||
      interaction.user.id === config.creatorUserId
    ) {
      await interaction.reply({
        content: "I can't delete messages in my creator's DM.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const botId = interaction.client.user?.id;
    if (!botId) {
      await interaction.reply({
        content: 'I could not work out which messages are mine.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    let deleted = 0;
    let failed = 0;
    let before: string | undefined;

    try {
      while (true) {
        const batch = await channel.messages.fetch({
          limit: FETCH_LIMIT,
          ...(before ? { before } : {}),
        });
        if (batch.size === 0) {
          break;
        }

        let oldestId = batch.first()!.id;
        for (const message of batch.values()) {
          if (BigInt(message.id) < BigInt(oldestId)) {
            oldestId = message.id;
          }
        }

        const botMessages = [...batch.values()].filter(
          (message) => message.author.id === botId
        );

        for (let index = 0; index < botMessages.length; index += DELETE_CONCURRENCY) {
          const chunk = botMessages.slice(index, index + DELETE_CONCURRENCY);
          const results = await Promise.allSettled(
            chunk.map((message) => message.delete())
          );
          for (const result of results) {
            if (result.status === 'fulfilled') {
              deleted += 1;
            } else {
              failed += 1;
            }
          }
        }

        if (batch.size < FETCH_LIMIT) {
          break;
        }
        before = oldestId;
      }
    } catch {
      logger.error('Could not read DM messages for /dmchatdel');
      await interaction
        .editReply('I could not read this DM history to delete my messages.')
        .catch(() => {});
      return;
    }

    const lines = [
      `Deleted ${deleted} of my message${deleted === 1 ? '' : 's'} in this DM.`,
    ];
    if (failed > 0) {
      lines.push(
        `${failed} message${failed === 1 ? '' : 's'} could not be deleted.`
      );
    }

    await interaction.editReply(lines.join('\n')).catch(() => {});
  },
};
