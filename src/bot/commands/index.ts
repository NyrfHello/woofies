import type {
  ChatInputCommandInteraction,
  SlashCommandBuilder,
  SlashCommandOptionsOnlyBuilder,
} from 'discord.js';
import { pingCommand } from './ping';
import { postCommand } from './post';
import { randomPostCommand } from './randompost';
import { subredditsCommand } from './subreddits';

/**
 * Every command has the same shape:
 *   - data: the name/description/options Discord needs
 *     (commands with options use SlashCommandOptionsOnlyBuilder,
 *      commands without options use SlashCommandBuilder)
 *   - execute: the function that runs when someone uses it
 */
export interface Command {
  data: SlashCommandBuilder | SlashCommandOptionsOnlyBuilder;
  execute: (interaction: ChatInputCommandInteraction) => Promise<void>;
}

/**
 * Add new commands here. Nothing else needs to change:
 * registering and handling are both driven by this list.
 */
export const commands: Command[] = [
  pingCommand,
  postCommand,
  randomPostCommand,
  subredditsCommand,
];

/** Quick lookup: command name -> command. Used when a command is used. */
export const commandMap = new Map<string, Command>(
  commands.map((command) => [command.data.name, command])
);
