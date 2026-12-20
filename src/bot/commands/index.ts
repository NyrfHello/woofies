import type {
  ChatInputCommandInteraction,
  SlashCommandBuilder,
  SlashCommandOptionsOnlyBuilder,
} from 'discord.js';

// Posting commands
import { lastPostCommand } from './posts/lastpost';
import { postCommand } from './posts/post';
import { postFromCommand } from './posts/postfrom';
import { postIdCommand } from './posts/postid';
import { previewCommand } from './posts/preview';
import { rCommand } from './posts/r';
import { randomFromCommand } from './posts/randomfrom';
import { randomPostCommand } from './posts/randompost';
import { searchPostCommand } from './posts/searchpost';
import { shuffleCommand } from './posts/shuffle';

// Info commands
import { aboutCommand } from './info/about';
import { changelogCommand } from './info/changelog';
import { commandStatsCommand } from './info/commandstats';
import { errorsCommand } from './info/errors';
import { feedbackCommand } from './info/feedback';
import { healthCommand } from './info/health';
import { helpCommand } from './info/help';
import { inviteCommand } from './info/invite';
import { logsCommand } from './info/logs';
import { nextPostCommand } from './info/nextpost';
import { pingCommand } from './info/ping';
import { postStatsCommand } from './info/poststats';
import { sourcesCommand } from './info/sources';
import { statusCommand } from './info/status';
import { subredditInfoCommand } from './info/subredditinfo';
import { subredditsCommand } from './info/subreddits';
import { uptimeCommand } from './info/uptime';
import { versionCommand } from './info/version';

// Settings commands
import { addSubredditCommand } from './settings/addsubreddit';
import { diagnoseCommand } from './settings/diagnose';
import { pauseCommand } from './settings/pause';
import { removeSubredditCommand } from './settings/removesubreddit';
import { resetSettingsCommand } from './settings/resetsettings';
import { resetStatsCommand } from './settings/resetstats';
import { resumeCommand } from './settings/resume';
import { setChannelCommand } from './settings/setchannel';
import { setScheduleCommand } from './settings/setschedule';
import { setStatusCommand } from './settings/setstatus';
import { setTimezoneCommand } from './settings/settimezone';

// Testing commands
import { testPostCommand } from './testing/testpost';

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
  // Posting
  postCommand,
  randomPostCommand,
  randomFromCommand,
  rCommand,
  searchPostCommand,
  postFromCommand,
  shuffleCommand,
  postIdCommand,
  previewCommand,
  lastPostCommand,

  // Info
  pingCommand,
  versionCommand,
  uptimeCommand,
  healthCommand,
  nextPostCommand,
  subredditsCommand,
  subredditInfoCommand,
  aboutCommand,
  sourcesCommand,
  changelogCommand,
  inviteCommand,
  statusCommand,
  logsCommand,
  errorsCommand,
  commandStatsCommand,
  postStatsCommand,
  helpCommand,
  feedbackCommand,

  // Settings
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

  // Testing
  testPostCommand,
];

/** Quick lookup: command name -> command. Used when a command is used. */
export const commandMap = new Map<string, Command>(
  commands.map((command) => [command.data.name, command])
);
