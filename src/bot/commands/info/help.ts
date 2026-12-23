import {
  ActionRowBuilder,
  ApplicationIntegrationType,
  ButtonBuilder,
  ButtonStyle,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { commandMap } from '../index.js';

/** Extra usage help shown by /help command:<name>. */
const commandDetails: Record<string, string> = {
  ping: '`/ping` — checks if the bot is online and shows Discord latency.',
  post: '`/post` — sends a random post from the configured subreddit pool.',
  randompost:
    '`/randompost subreddit:<name>` — sends a random still-image post from any subreddit. Example: `/randompost subreddit:aww` or `r/aww`.',
  r: '`/r subreddit:<name>` — short alias for `/randompost`.',
  randomfrom:
    '`/randomfrom subreddit:<name>` — same as `/randompost`, for a chosen subreddit.',
  searchpost:
    '`/searchpost subreddit:<name> keyword:<text>` — sends a random still-image post whose title contains the keyword.',
  postfrom:
    '`/postfrom subreddit:<name> subreddit2:<name> ...` — sends a random post from up to 5 subreddits you choose.',
  shuffle:
    '`/shuffle` — sends a different random post from the same subreddit as the previous post.',
  postid:
    '`/postid id:<id>` — sends one specific image post by its Reddit ID. Example: `/postid id:1yc78t8`.',
  preview:
    '`/preview subreddit:<name>` — shows a candidate post privately without posting it.',
  health:
    '`/health` — checks Discord, the scheduler, and whether the post archive responds.',
  nextpost:
    '`/nextpost` — shows the next scheduled post times and target channel.',
  invite:
    '`/invite` — shows links to add Woofies to your account or a server.',
  changelog: '`/changelog` — lists recent Woofies updates.',
  lastpost:
    '`/lastpost` — shows the latest post sent in this chat, or globally if this chat has none.',
  subredditinfo:
    '`/subredditinfo subreddit:<name>` — checks recent posts and whether Woofies can use a subreddit.',
  subreddits: '`/subreddits` — lists the subreddits in the scheduled post pool.',
  logs: '`/logs` — shows anonymous usage totals, server count, and recent errors.',
  errors: '`/errors` — shows the newest generic error messages with timestamps.',
  commandstats:
    '`/commandstats command:<name>` — shows how many times one command was used.',
  poststats:
    '`/poststats` — shows posts sent, failed post fetches, and success rate.',
  resetstats:
    '`/resetstats` — clears anonymous usage counters and error history (admin-only in servers).',
  help: '`/help` — lists all commands. Use `/help command:<name>` for details on one command.',
  about: '`/about` — short description of Woofies.',
  version: '`/version` — shows the bot version.',
  uptime: '`/uptime` — shows how long the bot process has been online.',
  sources: '`/sources` — explains where posts come from and how they are picked.',
  feedback: '`/feedback` — shows where to report bugs or suggest ideas.',
  status:
    '`/status` — shows schedule, channel, subreddit pool, pause state, and recent errors.',
  addsubreddit:
    '`/addsubreddit subreddit:<name>` — adds a subreddit to the scheduled post pool (admin-only in servers).',
  removesubreddit:
    '`/removesubreddit subreddit:<name>` — removes a subreddit from the pool (admin-only in servers).',
  setchannel:
    '`/setchannel channel:<#channel>` — chooses the channel for scheduled posts (admin-only in servers).',
  setschedule:
    '`/setschedule cron:<expression>` — changes the cron schedule, e.g. `0 */12 * * *` (admin-only in servers).',
  settimezone:
    '`/settimezone timezone:<zone>` — changes the timezone used by scheduled posts, e.g. `UTC` or `Europe/London` (admin-only in servers).',
  setstatus:
    '`/setstatus text:<text>` — changes the custom status shown under the bot\'s name (admin-only in servers).',
  pause:
    '`/pause` — pauses scheduled posts; manual commands still work (admin-only in servers).',
  resume: '`/resume` — resumes scheduled posts (admin-only in servers).',
  diagnose:
    '`/diagnose` — checks the scheduled channel, cron, timezone, archive API, and last error (admin-only in servers).',
  resetsettings:
    '`/resetsettings` — resets all saved settings back to the .env defaults (admin-only in servers).',
  creatorconf:
    '`/creatorconf [enabled]` — creator-only toggle for random creator DM check-ins; omit `enabled` to toggle.',
  testpost:
    '`/testpost` — checks posting permissions and sends a test card (admin-only in servers).',
  woof:
    '`/woof [message:<text>]` — say hi, or ask Woofies a question with the message option.',
  dmchatdel:
    '`/dmchatdel` — deletes my messages in this friend DM. It never deletes your messages and will not run in the creator DM.',
};

/** The help text is split into pages so each stays under Discord's limit. */
const HELP_PAGES: string[] = [
  [
    '**Woofies commands — Posting**',
    '',
    '`/post` — send a random post from a configured subreddit',
    '`/randompost subreddit:<name>` — send a random post from any subreddit',
    '`/r subreddit:<name>` — short alias for `/randompost`',
    '`/randomfrom subreddit:<name>` — same as `/randompost`',
    '`/searchpost subreddit:<name> keyword:<text>` — random matching post',
    '`/postfrom subreddit:<one> subreddit2:<two> ...` — pick from up to 5',
    '`/shuffle` — another post from the previous subreddit',
    '`/postid id:<id>` — send a specific image post by its Reddit ID',
    '`/preview subreddit:<name>` — preview a random post without sending it',
    '`/lastpost` — show the most recently sent post',
  ].join('\n'),
  [
    '**Woofies commands — Info**',
    '',
    '`/ping` — check if the bot is online',
    '`/version` — show the bot version',
    '`/uptime` — show how long the bot has been online',
    '`/health` — check Discord, scheduler, and archive status',
    '`/nextpost` — show the next scheduled post times',
    '`/subreddits` — list the configured subreddits',
    '`/subredditinfo subreddit:<name>` — check if a subreddit is usable',
    '`/about` — what this bot is',
    '`/sources` — where posts come from',
    '`/changelog` — recent Woofies updates',
    '`/invite` — links to add Woofies to your account or server',
    '`/status` — show current settings and pause state',
    '`/logs` — show anonymous usage stats and recent errors',
    '`/errors` — show recent generic errors',
    '`/commandstats command:<name>` — show usage for one command',
    '`/poststats` — show post delivery and failure totals',
    '`/help command:<name>` — show details for one command',
    '`/feedback` — where to report bugs or suggest ideas',
  ].join('\n'),
  [
    '**Woofies commands — Settings**',
    '',
    'Server admins only in servers; allowed in the bot DM.',
    '',
    '`/addsubreddit subreddit:<name>` — add a subreddit to the pool',
    '`/removesubreddit subreddit:<name>` — remove a subreddit from the pool',
    '`/setchannel channel:<#channel>` — choose the scheduled post channel',
    '`/setschedule cron:<expression>` — change the cron schedule',
    '`/settimezone timezone:<zone>` — change the timezone for schedules',
    '`/setstatus text:<text>` — change the bot custom status',
    '`/pause` — pause scheduled posts',
    '`/resume` — resume scheduled posts',
    '`/resetstats` — reset anonymous stats and error history',
    '`/resetsettings` — reset all settings to .env defaults',
    '`/diagnose` — check channel, schedule, timezone, and archive setup',
  ].join('\n'),
  [
    '**Woofies commands — Chat & testing**',
    '',
    '`/testpost` — check posting permissions and send a test card',
    '`/woof [message:<text>]` — say hi or privately chat with Woofies',
    '`/dmchatdel` — delete my messages in this DM (friend DMs only)',
  ].join('\n'),
];

/** Builds one help page with previous/next buttons. */
function buildHelpPage(pageIndex: number) {
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`help:${pageIndex - 1}`)
      .setLabel('<')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(pageIndex === 0),
    new ButtonBuilder()
      .setCustomId('help:page')
      .setLabel(`Page ${pageIndex + 1} of ${HELP_PAGES.length}`)
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(true),
    new ButtonBuilder()
      .setCustomId(`help:${pageIndex + 1}`)
      .setLabel('>')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(pageIndex === HELP_PAGES.length - 1)
  );

  return {
    content: HELP_PAGES[pageIndex],
    components: [row],
  };
}

/** Handles the "<" and ">" buttons on a /help message. */
export async function handleHelpButton(
  interaction: ButtonInteraction
): Promise<void> {
  const match = /^help:(\d+)$/.exec(interaction.customId);

  if (!match) {
    return;
  }

  // Only the person who ran /help can change its page.
  const ownerId = interaction.message.interactionMetadata?.user.id;
  if (ownerId && ownerId !== interaction.user.id) {
    await interaction.reply({
      content: 'Only the person who used `/help` can change pages.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const pageIndex = Number(match[1]);

  if (pageIndex < 0 || pageIndex >= HELP_PAGES.length) {
    await interaction.reply({
      content: 'That help page no longer exists. Use `/help` again.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.update(buildHelpPage(pageIndex));
}

/**
 * /help
 * Lists every command, or shows details for one command.
 */
export const helpCommand = {
  data: new SlashCommandBuilder()
    .setName('help')
    .setDescription('List all Woofies commands')
    .setIntegrationTypes(
      ApplicationIntegrationType.GuildInstall,
      ApplicationIntegrationType.UserInstall
    )
    .setContexts(
      InteractionContextType.Guild,
      InteractionContextType.BotDM,
      InteractionContextType.PrivateChannel
    )
    .addStringOption((option) =>
      option
        .setName('command')
        .setDescription('Show details for one command, e.g. randompost')
        .setRequired(false)
    ),

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    const requested = interaction.options
      .getString('command')
      ?.trim()
      .replace(/^\//, '')
      .toLowerCase();

    if (requested) {
      const command = commandMap.get(requested);

      if (!command) {
        await interaction.reply(
          `Unknown command \`/${requested}\`. Use \`/help\` to see every command.`
        );
        return;
      }

      const json = command.data.toJSON();
      await interaction.reply(
        [
          `**/${json.name}**`,
          json.description,
          '',
          commandDetails[json.name] ?? `\`/${json.name}\``,
        ].join('\n')
      );
      return;
    }

    await interaction.reply(buildHelpPage(0));
  },
};
