import { MessageFlags } from 'discord.js';
import { recordCommandUse, recordError } from '../../stats.js';
import { commandMap } from '../commands/index.js';
import { handleHelpButton } from '../commands/info/help.js';
import { logger } from '../../utils/logger.js';

/**
 * Returns true if Discord no longer accepts a response to this interaction.
 * This usually means the bot received the command too late (for example
 * because the network was slow) and the 3 second response window passed.
 *
 * @param {unknown} error
 * @returns {boolean}
 */
function isExpiredInteractionError(error) {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return false;
  }

  const code = error.code;

  // 10062 = Unknown interaction, 40060 = Interaction already acknowledged.
  return code === 10062 || code === 40060;
}

/**
 * Runs whenever someone uses a slash command.
 * Finds the matching command in our list and calls its execute().
 *
 * @param {import('discord.js').Interaction} interaction
 * @returns {Promise<void>}
 */
export async function handleInteractionCreate(interaction) {
  // Handle the previous/next buttons on the /help message.
  if (interaction.isButton()) {
    if (interaction.customId.startsWith('help:')) {
      try {
        await handleHelpButton(interaction);
      } catch (error) {
        if (!isExpiredInteractionError(error)) {
          logger.error('Help button failed', error);
        }
      }
    }
    return;
  }

  // Ignore anything that is not a slash command (selects, etc.)
  if (!interaction.isChatInputCommand()) {
    return;
  }

  const command = commandMap.get(interaction.commandName);
  if (!command) {
    logger.error('Unknown slash command');
    return;
  }

  // Anonymous usage log: no usernames, servers, or subreddit names.
  logger.commandUsed(interaction.commandName);
  recordCommandUse(interaction.commandName);

  try {
    await command.execute(interaction);
  } catch (error) {
    // If the interaction already expired, there is nothing we can reply to.
    if (isExpiredInteractionError(error)) {
      return;
    }

    logger.error(`Command /${interaction.commandName} failed`, error);
    recordError('Command failed');

    // Tell the user something went wrong, without crashing the bot.
    /** @type {import('discord.js').InteractionReplyOptions} */
    const reply = {
      content: 'Something went wrong while running that command.',
      flags: MessageFlags.Ephemeral,
    };

    try {
      if (interaction.replied || interaction.deferred) {
        await interaction.followUp(reply);
      } else {
        await interaction.reply(reply);
      }
    } catch (replyError) {
      // The error reply itself can fail if the interaction expired meanwhile.
      if (!isExpiredInteractionError(replyError)) {
        logger.error('Could not send command error reply', replyError);
      }
    }
  }
}
