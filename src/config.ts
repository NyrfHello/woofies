import 'dotenv/config';

/**
 * Reads a required environment variable.
 * If it is missing, the bot stops immediately with a clear error message.
 */
function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value || value.trim() === '') {
    throw new Error(
      `Missing required environment variable "${name}". ` +
        'Copy .env.example to .env and fill it in.'
    );
  }
  return value.trim();
}

/**
 * Turns "antimeme, memes, meirl" into ["antimeme", "memes", "meirl"].
 * Falls back to the default list when the variable is empty.
 */
function parseSubreddits(value: string | undefined): string[] {
  const fallback = ['antimeme', 'memes', 'wholesomememes', 'meirl', 'dankmemes'];

  if (!value || value.trim() === '') {
    return fallback;
  }

  const list = value
    .split(',')
    .map((name) => name.trim().replace(/^r\//i, '')) // allow "r/memes" too
    .filter((name) => name.length > 0);

  return list.length > 0 ? list : fallback;
}

/** Picks a valid IANA timezone from TIMEZONE, or the system timezone. */
function parseTimezone(value: string | undefined): string {
  const system = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const candidate = value?.trim();

  if (!candidate) {
    return system;
  }

  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate });
    return candidate;
  } catch {
    return system;
  }
}

/**
 * All bot settings in one place.
 * Every other file imports this object instead of reading process.env directly.
 */
export const config = {
  token: requireEnv('DISCORD_TOKEN'),
  channelId: requireEnv('DISCORD_CHANNEL_ID'),
  subreddits: parseSubreddits(process.env.SUBREDDITS),
  postCron: process.env.POST_CRON?.trim() || '0 */6 * * *',
  timezone: parseTimezone(process.env.TIMEZONE),
  statusText:
    process.env.BOT_STATUS?.trim() || 'woofs at you cutely :3',
};
