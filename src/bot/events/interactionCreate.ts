import {
  MessageFlags,
  type Interaction,
  type InteractionReplyOptions,
} from 'discord.js';
import { commandMap } from '../commands';
import { logger } from '../../utils/logger';

/**
 * Runs whenever someone uses a slash command.
 * Finds the matching command in our list and calls its execute().
 */
export async function handleInteractionCreate(
  interaction: Interaction
): Promise<void> {
  // Ignore anything that is not a slash command (buttons, selects, etc.)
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

  try {
    await command.execute(interaction);
  } catch (error) {
    logger.error(`Command /${interaction.commandName} failed`, error);

    // Tell the user something went wrong, without crashing the bot.
    const reply: InteractionReplyOptions = {
      content: 'Something went wrong while running that command.',
      flags: MessageFlags.Ephemeral,
    };

    if (interaction.replied || interaction.deferred) {
      await interaction.followUp(reply);
    } else {
      await interaction.reply(reply);
    }
  }
}
