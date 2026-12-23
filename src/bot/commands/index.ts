import type {
  ChatInputCommandInteraction,
  SlashCommandBuilder,
  SlashCommandOptionsOnlyBuilder,
} from 'discord.js';

// Posting commands
import { lastPostCommand } from './posts/lastpost.js';
import { postCommand } from './posts/post.js';
import { postFromCommand } from './posts/postfrom.js';
import { postIdCommand } from './posts/postid.js';
import { previewCommand } from './posts/preview.js';
import { rCommand } from './posts/r.js';
import { randomFromCommand } from './posts/randomfrom.js';
import { randomPostCommand } from './posts/randompost.js';
import { searchPostCommand } from './posts/searchpost.js';
import { shuffleCommand } from './posts/shuffle.js';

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
import { nextPostCommand } from './info/nextpost.js';
import { pingCommand } from './info/ping.js';
import { postStatsCommand } from './info/poststats.js';
import { sourcesCommand } from './info/sources.js';
import { statusCommand } from './info/status.js';
import { subredditInfoCommand } from './info/subredditinfo.js';
import { subredditsCommand } from './info/subreddits.js';
import { uptimeCommand } from './info/uptime.js';
import { versionCommand } from './info/version.js';

// Settings commands
import { addSubredditCommand } from './settings/addsubreddit.js';
import { diagnoseCommand } from './settings/diagnose.js';
import { pauseCommand } from './settings/pause.js';
import { removeSubredditCommand } from './settings/removesubreddit.js';
import { resetSettingsCommand } from './settings/resetsettings.js';
import { resetStatsCommand } from './settings/resetstats.js';
import { resumeCommand } from './settings/resume.js';
import { setChannelCommand } from './settings/setchannel.js';
import { setScheduleCommand } from './settings/setschedule.js';
import { setStatusCommand } from './settings/setstatus.js';
import { setTimezoneCommand } from './settings/settimezone.js';
import { creatorConfCommand } from './settings/creatorconf.js';

// Chat commands
import { dmChatDelCommand } from './chat/dmchatdel.js';

// Testing commands
import { testPostCommand } from './testing/testpost.js';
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
  creatorConfCommand,

  // Chat
  dmChatDelCommand,

  // Testing
  testPostCommand,
  woofCommand,
];

/** Quick lookup: command name -> command. Used when a command is used. */
export const commandMap = new Map<string, Command>(
  commands.map((command) => [command.data.name, command])
);
