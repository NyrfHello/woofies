import 'dotenv/config';
import { readWaConfig, type WaConfig } from './wa/env.js';

export type MainMode = 'whatsapp' | 'discord';
export type { WaConfig };

/** Parses `mainmode`: 1 = whatsapp, 2 = discord, empty = discord fallback. */
function parseMainMode(value: string | undefined): MainMode {
  const trimmed = value?.trim() ?? '';
  if (trimmed === '' || trimmed === '2') {
    return 'discord';
  }
  if (trimmed === '1') {
    return 'whatsapp';
  }
  throw new Error(
    `Invalid environment variable "mainmode" ("${trimmed}"). Use 1 for WhatsApp or 2 for Discord.`
  );
}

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

/** Supported free AI providers. */
export type AiProviderName = 'gemini' | 'openrouter' | 'groq' | 'helipod';

/** All AI chat settings. */
export interface AiConfig {
  enabled: boolean;
  provider: AiProviderName;
  apiKey: string;
  fallbackApiKeys: string[];
  model: string;
  cooldownSeconds: number;
  maxHistory: number;
  maxReplyChars: number;
}

/** Persistent creator-only DM memory settings. */
export interface CreatorMemoryConfig {
  enabled: boolean;
  maxMb: number;
}

/** Proactive creator DM check-in settings. */
export interface CreatorCheckinsConfig {
  enabled: boolean;
  minHours: number;
  maxHours: number;
  followUpMinHours: number;
  followUpMaxHours: number;
}

/** Reads a true/false environment value. */
function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === '') {
    return fallback;
  }

  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}

/** Reads a whole number and keeps it inside a safe range. */
function parseInteger(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number
): number {
  const parsed = Number.parseInt(value ?? '', 10);

  if (!Number.isFinite(parsed)) {
    return fallback;
  }

  return Math.min(Math.max(parsed, min), max);
}

/** Picks a supported provider name, or the fallback. */
function parseAiProvider(
  value: string | undefined,
  fallback: AiProviderName
): AiProviderName {
  const candidate = value?.trim().toLowerCase();

  if (
    candidate === 'gemini' ||
    candidate === 'openrouter' ||
    candidate === 'groq' ||
    candidate === 'helipod'
  ) {
    return candidate;
  }

  return fallback;
}

const aiProvider = parseAiProvider(process.env.AI_PROVIDER, 'gemini');
const aiApiKey = process.env.AI_API_KEY?.trim() ?? '';
const aiFallbackApiKeys = (process.env.AI_FALLBACK_API_KEYS ?? '')
  .split(',')
  .map((key) => key.trim())
  .filter(
    (key, index, keys) => key.length > 0 && key !== aiApiKey && keys.indexOf(key) === index
  );
const creatorCheckinsMinHours = parseInteger(
  process.env.CREATOR_CHECKINS_MIN_HOURS,
  2,
  1,
  48
);
const creatorCheckinsMaxHours = Math.max(
  creatorCheckinsMinHours,
  parseInteger(process.env.CREATOR_CHECKINS_MAX_HOURS, 6, 1, 48)
);
const creatorCheckinsFollowUpMinHours = parseInteger(
  process.env.CREATOR_CHECKINS_FOLLOWUP_MIN_HOURS,
  1,
  1,
  48
);
const creatorCheckinsFollowUpMaxHours = Math.max(
  creatorCheckinsFollowUpMinHours,
  parseInteger(process.env.CREATOR_CHECKINS_FOLLOWUP_MAX_HOURS, 3, 1, 48)
);

const mainMode = parseMainMode(process.env.mainmode);
const waConfig = readWaConfig(process.env, {
  requireCreatorPhone: mainMode === 'whatsapp',
});
const creatorUserId = process.env.BOT_CREATOR_ID?.trim() ?? '';

/**
 * All bot settings in one place.
 * Every other file imports this object instead of reading process.env directly.
 */
export const config = {
  mainMode,
  token:
    mainMode === 'discord'
      ? requireEnv('DISCORD_TOKEN')
      : (process.env.DISCORD_TOKEN?.trim() ?? ''),
  statusText:
    process.env.BOT_STATUS?.trim() || 'woofs at you cutely :3',
  creatorUserId,
  /** Stable memory owner key shared across Discord and WhatsApp modes. */
  creatorMemoryKey: creatorUserId || waConfig.creatorPhone,
  wa: waConfig,
  creatorMemory: {
    enabled: parseBoolean(process.env.CREATOR_MEMORY_ENABLED, false),
    maxMb: parseInteger(process.env.CREATOR_MEMORY_MAX_MB, 1024, 1, 4096),
  } satisfies CreatorMemoryConfig,
  creatorCheckins: {
    enabled: parseBoolean(process.env.CREATOR_CHECKINS_ENABLED, false),
    minHours: creatorCheckinsMinHours,
    maxHours: creatorCheckinsMaxHours,
    followUpMinHours: creatorCheckinsFollowUpMinHours,
    followUpMaxHours: creatorCheckinsFollowUpMaxHours,
  } satisfies CreatorCheckinsConfig,
  ai: {
    enabled: parseBoolean(process.env.AI_ENABLED, false),
    provider: aiProvider,
    apiKey: aiApiKey,
    fallbackApiKeys: aiFallbackApiKeys,
    model: process.env.AI_MODEL?.trim() ?? '',
    cooldownSeconds: parseInteger(
      process.env.AI_COOLDOWN_SECONDS,
      8,
      0,
      300
    ),
    maxHistory: parseInteger(process.env.AI_MAX_HISTORY, 8, 0, 30),
    maxReplyChars: parseInteger(
      process.env.AI_MAX_REPLY_CHARS,
      1800,
      200,
      1800
    ),
  } satisfies AiConfig,
};
