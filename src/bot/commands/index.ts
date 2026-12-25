import type {
  ChatInputCommandInteraction,
  SlashCommandBuilder,
  SlashCommandOptionsOnlyBuilder,
} from 'discord.js';

// Info commands
import { aboutCommand } from './info/about.js';
import { changelogCommand } from './info/changelog.js';
import { commandStatsCommand } from './info/commandstats.js';
import { errorsCommand } from './info/errors.js';
import { feedbackCommand } from './info/feedback.js';
import { healthCommand } from './info/health.js';
import { helpCommand } from './info/help.js';
import { inviteCommand } from './info/invite.js';
import { logsCommand } from './info/logs.js';
import { pingCommand } from './info/ping.js';
import { statusCommand } from './info/status.js';
import { uptimeCommand } from './info/uptime.js';
import { versionCommand } from './info/version.js';

// Settings commands
import { creatorConfCommand } from './settings/creatorconf.js';
import { resetSettingsCommand } from './settings/resetsettings.js';
import { resetStatsCommand } from './settings/resetstats.js';
import { setStatusCommand } from './settings/setstatus.js';

// Testing commands
import { woofCommand } from './testing/woof.js';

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
  // Info
  pingCommand,
  versionCommand,
  uptimeCommand,
  healthCommand,
  aboutCommand,
  changelogCommand,
  inviteCommand,
  statusCommand,
  logsCommand,
  errorsCommand,
  commandStatsCommand,
  helpCommand,
  feedbackCommand,

  // Settings
  setStatusCommand,
  resetStatsCommand,
  resetSettingsCommand,
  creatorConfCommand,

  // Testing
  woofCommand,
];

/** Quick lookup: command name -> command. Used when a command is used. */
export const commandMap = new Map<string, Command>(
  commands.map((command) => [command.data.name, command])
);
