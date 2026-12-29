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
import { askCommand } from './testing/ask.js';

/**
 * Every command has the same shape:
 *   - data: the name/description/options Discord needs
 *     (commands with options use SlashCommandOptionsOnlyBuilder,
 *      commands without options use SlashCommandBuilder)
 *   - execute: the function that runs when someone uses it
 *
 * @typedef {{
 *   data: import('discord.js').SlashCommandBuilder | import('discord.js').SlashCommandOptionsOnlyBuilder;
 *   execute: (interaction: import('discord.js').ChatInputCommandInteraction) => Promise<void>;
 * }} Command
 */

/**
 * Add new commands here. Nothing else needs to change:
 * registering and handling are both driven by this list.
 *
 * @type {Command[]}
 */
export const commands = [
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
  askCommand,
];

/**
 * Quick lookup: command name -> command. Used when a command is used.
 *
 * @type {Map<string, Command>}
 */
export const commandMap = new Map(
  commands.map((command) => [command.data.name, command])
);
