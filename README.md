# Woofies

A Discord bot that posts random Reddit image posts to a channel on a schedule
(by default: 4 times a day, every 6 hours) and can chat with people using AI.

Built mostly with TypeScript and some plain JavaScript,
using [discord.js v14](https://discord.js.org/) and
[node-cron](https://www.npmjs.com/package/node-cron). No Reddit API key needed:
posts come from the free [Arctic Shift](https://arctic-shift.photon-reddit.com)
Reddit archive API.

## Quick install

No cloning needed just add Woofies directly:

- **User install** (works in your servers, DMs, and group DMs):
  [Add to my account](https://discord.com/oauth2/authorize?client_id=1583465692009726046&integration_type=1&scope=applications.commands)
- **Server install** (adds the bot to a server):
  [Invite to a server](https://discord.com/oauth2/authorize?client_id=1583465692009726046&scope=bot%20applications.commands&permissions=3072)

## Quick start

1. **Create a Discord bot**
   - Go to https://discord.com/developers/applications -> New Application -> Bot.
   - Copy the token.
   - Under "Installation" or the OAuth2 URL generator, give it the `bot` and
     `applications.commands` scopes and invite it to your server.
   - Make sure the bot has permission to send messages in your target channel.

2. **Install and configure**

   ```bash
   npm install
   cp .env.example .env
   # Edit .env: fill in DISCORD_TOKEN and DISCORD_CHANNEL_ID
   ```

   Node.js 22.13 or newer is required (for the optional persistent creator
   memory). The bot then starts on an idle custom status.

   - `DISCORD_CHANNEL_ID`: right-click a channel in Discord -> Copy Channel ID
     (enable Developer Mode in Discord settings to see this option).

3. **Run it**

   ```bash
   npm run dev        # development (auto-restarts on file changes)
   npm run build && npm start   # compiled version
   ```

   Type `/ping` in Discord to check that it's online, and `/post` to test a post.
   Use `/randompost subreddit:<name>` to post from any subreddit on the spot.
   Type `/help` to see every command.

## Core commands

| Command | What it does |
| --- | --- |
| `/post` | Sends a random post from a configured subreddit into the current channel or DM |
| `/randompost subreddit:<name>` | Sends a random post from **any** subreddit, e.g. `r/aww` or `r/antimeme` |
| `/r subreddit:<name>` | Short alias for `/randompost` |
| `/woof [message:<text>]` | Says hi, or asks Woofies a question (needs AI chat configured) |
| `/help [command:<name>]` | Lists all commands or shows detailed usage for one command |

<details>
<summary>All slash commands</summary>

All commands work in server channels, the bot's **direct messages**, and
group DMs (with a user install). Use `/help` in Discord for a quick overview.
Info commands (`/ping`, `/version`, `/uptime`, `/health`, `/nextpost`,
`/subreddits`, `/subredditinfo`, `/about`, `/sources`, `/changelog`, `/invite`,
`/status`, `/logs`, `/errors`, `/commandstats`, `/poststats`, `/lastpost`,
`/help`, `/feedback`) reply publicly so everyone in the channel or chat can see
them. `/preview` and settings replies stay
ephemeral (only the person using the command sees them). Settings commands are
limited to server admins (members with **Manage Server**) in a server, and the
bot's own DM. Other DMs and group DMs cannot change bot settings. `/creatorconf`
is limited to the configured creator and works wherever the app is available.

| Command | What it does |
| --- | --- |
| `/ping` | Shows the bot's latency (online check) |
| `/version` | Shows the bot version |
| `/uptime` | Shows how long the bot has been online |
| `/health` | Checks Discord latency, scheduler state, archive API reachability, and recent errors |
| `/nextpost` | Shows the next 3 scheduled post times and target channel |
| `/subredditinfo subreddit:<name>` | Checks recent posts from a subreddit and whether it has usable still-image posts |
| `/lastpost` | Shows the latest post sent in this chat, or globally if this chat has none (in-memory, resets on restart) |
| `/changelog` | Shows recent Woofies updates |
| `/invite` | Shows links to add Woofies to your account or a server |
| `/post` | Sends a random post from a configured subreddit into the current channel or DM |
| `/randompost subreddit:<name>` | Sends a random post from **any** subreddit, e.g. `r/aww` or `r/antimeme`. Accepts `name` or `r/name`. Picks randomly from up to 1000 recent posts, no upvote minimum. |
| `/r subreddit:<name>` | Short alias for `/randompost`; works exactly the same |
| `/randomfrom subreddit:<name>` | Same as `/randompost` and `/r` |
| `/searchpost subreddit:<name> keyword:<text>` | Sends a random still-image post whose title contains the keyword |
| `/postfrom subreddit:<one> subreddit2:<two> ...` | Picks a random post from up to 5 subreddits you choose |
| `/shuffle` | Sends another random post from the same subreddit as the last post in this chat |
| `/postid id:<id>` | Sends a specific still-image post by its Reddit ID, e.g. `1yc78t8` |
| `/preview subreddit:<name>` | Shows a candidate post in an ephemeral reply without posting it |
| `/subreddits` | Lists the current subreddit pool |
| `/help [command:<name>]` | Lists all commands with `<` / `>` page buttons, or shows detailed usage for one command |
| `/about` | Short description of the bot |
| `/sources` | Explains the Arctic Shift data source and how posts are picked |
| `/feedback` | Provides a link to the GitHub issues page |
| `/status` | Shows the current schedule, channel, subreddit pool, pause state, sent/failed counts, and the latest error message |
| `/logs` | Shows anonymous usage stats: server count, total commands used, `/r` and `/randompost` counts, per-command counts, posts sent, failed fetches, and the latest error |
| `/errors` | Shows the newest generic error messages with timestamps (no names, links, or IDs) |
| `/commandstats command:<name>` | Shows how many times one command has been used |
| `/poststats` | Shows posts sent, failed post fetches, success rate, and stats start date |
| `/addsubreddit subreddit:<name>` | Adds a subreddit to the pool used by `/post` and scheduled posts |
| `/removesubreddit subreddit:<name>` | Removes a subreddit from the pool (keeps at least one) |
| `/setchannel channel:<#channel>` | Chooses where scheduled posts are sent (checks bot permissions) |
| `/setschedule cron:<expression>` | Changes the cron schedule, e.g. `0 */12 * * *` |
| `/settimezone timezone:<zone>` | Admin-only: changes the timezone used by scheduled posts, e.g. `UTC` or `Europe/London` |
| `/setstatus text:<text>` | Admin-only: changes the custom status shown under the bot's name |
| `/pause` | Pauses scheduled posts; manual commands still work |
| `/resume` | Resumes scheduled posts |
| `/resetstats` | Admin-only: resets anonymous counters and error history |
| `/resetsettings` | Admin-only: resets all saved settings back to the `.env` defaults |
| `/diagnose` | Admin-only: checks the scheduled channel, cron, timezone, archive API, and last error |
| `/creatorconf [enabled:<true\|false>]` | Creator-only: enables, disables, or toggles random creator DM check-ins (omit `enabled` to toggle) |
| `/testpost` | Checks channel permissions and sends a test card (server admins only when used in a server) |
| `/woof [message:<text>]` | Says hi, or asks Woofies a question with the message option (replies publicly and needs AI chat configured) |

</details>

<details>
<summary>User install & direct messages</summary>

### Install to your account (user install)

So the app is available everywhere — in your server, the bot's DM, and any
other DM or group DM — enable **User Install** and add it to your account:

1. In the Developer Portal, open your app → **Installation**
2. Under **Installation Contexts**, tick both **User Install** and **Guild Install** → **Save Changes**
3. In Discord, use the **Install Link** shown on that page (or this URL with
   your app's Application ID):
   `https://discord.com/oauth2/authorize?client_id=YOUR_APP_ID&integration_type=1&scope=applications.commands`
4. Choose **Add to my apps**
5. Restart the bot so it re-registers the commands with the new settings

The app then appears in your apps list and works without being added to each
server. Replies are sent through the interaction, so commands also work in
servers where only you have the app installed (you may not have permission to
send messages there if you can't normally).

### Direct messages

`/post` and `/randompost` work in:
- the bot's DM (click the bot → **Message**), and
- any DM or group DM where you have the app installed to your account.

If the bot DM says you can't message it, enable **User Settings → Privacy &
Safety → Allow direct messages from server members**, and make sure the app
is installed either to your server or to your account.

Note: global commands can take up to an hour to appear after changes (Discord
limitation). Scheduled posts still go to the configured channel (from
`DISCORD_CHANNEL_ID` or `/setchannel`), not to DMs.

</details>

<details>
<summary>AI chat</summary>

AI chat is disabled by default. To enable it, add an API key and model in
`.env`, set `AI_ENABLED=true`, and enable **Message Content Intent** in the
Discord Developer Portal. The bot listens for direct mentions in servers and
group DMs, and replies to every message in a one-to-one DM. It ignores bot,
webhook, and system messages, empty messages, and mature channels. Replies to
a message include the referenced message as context. Other chats use a short
in-memory conversation history that expires after 30 minutes; the optional
creator-only persistent memory is described below. The `/woof message:<text>`
slash command also uses the same AI chat.

Gemini is the default provider. OpenRouter and Groq can be selected with
`AI_PROVIDER`. The bot calls only the one provider configured in `.env`, and
optionally rotates through extra keys listed in `AI_FALLBACK_API_KEYS` when a
key fails with `401`/`403`, `429`, `5xx`, or a timeout. It makes up to 4
provider attempts with a short delay between retryable failures. Provider
model availability and free quotas change, so use a currently available model
ID from the selected service. Triggering messages and recent
conversation context are sent to that third-party AI provider. Woofies removes
links and Discord mention markup first, and does not include account names,
server names, or IDs. Provider data handling depends on the provider and model;
check its current privacy and free-tier terms before enabling AI chat publicly.
The bot does not log chat text. By default it keeps no chat transcript on disk;
when creator memory is enabled, only the creator's 1:1 DM memory is saved
locally as described below.

AI chat limits are three requests per user per minute, an eight-second
per-user/channel cooldown, at most two simultaneous requests, and a 20-second
provider timeout per attempt. Replies are split into up to four short Discord
messages with a natural typing delay. Failed requests are counted anonymously
and do not interrupt scheduled posts or commands.

Set `BOT_CREATOR_ID` to a Discord user ID to give that account a little extra
puppy-like playfulness in one-to-one DMs with Woofies. The ID is checked locally
and is not included in requests to the AI provider or saved in the memory
database. In that creator DM, Woofies pauses 5–10 seconds before starting to
type for a more natural pace. The creator-only affectionate/teasing personality
and partner nicknames are restricted to that 1:1 DM; public channels, group DMs, and
other users' DMs get the normal friendly Woofies voice and never see creator
memory. Good-morning and goodnight phrases ("good morning", "good night", and
"sweet dreams") are always written in English, and a goodnight reply includes
"i love you".

In the creator DM, Woofies also waits until the creator seems finished before
replying. Messages are combined for 5 seconds after the latest message or
typing activity (typing activity holds for about 10 seconds). If several
messages arrive in a row, they are treated as one turn and answered together
once the creator stops. Typing detection uses Discord's non-privileged Direct
Message Typing intent; the message debounce still works if typing events are
not delivered.

### Creator-only persistent memory

When AI chat is enabled, `BOT_CREATOR_ID` is set, and
`CREATOR_MEMORY_ENABLED=true`, Woofies keeps persistent memory **only** for 1:1
DMs with that creator account. Other users, group DMs, and server channels keep
the short in-memory history and never read or write this store.

- Stored locally in `data/creator-memory/memory.db` as plaintext SQLite with
  `0600` file permissions. `data/` is ignored by git. It needs a persistent
  disk/volume on the host to survive redeploys. This uses Node's built-in
  `node:sqlite` module (Node 22.13 or newer) and may print an
  `ExperimentalWarning` at startup.
- Capped at `CREATOR_MEMORY_MAX_MB` (default `1024`, or 1 GiB). When full, the
  oldest exchanges are pruned while a rolling summary keeps earlier context
  compact.
- Each reply receives the recent messages, keyword-matched older messages, and
  a compact rolling summary. That memory block is sent to the configured AI
  provider with the prompt; the full history is never sent at once. Generating
  the rolling summary also sends the new messages to the same provider.
- Only sanitized message text and assistant replies are saved. Chat text is
  never logged. If the database is unavailable, chat falls back to the normal
  short-term memory and the bot keeps running.

### Creator DM check-ins

When AI chat and `BOT_CREATOR_ID` are set, Woofies can proactively start a
private 1:1 DM conversation with the creator every 2–6 hours. If the creator
doesn't reply within 1–3 hours, she sends one short follow-up ("are you still
there?" style), then pauses check-ins until the creator replies. If the creator
sends a good-night message, all check-ins pause until the creator messages her
again.

- Off by default (`CREATOR_CHECKINS_ENABLED=false`). The creator can toggle it
  anytime with `/creatorconf` or `/creatorconf enabled:true|false`. Other users
  cannot use the command.
- Timings come from `CREATOR_CHECKINS_MIN_HOURS` (default `2`),
  `CREATOR_CHECKINS_MAX_HOURS` (default `6`),
  `CREATOR_CHECKINS_FOLLOWUP_MIN_HOURS` (default `1`), and
  `CREATOR_CHECKINS_FOLLOWUP_MAX_HOURS` (default `3`).
- Check-in messages use the same AI provider and creator personality/memory
  context as normal creator DMs. Sent messages are saved to creator memory
  (when enabled) as assistant messages.
- Scheduler state (timestamps and flags only, no message text or Discord IDs)
  is saved locally in `data/creator-checkins.json`, which is gitignored. The
  on/off toggle is saved in `data/settings.json`.
- Sending a DM still requires the bot and creator to share a server, or the
  creator has the app installed and DMs open.
- After changing commands, registering `/creatorconf` globally can take up to
  an hour to appear in Discord.

</details>

<details>
<summary>Configuration & environment variables</summary>

`.env` provides the starting defaults. Changes made with `/addsubreddit`,
`/removesubreddit`, `/setchannel`, `/setschedule`, `/settimezone`,
`/setstatus`, `/pause`, `/resume`, and `/creatorconf` are saved to
`data/settings.json` (ignored by git) and override those defaults. Delete
`data/settings.json` or use `/resetsettings` to go back to the `.env` values.

| Variable              | Required | Description                                                        |
| --------------------- | -------- | ------------------------------------------------------------------ |
| `DISCORD_TOKEN`       | yes      | Bot token                                                          |
| `DISCORD_CHANNEL_ID`  | yes      | Default channel where scheduled posts are sent                     |
| `SUBREDDITS`          | no       | Default comma-separated list, e.g. `antimeme,memes,meirl`          |
| `POST_CRON`           | no       | Default cron schedule, `0 */6 * * *` (every 6 hours)               |
| `TIMEZONE`            | no       | Default IANA timezone for cron and `/nextpost`, e.g. `UTC` (defaults to the system timezone) |
| `BOT_STATUS`          | no       | Custom status text under the bot's name; presence stays idle (default `woof woof at you cutely :3`) |
| `BOT_CREATOR_ID`       | no       | Discord user ID for the creator DM persona and optional persistent memory |
| `AI_ENABLED`          | no       | Enables AI chat; defaults to `false`                               |
| `AI_PROVIDER`         | no       | `gemini`, `openrouter`, or `groq` (default `gemini`)               |
| `AI_API_KEY`          | no       | API key for the selected AI provider                               |
| `AI_FALLBACK_API_KEYS` | no      | Comma-separated extra API keys tried in rotation on retryable failures |
| `AI_MODEL`            | no       | Model ID for the selected provider                                 |
| `AI_COOLDOWN_SECONDS` | no       | Per-user/channel cooldown (default `8`)                            |
| `AI_MAX_HISTORY`      | no       | Recent messages kept per conversation (default `8`)                |
| `AI_MAX_REPLY_CHARS`  | no       | Maximum reply length (default `1800`)                              |
| `CREATOR_MEMORY_ENABLED` | no    | Enables persistent creator-only DM memory; defaults to `false`     |
| `CREATOR_MEMORY_MAX_MB` | no     | Maximum creator memory size in MB (default `1024`)                |
| `CREATOR_CHECKINS_ENABLED` | no | Enables creator DM check-ins by default; defaults to `false` |
| `CREATOR_CHECKINS_MIN_HOURS` | no | Minimum hours between creator check-ins (default `2`) |
| `CREATOR_CHECKINS_MAX_HOURS` | no | Maximum hours between creator check-ins (default `6`) |
| `CREATOR_CHECKINS_FOLLOWUP_MIN_HOURS` | no | Minimum hours before one follow-up if unanswered (default `1`) |
| `CREATOR_CHECKINS_FOLLOWUP_MAX_HOURS` | no | Maximum hours before one follow-up if unanswered (default `3`) |

Cron examples (test them at https://crontab.guru):

- `0 */6 * * *` -> every 6 hours (4 posts/day)
- `0 9,13,17,21 * * *` -> 4 fixed times per day
- `0 12 * * *` -> once a day at noon

</details>

<details>
<summary>Project structure & development</summary>

```
src/
├── index.ts                      # Entry point: starts the bot
├── config.ts                     # Reads .env and exports default settings
├── version.ts                    # Bot version shown by /version
├── settings.ts                   # Live settings saved to data/settings.json
├── stats.ts                      # Anonymous usage counters saved to data/stats.json
├── reddit.ts                     # Fetches recent posts from Arctic Shift, returns RedditPost
├── poster.ts                     # Builds the Components V2 post card and sends it to a channel
├── scheduler.ts                  # Runs poster.ts on a cron schedule
├── creatorCheckins.ts            # Proactive creator 1:1 DM check-ins
├── ai/
│   ├── provider.ts               # AI provider calls, prompts, retries, fallback keys
│   ├── personality.ts            # Woofies' base personality and style rules
│   ├── memory.ts                 # Short-term in-memory conversation history
│   ├── response.ts               # Reply splitting and natural typing delays
│   ├── creatorChat.ts            # Creator-only memory prompt and check-in context
│   └── creatorMemory.ts          # Local SQLite persistent creator memory store
├── utils/
│   └── logger.ts                 # Tiny timestamped console logger
└── bot/
    ├── client.ts                 # Creates the Discord client, wires events
    ├── presence.ts               # Sets the bot idle custom status
    ├── registerCommands.ts       # Registers slash commands with Discord
    ├── commands/
    │   ├── index.ts              # List of all commands (add new ones here)
    │   ├── guards.ts             # Shared settings permission check
    │   ├── posts/                # Posting commands
    │   │   ├── post.ts           # /post
    │   │   ├── randompost.ts     # /randompost
    │   │   ├── randomfrom.ts     # /randomfrom
    │   │   ├── r.ts              # /r
    │   │   ├── searchpost.ts     # /searchpost
    │   │   ├── postfrom.ts       # /postfrom
    │   │   ├── shuffle.ts        # /shuffle
    │   │   ├── postid.ts         # /postid
    │   │   ├── preview.ts        # /preview
    │   │   └── lastpost.ts       # /lastpost
    │   ├── info/                 # Info and stats commands
    │   │   ├── ping.ts           # /ping
    │   │   ├── version.ts        # /version
    │   │   ├── uptime.ts         # /uptime
    │   │   ├── health.ts         # /health
    │   │   ├── nextpost.ts       # /nextpost
    │   │   ├── subreddits.ts     # /subreddits
    │   │   ├── subredditinfo.ts  # /subredditinfo
    │   │   ├── about.ts          # /about
    │   │   ├── sources.ts        # /sources
    │   │   ├── changelog.ts      # /changelog
    │   │   ├── invite.ts         # /invite
    │   │   ├── status.ts         # /status
    │   │   ├── logs.ts           # /logs
    │   │   ├── errors.ts         # /errors
    │   │   ├── commandstats.ts   # /commandstats
    │   │   ├── poststats.ts      # /poststats
    │   │   ├── help.ts           # /help
    │   │   └── feedback.ts       # /feedback
    │   ├── settings/             # Admin, creator, and settings commands (JavaScript)
    │   │   ├── addsubreddit.js   # /addsubreddit
    │   │   ├── removesubreddit.js # /removesubreddit
    │   │   ├── setchannel.js     # /setchannel
    │   │   ├── setschedule.js    # /setschedule
    │   │   ├── settimezone.js    # /settimezone
    │   │   ├── setstatus.js      # /setstatus
    │   │   ├── pause.js          # /pause
    │   │   ├── resume.js         # /resume
    │   │   ├── resetstats.js     # /resetstats
    │   │   ├── resetsettings.js  # /resetsettings
    │   │   ├── diagnose.js       # /diagnose
    │   │   └── creatorconf.js    # /creatorconf
    │   └── testing/              # Test and chat commands (JavaScript)
    │       ├── testpost.js       # /testpost
    │       └── woof.js           # /woof
    └── events/
        ├── interactionCreate.ts  # Finds and runs the command that was used
        └── messageCreate.ts      # Handles AI chat replies and creator typing debounce
```

The core bot and most commands are TypeScript (`.ts`). The settings and testing
commands are plain JavaScript (`.js`). Both types build together into `dist/`.

Rule of thumb for where to put code:

- Talking to Reddit -> `reddit.ts`
- Talking to Discord messages -> `poster.ts`
- Timing -> `scheduler.ts`
- Saved bot settings -> `settings.ts`
- AI provider calls and character rules -> `ai/provider.ts` and `ai/personality.ts`
- Creator DM memory and check-ins -> `ai/creatorChat.ts`, `ai/creatorMemory.ts`, and `creatorCheckins.ts`
- New slash command -> a new file in the matching folder under
  `bot/commands/` (`posts`, `info`, `settings`, or `testing`) and add it to
  `commands/index.ts`

</details>

<details>
<summary>How it works & images</summary>

### How it works

```
Bot starts
  └─ logs in to Discord
       ├─ sets the idle custom status (see /setstatus)
       ├─ registers slash commands (see /help in Discord)
       ├─ starts the cron scheduler
       │    └─ every 6 hours (or the saved cron schedule):
       │         1. pick a random subreddit from the configured list
       │         2. download up to 1000 recent posts (10 pages) from the
       │            Arctic Shift API
       │         3. keep only posts with a still image (JPG/PNG/WebP)
       │            that were not already posted; GIFs and videos are
       │            skipped
       │         4. pick one at random, check that its image link still
       │            works, and send it as a Components V2 image card
       └─ starts AI chat and creator DM check-ins when enabled
```

You can also trigger a post by hand with the `/post` command at any time.

### Images

Posts use Discord's **Components V2** cards: a container with the Reddit-orange
stripe and a media gallery showing the post's image.

- **Images** (JPG, PNG, or WebP) are shown directly in the card's media gallery.
- **GIFs and videos are skipped.** Only still images are posted right now, and
  the bot does not download or upload any attachments.
- Before posting, the bot checks that the image link still works. Dead links
  are skipped and another random post is tried, so the card does not show a
  broken image.

</details>

<details>
<summary>Why Arctic Shift instead of the Reddit API?</summary>

Reddit now blocks most unauthenticated requests with `403`, and it has stopped
issuing new API apps to many accounts (`Max clients have been reached`).
Arctic Shift is a free public archive of Reddit posts with no API key, so the
bot downloads the latest posts from a subreddit and picks one at random.

Things to know:

- Posts usually appear in the archive within minutes, but scores can lag.
- The bot looks through up to **1000 recent posts** per subreddit
  (`MAX_POSTS_TO_SEARCH` in `src/reddit.ts`) so random picks come from a much
  larger pool than just the newest 100.
- Very new subreddits or private/banned subreddits may return nothing.
- Only posts with a still image (JPG/PNG/WebP) and not sent recently can be
  posted. GIFs and videos are skipped. One is picked at random from the pool,
  regardless of upvote count. Very new subreddits or ones without many image
  posts may return nothing.
- If the archive is down, the bot retries 3 times and logs an error; the next
  scheduled run will try again.

</details>

<details>
<summary>Logging & privacy</summary>

The bot keeps console output minimal:

- Normal activity is **not** logged (no usernames, server/channel IDs, post
  links, or subreddit names).
- When someone runs a command, the only line printed is an anonymous
  `someone used "/post"!` (the command name, nothing else).
- Only errors are logged, with generic messages that never include subreddit
  names.
- Anonymous aggregate counters (command usage, post/sent/failure totals, and
  the last generic error text) are saved to `data/stats.json` and shown by
  `/logs` and `/status`. They contain no usernames, server IDs, channel IDs,
  or subreddit names.
- Creator-only memory (when enabled) is saved locally in
  `data/creator-memory/memory.db` as plaintext SQLite. It stores only the
  creator's 1:1 DM messages, assistant replies, and a summary; it is never
  logged and is not shared with other chats.
- Creator check-in schedule state is saved in `data/creator-checkins.json`
  (timestamps and flags only; no message text or Discord IDs). Proactive
  check-in messages are saved to creator memory when memory is enabled.

</details>

<details>
<summary>Possible next steps</summary>

- Save the "already posted" IDs to a file or database (right now they reset on restart)
- Make settings per-server (right now all servers share one global `data/settings.json`)
- Support Reddit gallery posts (currently only single image posts)
- Persistent scheduler (right now, if the bot restarts, the next cron tick may be delayed)

</details>
