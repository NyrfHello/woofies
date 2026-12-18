# Woofies

A Discord bot that posts random Reddit image posts to a channel on a schedule
(by default: 4 times a day, every 6 hours).

Built with TypeScript, [discord.js v14](https://discord.js.org/), and
[node-cron](https://www.npmjs.com/package/node-cron). No Reddit API key needed.

## How it works

```
Bot starts
  └─ logs in to Discord
       ├─ registers slash commands (/ping, /post, /subreddits)
       └─ starts the cron scheduler
            └─ every 6 hours:
                 1. pick a random subreddit from SUBREDDITS
                 2. fetch a random post from reddit.com/r/<name>/random.json
                 3. skip it if it's NSFW, has no image, or was already posted
                 4. build an embed card and send it to DISCORD_CHANNEL_ID
```

You can also trigger a post by hand with the `/post` command at any time.

## Project structure

```
src/
├── index.ts                      # Entry point: starts the bot
├── config.ts                     # Reads .env and exports one config object
├── reddit.ts                     # Fetches a random post from Reddit, returns RedditPost
├── poster.ts                     # Builds the embed card and sends it to a channel
├── scheduler.ts                  # Runs poster.ts on a cron schedule
├── utils/
│   └── logger.ts                 # Tiny timestamped console logger
└── bot/
    ├── client.ts                 # Creates the Discord client, wires events
    ├── registerCommands.ts       # Registers slash commands with Discord
    ├── commands/
    │   ├── index.ts              # List of all commands (add new ones here)
    │   ├── ping.ts               # /ping                     - health check
    │   ├── post.ts               # /post                     - send a post right now
    │   ├── randompost.ts         # /randompost <subreddit>   - post from any subreddit (NSFW too)
    │   └── subreddits.ts         # /subreddits               - show configured subreddits
    └── events/
        └── interactionCreate.ts  # Finds and runs the command that was used
```

Rule of thumb for where to put code:

- Talking to Reddit -> `reddit.ts`
- Talking to Discord messages -> `poster.ts`
- Timing -> `scheduler.ts`
- New slash command -> a new file in `bot/commands/` and add it to `commands/index.ts`

## Setup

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
   # Edit .env: fill in DISCORD_TOKEN, DISCORD_CHANNEL_ID and (optionally) DISCORD_GUILD_ID
   ```

   - `DISCORD_CHANNEL_ID`: right-click a channel in Discord -> Copy Channel ID
     (enable Developer Mode in Discord settings to see this option).
   - `DISCORD_GUILD_ID`: your server ID. Setting it makes slash commands appear
     instantly while developing. Leave it empty for global commands (can take
     up to an hour).

3. **Run it**

   ```bash
   npm run dev        # development (auto-restarts on file changes)
   npm run build && npm start   # compiled version
   ```

   Type `/ping` in Discord to check that it's online, and `/post` to test a post.
   Use `/randompost subreddit:<name>` to post from any subreddit on the spot.

## Slash commands

| Command | What it does |
| --- | --- |
| `/ping` | Shows the bot's latency (online check) |
| `/post` | Sends a random post from a configured subreddit into the current channel |
| `/randompost subreddit:<name>` | Sends a random post from **any** subreddit, e.g. `r/aww` or `r/antimeme`. Accepts `name` or `r/name`. NSFW-flagged posts are allowed in any channel (many memes like on `r/antimeme` are flagged NSFW even though they're just edited memes). |
| `/subreddits` | Lists the subreddits from `SUBREDDITS` |

NSFW note: the scheduled `POST_CRON` posts obey `ALLOW_NSFW` from `.env`
(default `false`). Set `ALLOW_NSFW=true` if you want scheduled posts to
include NSFW-flagged posts too.

## Configuration (`.env`)

| Variable              | Required | Description                                                        |
| --------------------- | -------- | ------------------------------------------------------------------ |
| `DISCORD_TOKEN`       | yes      | Bot token                                                          |
| `DISCORD_CHANNEL_ID`  | yes      | Channel where scheduled posts are sent                             |
| `DISCORD_GUILD_ID`    | no       | Server ID for instant command registration (dev only)              |
| `SUBREDDITS`          | no       | Comma-separated list, e.g. `antimeme,memes,meirl`                  |
| `POST_CRON`           | no       | Cron schedule, default `0 */6 * * *` (every 6 hours)               |
| `ALLOW_NSFW`          | no       | `true` to allow NSFW posts (default `false`)                       |

Cron examples (test them at https://crontab.guru):

- `0 */6 * * *` -> every 6 hours (4 posts/day)
- `0 9,13,17,21 * * *` -> 4 fixed times per day
- `0 12 * * *` -> once a day at noon

## Known limitation: Reddit 403 errors

Reddit's public `.json` endpoints sometimes return `403` for requests coming
from cloud/server IPs (home connections usually work fine). If the logs show
`Reddit responded with 403`, the next step is to switch `src/reddit.ts` to
Reddit's OAuth API (a free app at https://www.reddit.com/prefs/apps). Only
`fetchRandomFromSubreddit` needs to change.

## Possible next steps

- Save the "already posted" IDs to a file or database (right now they reset on restart)
- Add `/subreddits add` / `remove` (needs a place to store the list, e.g. JSON file)
- Keep subreddit names in a config file instead of `.env`
- Support video posts as links (currently only posts with an image/preview are posted)
- Persistent scheduler (right now, if the bot restarts, the next cron tick may be delayed)
