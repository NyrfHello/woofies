# Woofies

A Discord AI chat bot built with TypeScript (plus plain JavaScript for settings
and chat commands) and [discord.js v14](https://discord.js.org/).

> Reddit image posting and scheduled subreddit posts have been split out into a
> separate standalone bot (**Redgrep**).

## Quick install

Add Woofies directly without cloning:

- **User install** (works in your servers, DMs, and group DMs):
  [Add to my account](https://discord.com/oauth2/authorize?client_id=1583465692009726046&integration_type=1&scope=applications.commands)
- **Server install** (adds the bot to a server):
  [Invite to a server](https://discord.com/oauth2/authorize?client_id=1583465692009726046&scope=bot%20applications.commands&permissions=3072)

## Quick start

1. **Create a Discord bot**
   - Go to https://discord.com/developers/applications -> New Application -> Bot.
   - Copy the bot token.
   - Enable **Message Content Intent** if you want AI chat in server mentions
     and DMs.
   - Under **Installation** or OAuth2 URL Generator, add the `bot` and
     `applications.commands` scopes and invite it to your server.

2. **Install and configure**

   ```bash
   npm install
   cp .env.example .env
   # Edit .env: fill in DISCORD_TOKEN (and AI_* settings to enable chat)
   ```

   Node.js **22.13 or newer** is required (for the built-in `node:sqlite` module
   used by optional creator-only persistent memory).

3. **Run it**

   ```bash
   npm run dev                  # development (auto-restarts on file changes)
   npm run build && npm start   # compiled production build
   ```

   Run `/ping` in Discord to confirm the bot is online, and `/help` to browse
   commands.

## Commands

All commands work in server channels, the bot's DM, and group DMs (with a user
install). Info commands reply publicly. Settings replies stay ephemeral and are
restricted to members with **Manage Server** inside servers (or allowed inside
the bot's own DM). `/creatorconf` is restricted to `BOT_CREATOR_ID`.

| Command | What it does |
| --- | --- |
| `/ping` | Checks Discord latency (online check) |
| `/version` | Shows the bot version |
| `/uptime` | Shows how long the bot process has been online |
| `/health` | Checks Discord connection, AI chat config, check-in state, and recent errors |
| `/about` | Short description of Woofies |
| `/changelog` | Shows recent Woofies updates |
| `/invite` | Shows links to add Woofies to your account or a server |
| `/status` | Shows AI chat config, check-in state, custom status, and recent errors |
| `/logs` | Shows anonymous usage stats, server count, AI totals, and recent errors |
| `/errors` | Shows the newest generic error messages with timestamps |
| `/commandstats command:<name>` | Shows how many times one command has been used |
| `/help [command:<name>]` | Lists commands with page buttons, or shows details for one command |
| `/feedback` | Shows where to report bugs or suggest ideas |
| `/setstatus text:<text>` | Admin-only: changes the custom status text shown under the bot's name |
| `/resetstats` | Admin-only: clears anonymous counters and error history |
| `/resetsettings` | Admin-only: resets saved settings back to `.env` defaults |
| `/creatorconf [enabled:<true\|false>]` | Creator-only: enables, disables, or toggles proactive creator DM check-ins |
| `/woof [message:<text>]` | Says hi, or chats with the AI when `message` is provided |

<details>
<summary>AI chat & providers</summary>

AI chat is disabled by default. To enable it, set `AI_ENABLED=true`,
`AI_API_KEY`, and `AI_MODEL` in `.env`, and enable **Message Content Intent** in
the Discord Developer Portal.

- Triggers on direct mentions in servers and group DMs, every message in 1:1
  DMs, and `/woof message:<text>`.
- Ignores bot, webhook, system, and empty messages, as well as NSFW channels.
- Supports **Gemini** (default), **OpenRouter**, and **Groq** via
  `AI_PROVIDER`. Extra keys in `AI_FALLBACK_API_KEYS` rotate automatically on
  `401`/`403`, `429`, `5xx`, or timeouts (up to 4 total attempts, 20s timeout
  per attempt).
- For `gemini-2.5-flash` / `gemini-2.5-flash-lite`, `callGemini()` explicitly
  sends `thinkingConfig: { thinkingBudget: 0 }` so thinking stays off for fast,
  untruncated replies.
- Strips links and Discord mention markup before sending text to the provider.
  Standard rate limits: 3 requests/user/minute, `AI_COOLDOWN_SECONDS` cooldown,
  at most 2 concurrent requests.
- Non-creator conversations use short-term in-memory history that expires after
  30 minutes and always keep the platonic **Woofies** Discord bot persona.
  Public chats never claim to be human and never read or leak creator-only
  state.

</details>

<details>
<summary>Creator-only 1:1 DM features</summary>

When `BOT_CREATOR_ID` is configured, 1:1 DMs with that account get a dedicated
private experience (completely isolated from public channels, group DMs, other
users' DMs, and `/woof` outside creator DM):

- **Dedicated creator persona:** Uses a separate creator-only identity prompt
  + creator DM guidelines instead of the public Woofies bot prompt, with
  English-only `"good morning"`, `"good night"`, and `"i love you"` rules,
  short natural Indonesian texting style, and a partner-nickname cooldown guard.
- **Persistent memory (`CREATOR_MEMORY_ENABLED=true`):** Stored locally in
  `data/creator-memory/memory.db` (`0600`, gitignored) using `node:sqlite` +
  FTS5 keyword search and a rolling background summary, capped at
  `CREATOR_MEMORY_MAX_MB`. Includes WIB time context and elapsed time since the
  previous creator message (`[Waktu: ... | Chat terakhir: ...]`).
- **Mood cycle (`data/creator-mood.json`):** 5 states (`santai`, `clingy`,
  `playful`, `mager`, `ngambek_tipis`) lasting 3–5 hours, weighted by WIB hour
  and silence duration (`>= 4h` during active hours), avoiding stiff repeats,
  and auto-softening `ngambek_tipis` -> `clingy` on sweet/apologetic messages.
- **Daily WIB schedule & events (`src/ai/schedule.ts`):**
  - `sleep` (`23:00–06:00 WIB` daily): 70% chance to sleep through non-urgent
    DMs and defer them in `data/creator-pending-sleep.json` until
    `06:00–06:30 WIB` (with a gentle morning apology hint); 30% chance to reply
    after 2–8 minutes in a short sleepy tone. Urgent, emotional, or technical
    messages bypass delays and pull deferred messages forward immediately.
  - `busy` (Mon–Fri `09:00–12:00` & `13:00–17:00 WIB`, weekends `free`): 1–5
    minute reply delay (no typing indicator while waiting) and briefer replies.
  - Tracks daily phases (`tidur`, `sibuk`, `transisi`, `santai`, `larut`) and a
    deterministic daily event per WIB date.
- **Reaction-only replies (DM messages only):** On closing/last-chat messages
  (such as `"i love you more"` after `"i love you too"` or follow-up
  `"good night"`), the model may reply with `[REACT:<emoji>]` from
  `ALLOWED_REACTION_EMOJIS` in `src/ai/response.ts` without sending text or a
  typing indicator. Disabled for `ngambek_tipis`, questions, urgent/technical
  messages, long silence (`>= 2h`), first `good night`, and back-to-back
  reactions.
- **Message debounce & typing hold:** Combines consecutive creator messages for
  5 seconds after the last message (holding up to 10 seconds while typing).
- **Proactive check-ins (`data/creator-checkins.json`):** Optional random DM
  check-ins with one follow-up if unanswered, toggled via `/creatorconf`. Paused
  automatically during `sleep` (`23:00–06:00 WIB`) or after good-night /
  focus-mode messages. Check-in intervals double (`2x`) during `busy` hours,
  with afternoon-deferred check-ins releasing randomly between `17:00–17:40 WIB`
  when minimum spacing has elapsed.
- **Slash command `/woof`:** Applies creator persona, memory, time context,
  mood, and schedule prompt hints in creator DM, without long sleep/busy delays
  or reaction-only mode (to stay within Discord's interaction token limits).

</details>

<details>
<summary>Presence status</summary>

`src/bot/presence.ts` keeps the custom status text from `settings.statusText`
(editable with `/setstatus`), while automatically updating the Discord status
dot every 15 minutes based on the WIB schedule (`online` when `santai`, `idle`
when `transisi`/`larut`/`sibuk`, `invisible` when `tidur`). Note that Discord
presence is global per bot account, and Discord hides custom status text while
`invisible`.

</details>

<details>
<summary>Configuration & environment variables</summary>

`.env` provides starting defaults. Changes from `/setstatus` and `/creatorconf`
are saved to `data/settings.json` (gitignored) and override `.env`. Use
`/resetsettings` or delete `data/settings.json` to restore defaults.

| Variable | Required | Description |
| --- | --- | --- |
| `DISCORD_TOKEN` | yes | Discord bot token |
| `BOT_STATUS` | no | Custom status text under the bot's name |
| `BOT_CREATOR_ID` | no | Discord user ID for creator-only 1:1 DM features |
| `AI_ENABLED` | no | Enables AI chat (`false` by default) |
| `AI_PROVIDER` | no | `gemini`, `openrouter`, or `groq` (default `gemini`) |
| `AI_API_KEY` | no | Primary API key for the configured AI provider |
| `AI_FALLBACK_API_KEYS` | no | Comma-separated backup keys rotated on retryable errors |
| `AI_MODEL` | no | Model ID for the configured provider |
| `AI_COOLDOWN_SECONDS` | no | Per-user/channel cooldown (default `8`) |
| `AI_MAX_HISTORY` | no | Short-term history length per chat (default `8`) |
| `AI_MAX_REPLY_CHARS` | no | Maximum reply length (default `1800`) |
| `CREATOR_MEMORY_ENABLED` | no | Enables persistent SQLite creator DM memory (default `false`) |
| `CREATOR_MEMORY_MAX_MB` | no | Creator SQLite memory size cap in MB (default `1024`) |
| `CREATOR_CHECKINS_ENABLED` | no | Default toggle for creator DM check-ins (default `false`) |
| `CREATOR_CHECKINS_MIN_HOURS` | no | Minimum hours between check-ins (default `2`) |
| `CREATOR_CHECKINS_MAX_HOURS` | no | Maximum hours between check-ins (default `6`) |
| `CREATOR_CHECKINS_FOLLOWUP_MIN_HOURS` | no | Minimum hours before one unanswered follow-up (default `1`) |
| `CREATOR_CHECKINS_FOLLOWUP_MAX_HOURS` | no | Maximum hours before one unanswered follow-up (default `3`) |

</details>

<details>
<summary>Project structure</summary>

```
src/
├── index.ts                      # Entry point and clean shutdown hooks
├── config.ts                     # Reads .env and exports typed defaults
├── version.ts                    # Bot version shown by /version
├── settings.ts                   # Saved settings (data/settings.json)
├── stats.ts                      # Anonymous aggregate counters (data/stats.json)
├── creatorCheckins.ts            # Creator-only proactive DM check-in scheduler
├── ai/
│   ├── provider.ts               # Gemini / OpenRouter / Groq client and prompts
│   ├── personality.ts            # Public Woofies prompt & creator-only DM prompt
│   ├── memory.ts                 # Short-term in-memory chat history
│   ├── creatorChat.ts            # Creator memory prompt, summary, and WIB time note
│   ├── creatorMemory.ts          # Local SQLite FTS5 store (data/creator-memory/memory.db)
│   ├── mood.ts                   # 5-state WIB mood cycle (data/creator-mood.json)
│   ├── schedule.ts               # WIB daily schedule, events, delays, urgent bypass
│   ├── sleepQueue.ts             # Deferred overnight replies (data/creator-pending-sleep.json)
│   └── response.ts               # Bubble splitting, typing delays, reaction-only parser
├── utils/
│   ├── atomicWrite.ts            # Crash-safe atomic file writes
│   └── logger.ts                 # Timestamped console logger
└── bot/
    ├── client.ts                 # Discord client setup and startup wiring
    ├── presence.ts               # Static custom status text + scheduled dot sync
    ├── registerCommands.ts       # Registers global slash commands
    ├── events/
    │   ├── interactionCreate.ts  # Slash command and /help button router
    │   └── messageCreate.ts      # AI chat, creator debounce, sleep defer, reactions
    └── commands/
        ├── index.ts              # Registered command list
        ├── guards.ts             # Shared admin/DM settings guard
        ├── info/                 # ping, version, uptime, health, about, changelog,
        │                         # invite, status, logs, errors, commandstats, help, feedback
        ├── settings/             # setstatus, resetstats, resetsettings, creatorconf
        └── testing/              # woof
```

</details>

<details>
<summary>Logging & privacy</summary>

- Normal activity is **not** logged (no usernames, server/channel IDs, or chat
  transcripts). Command invocations log only `someone used "/<name>"!`.
- Anonymous aggregate counters and generic error messages are saved to
  `data/stats.json` (gitignored) and shown by `/logs`, `/status`, and `/errors`.
- Creator-only local state lives strictly under `data/` (gitignored):
  - `data/creator-memory/memory.db` (plaintext SQLite, `0600`)
  - `data/creator-mood.json`
  - `data/creator-checkins.json`
  - `data/creator-pending-sleep.json`
- Messages sent to AI chat are forwarded (with links and mention markup stripped)
  to the single AI provider configured in `.env`. Check your provider's privacy
  and free-tier terms before enabling AI chat publicly.

</details>
