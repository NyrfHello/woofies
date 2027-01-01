import path from 'node:path';

export interface WaConfig {
  creatorPhone: string;
  loginPort: number;
  authDir: string;
  readReceipts: boolean;
  presenceSync: boolean;
  stickersEnabled: boolean;
  stickersDir: string;
}

export interface ReadWaConfigOptions {
  /** Require WA_CREATOR_PHONE to be present and valid (true in runtime mode 1). */
  requireCreatorPhone?: boolean;
}

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === '') {
    return fallback;
  }
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}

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

/**
 * Normalizes a WhatsApp phone number to ASCII digits (country code required,
 * no leading 0, length 8..15). Empty input returns '' unless required.
 */
export function normalizeWaPhone(raw: string | undefined): string {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) {
    return '';
  }

  const digits = trimmed.replace(/[^0-9]/g, '');
  if (!digits) {
    throw new Error(
      'Invalid WA_CREATOR_PHONE: expected country code + digits (e.g. 6281234567890).'
    );
  }
  if (digits.startsWith('0')) {
    throw new Error(
      'Invalid WA_CREATOR_PHONE: include country code without leading 0 (e.g. 6281234567890).'
    );
  }
  if (digits.length < 8 || digits.length > 15) {
    throw new Error(
      'Invalid WA_CREATOR_PHONE: expected 8 to 15 digits with country code (e.g. 6281234567890).'
    );
  }
  return digits;
}

/**
 * Reads WhatsApp settings from an env object without requiring DISCORD_TOKEN.
 * Shared by src/config.ts and the standalone QR login server (src/wa/login.ts).
 */
export function readWaConfig(
  env: NodeJS.ProcessEnv = process.env,
  options: ReadWaConfigOptions = {}
): WaConfig {
  const rawPhone = env.WA_CREATOR_PHONE?.trim() ?? '';
  const creatorPhone = normalizeWaPhone(rawPhone);

  if (options.requireCreatorPhone && !creatorPhone) {
    throw new Error(
      'Missing required environment variable "WA_CREATOR_PHONE" for mainmode=1 (WhatsApp). ' +
        'Set it to your country code + phone digits (e.g. 6281234567890).'
    );
  }

  const rawAuthDir = env.WA_AUTH_DIR?.trim() ?? '';
  const authDir = rawAuthDir
    ? path.resolve(process.cwd(), rawAuthDir)
    : path.resolve(process.cwd(), 'data', 'wa-auth');
  const rawStickersDir = env.WA_STICKERS_DIR?.trim() ?? '';
  const stickersDir = rawStickersDir
    ? path.resolve(process.cwd(), rawStickersDir)
    : path.resolve(process.cwd(), 'data', 'stickers');

  return {
    creatorPhone,
    loginPort: parseInteger(env.WA_LOGIN_PORT, 3847, 1024, 65535),
    authDir,
    readReceipts: parseBoolean(env.WA_READ_RECEIPTS, true),
    presenceSync: parseBoolean(env.WA_PRESENCE_SYNC, true),
    stickersEnabled: parseBoolean(env.WA_STICKERS_ENABLED, true),
    stickersDir,
  };
}
