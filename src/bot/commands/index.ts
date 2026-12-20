import type {
  ChatInputCommandInteraction,
  SlashCommandBuilder,
  SlashCommandOptionsOnlyBuilder,
} from 'discord.js';
import { aboutCommand } from './about';
import { addSubredditCommand } from './addsubreddit';
import { changelogCommand } from './changelog';
import { commandStatsCommand } from './commandstats';
import { diagnoseCommand } from './diagnose';
import { errorsCommand } from './errors';
import { feedbackCommand } from './feedback';
import { healthCommand } from './health';
import { helpCommand } from './help';
import { inviteCommand } from './invite';
import { lastPostCommand } from './lastpost';
import { logsCommand } from './logs';
import { nextPostCommand } from './nextpost';
import { pauseCommand } from './pause';
import { pingCommand } from './ping';
import { postCommand } from './post';
import { postFromCommand } from './postfrom';
import { postIdCommand } from './postid';
import { postStatsCommand } from './poststats';
import { previewCommand } from './preview';
import { rCommand } from './r';
import { randomFromCommand } from './randomfrom';
import { randomPostCommand } from './randompost';
import { removeSubredditCommand } from './removesubreddit';
import { resetSettingsCommand } from './resetsettings';
import { resetStatsCommand } from './resetstats';
import { resumeCommand } from './resume';
import { searchPostCommand } from './searchpost';
import { setChannelCommand } from './setchannel';
import { setScheduleCommand } from './setschedule';
import { setStatusCommand } from './setstatus';
import { setTimezoneCommand } from './settimezone';
import { shuffleCommand } from './shuffle';
import { sourcesCommand } from './sources';
import { statusCommand } from './status';
import { subredditInfoCommand } from './subredditinfo';
import { subredditsCommand } from './subreddits';
import { testPostCommand } from './testpost';
import { uptimeCommand } from './uptime';
import { versionCommand } from './version';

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
  randomFromCommand,
  rCommand,
  searchPostCommand,
  postFromCommand,
  shuffleCommand,
  postIdCommand,
  previewCommand,
  logsCommand,
  errorsCommand,
  commandStatsCommand,
  postStatsCommand,
  healthCommand,
  nextPostCommand,
  inviteCommand,
  changelogCommand,
  lastPostCommand,
  subredditInfoCommand,
  subredditsCommand,
  helpCommand,
  aboutCommand,
  versionCommand,
  uptimeCommand,
  sourcesCommand,
  feedbackCommand,
  statusCommand,
  addSubredditCommand,
  removeSubredditCommand,
  setChannelCommand,
  setScheduleCommand,
  setTimezoneCommand,
  setStatusCommand,
  pauseCommand,
  resumeCommand,
  resetStatsCommand,
  resetSettingsCommand,
  diagnoseCommand,
  testPostCommand,
];

/** Quick lookup: command name -> command. Used when a command is used. */
export const commandMap = new Map<string, Command>(
  commands.map((command) => [command.data.name, command])
);
