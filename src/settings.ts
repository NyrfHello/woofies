import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { logger } from './utils/logger.js';

/**
 * Bot settings that can be changed from Discord with slash commands.
 * They start from the defaults in .env, then any saved changes are loaded
 * from data/settings.json.
 */
export interface Settings {
  subreddits: string[];
  channelId: string;
  postCron: string;
  paused: boolean;
  timezone: string;
  statusText: string;
  creatorCheckinsEnabled: boolean;
}

const SETTINGS_FILE = path.join(process.cwd(), 'data', 'settings.json');

/** Returns the canonical IANA timezone name, or null if it is invalid. */
export function normalizeTimezone(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: trimmed })
      .resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

/** Checks that a value from the settings file is a non-empty list of strings. */
function isStringList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => typeof item === 'string' && item.trim() !== '')
  );
}

/** Reads saved settings if the file exists, otherwise returns an empty object. */
function readSavedSettings(): Partial<Settings> {
  try {
    if (!fs.existsSync(SETTINGS_FILE)) {
      return {};
    }

    const parsed: unknown = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));

    if (!parsed || typeof parsed !== 'object') {
      return {};
    }

    return parsed as Partial<Settings>;
  } catch (error) {
    logger.error('Could not read saved settings; using .env defaults', error);
    return {};
  }
}

const saved = readSavedSettings();

/** The live settings used by the bot. Edit through the commands, not by hand. */
export const settings: Settings = {
  subreddits: isStringList(saved.subreddits)
    ? saved.subreddits
    : config.subreddits,
  channelId:
    typeof saved.channelId === 'string' && saved.channelId.trim() !== ''
      ? saved.channelId.trim()
      : config.channelId,
  postCron:
    typeof saved.postCron === 'string' && saved.postCron.trim() !== ''
      ? saved.postCron.trim()
      : config.postCron,
  paused: saved.paused === true,
  timezone:
    (typeof saved.timezone === 'string'
      ? normalizeTimezone(saved.timezone)
      : null) ?? config.timezone,
  statusText:
    typeof saved.statusText === 'string' && saved.statusText.trim() !== ''
      ? saved.statusText.trim().slice(0, 128)
      : config.statusText,
  creatorCheckinsEnabled:
    typeof saved.creatorCheckinsEnabled === 'boolean'
      ? saved.creatorCheckinsEnabled
      : config.creatorCheckins.enabled,
};

/** Resets saved settings back to the .env defaults. */
export function resetSettings(): void {
  settings.subreddits = [...config.subreddits];
  settings.channelId = config.channelId;
  settings.postCron = config.postCron;
  settings.paused = false;
  settings.timezone = config.timezone;
  settings.statusText = config.statusText;
  settings.creatorCheckinsEnabled = config.creatorCheckins.enabled;
  saveSettings();
}

/** Writes the current settings to data/settings.json. */
export function saveSettings(): void {
  try {
    fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
    fs.writeFileSync(
      SETTINGS_FILE,
      JSON.stringify(settings, null, 2) + '\n',
      'utf8'
    );
  } catch (error) {
    logger.error('Could not save settings', error);
    throw new Error('Could not save settings');
  }
}
