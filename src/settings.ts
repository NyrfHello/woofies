import fs from 'node:fs';
import path from 'node:path';
import { config } from './config';
import { logger } from './utils/logger';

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
}

const SETTINGS_FILE = path.join(process.cwd(), 'data', 'settings.json');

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
};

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
