# Woofies

A Discord bot that posts random Reddit image posts to a channel on a schedule
(by default: 4 times a day, every 6 hours).

Built with TypeScript, [discord.js v14](https://discord.js.org/), and
[node-cron](https://www.npmjs.com/package/node-cron). No Reddit API key needed:
posts come from the free [Arctic Shift](https://arctic-shift.photon-reddit.com)
Reddit archive API.

## How it works

```
Bot starts
  └─ logs in to Discord
       ├─ registers slash commands (/ping, /post, /randompost, /subreddits)
       └─ starts the cron scheduler
            └─ every 6 hours:
                 1. pick a random subreddit from SUBREDDITS
                 2. download its latest 100 posts from the Arctic Shift API
                 3. keep only posts with 100+ upvotes, an image/GIF/video,
                    and not already posted; pick a random upvote tier
                    (10000, 7500, 5000, 2500, or 1000) and fall back to
                    100+ if no post fits that tier
                 4. pick one at random, build a Components V2 card (plus the
                    GIF/video file for GIF and video posts), and send it to
                    DISCORD_CHANNEL_ID
```

You can also trigger a post by hand with the `/post` command at any time.

## Project structure

```
src/
├── index.ts                      # Entry point: starts the bot
├── config.ts                     # Reads .env and exports one config object
├── reddit.ts                     # Fetches recent posts from Arctic Shift, returns RedditPost
├── media.ts                      # Downloads GIFs/videos, shrinks GIFs and adds sound (optional ffmpeg)
├── poster.ts                     # Builds the Components V2 post card and sends it to a channel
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
    │   ├── randompost.ts         # /randompost <subreddit>   - post from any subreddit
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
   - `DISCORD_GUILD_ID`: your server ID. Commands are always registered globally
     (needed for DMs; can take up to an hour to appear). Setting this also
     registers them instantly in that server for testing.

3. **Run it**

   ```bash
   npm run dev        # development (auto-restarts on file changes)
   npm run build && npm start   # compiled version
   ```

   Type `/ping` in Discord to check that it's online, and `/post` to test a post.
   Use `/randompost subreddit:<name>` to post from any subreddit on the spot.

## Slash commands

All commands work in server channels and in the bot's **direct messages**.

| Command | What it does |
| --- | --- |
| `/ping` | Shows the bot's latency (online check) |
| `/post` | Sends a random post from a configured subreddit into the current channel or DM |
| `/randompost subreddit:<name>` | Sends a random post from **any** subreddit, e.g. `r/aww` or `r/antimeme`. Accepts `name` or `r/name`. Picks a random upvote tier from 10000 down to 1000, falling back to 100+ if no post fits. |
| `/subreddits` | Lists the subreddits from `SUBREDDITS` |

## Install to your account (user install)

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

## Direct messages

`/post` and `/randompost` work in:
- the bot's DM (click the bot → **Message**), and
- any DM or group DM where you have the app installed to your account.

If the bot DM says you can't message it, enable **User Settings → Privacy &
Safety → Allow direct messages from server members**, and make sure the app
is installed either to your server or to your account.

Note: global commands can take up to an hour to appear after changes (Discord
limitation). Server copies appear instantly when `DISCORD_GUILD_ID` is set.
Scheduled posts from `POST_CRON` still go to `DISCORD_CHANNEL_ID`, not to DMs.

## Configuration (`.env`)

| Variable              | Required | Description                                                        |
| --------------------- | -------- | ------------------------------------------------------------------ |
| `DISCORD_TOKEN`       | yes      | Bot token                                                          |
| `DISCORD_CHANNEL_ID`  | yes      | Channel where scheduled posts are sent                             |
| `DISCORD_GUILD_ID`    | no       | Server ID for instant command registration (dev only)              |
| `SUBREDDITS`          | no       | Comma-separated list, e.g. `antimeme,memes,meirl`                  |
| `POST_CRON`           | no       | Cron schedule, default `0 */6 * * *` (every 6 hours)               |

Cron examples (test them at https://crontab.guru):

- `0 */6 * * *` -> every 6 hours (4 posts/day)
- `0 9,13,17,21 * * *` -> 4 fixed times per day
- `0 12 * * *` -> once a day at noon

## Images, GIFs, and videos

Posts use Discord's **Components V2** cards (a container with the Reddit-orange
stripe and a media gallery) instead of a normal embed. Normal embeds cannot play
videos, so a media gallery is what lets GIFs and videos run right inside the card.

- **Images** are shown in the card's media gallery.
- **GIFs** are downloaded and attached to the message, so Discord animates them
  reliably (remote GIF links often stay still). GIFs bigger than 8 MB are shrunk
  with `ffmpeg` first. If the GIF file is missing (404), slow, or still too big,
  the card uses Reddit's static preview picture so it never shows a broken media
  link.
- **Videos** (Reddit's `v.redd.it` posts) are downloaded and attached as an MP4,
  so Discord plays them right inside the card. Reddit keeps video sound in a
  separate file, so the bot also downloads the audio and joins it using `ffmpeg`
  when ffmpeg is installed on the machine running the bot. Without ffmpeg the
  video is still sent, just silent.
- Attachments are limited to **8 MB** (Discord's normal upload limit is 10 MB).
  If a GIF is still too big after shrinking, or a video is bigger than 8 MB, the
  card falls back to the preview image, with the title still linking to Reddit.

Install ffmpeg for sound and GIF shrinking:

```bash
# Debian/Ubuntu
sudo apt install ffmpeg
# macOS
brew install ffmpeg
```

## Logging and privacy

The bot keeps console output minimal:

- Normal activity is **not** logged (no usernames, server/channel IDs, post
  links, or subreddit names).
- When someone runs a command, the only line printed is an anonymous
  `someone used "/post"!` (the command name, nothing else).
- Only errors are logged, with generic messages that never include subreddit
  names.

## Why Arctic Shift instead of the Reddit API?

Reddit now blocks most unauthenticated requests with `403`, and it has stopped
issuing new API apps to many accounts (`Max clients have been reached`).
Arctic Shift is a free public archive of Reddit posts with no API key, so the
bot downloads the latest posts from a subreddit and picks one at random.

Things to know:

- Posts usually appear in the archive within minutes, but scores can lag.
- Very new subreddits or private/banned subreddits may return nothing.
- Only posts with an image, GIF, or video, at least 100 upvotes, and not sent
  recently can be posted. Each search picks a random upvote tier from `10000`,
  `7500`, `5000`, `2500`, or `1000`; if no post fits that tier, it falls back
  to 100+ posts. That means small or very new subreddits may return nothing;
  the tiers and fallback are `UPVOTE_TIERS` and `MIN_UPVOTES` in
  `src/reddit.ts` if you want to change them.
- If the archive is down, the bot retries 3 times and logs an error; the next
  scheduled run will try again.

## Possible next steps

- Save the "already posted" IDs to a file or database (right now they reset on restart)
- Add `/subreddits add` / `remove` (needs a place to store the list, e.g. JSON file)
- Keep subreddit names in a config file instead of `.env`
- Support Reddit gallery posts (currently only single image/GIF/video posts)
- Persistent scheduler (right now, if the bot restarts, the next cron tick may be delayed)
