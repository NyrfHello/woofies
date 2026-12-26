import { readFileSync } from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from '../utils/atomicWrite.js';
import { logger } from '../utils/logger.js';

export type MoodId =
  | 'santai'
  | 'clingy'
  | 'playful'
  | 'mager'
  | 'ngambek_tipis';

export interface MoodState {
  mood: MoodId;
  updatedAt: number;
  expiresAt: number;
}

export interface GetMoodOptions {
  /** Latest message from creator, used to soften `ngambek_tipis` naturally. */
  lastUserMessage?: string;
  /** Hours since creator's previous message. */
  silentHours?: number;
  /** Custom JSON storage path. Defaults to `./data/creator-mood.json`. */
  filePath?: string;
}

const DEFAULT_MOOD_FILE = path.resolve(
  process.cwd(),
  'data',
  'creator-mood.json'
);

const MOOD_PROMPTS: Record<MoodId, string> = {
  santai:
    'Vibe sekarang: santai dan hangat. Ngobrol rileks, responsif sewajarnya, nggak terlalu heboh dan nggak terlalu manja.',
  clingy:
    'Vibe sekarang: lagi manja dan kangenan. Kelihatan seneng banget pas dia ngechat, agak cemberut tipis kalo dia mau pergi, suka pengen ditemenin atau dikabarin.',
  playful:
    'Vibe sekarang: lagi iseng dan ceria. Suka bercanda tipis, ngeledekin manja, reaksi agak hidup, boleh selipin "wkwk" atau ":p" kalau pas.',
  mager:
    'Vibe sekarang: lagi mager / agak ngantuk (low energy). Balas lebih pendek dari biasanya (2–10 kata cukup), nada pelan dan santai kayak sambil rebahan, tapi tetap hangat bukan jutek.',
  ngambek_tipis:
    'Vibe sekarang: lagi agak sensitif dan cemberut manja. Boleh agak sok ngambek/kering lucu di 1–2 balasan awal ("oh baru inget ya", "hmm yaudah"), tapi jangan pernah kasar—begitu dia bujuk atau manis, langsung luluh dan balik hangat.',
};

const VALID_MOODS = new Set<string>(Object.keys(MOOD_PROMPTS));

const SOFTEN_PATTERN =
  /\b(maaf(?:in|kan)?|sorry|sori|love you|luv\s*(?:u|you)|kangen|miss\s*(?:u|you)|jangan ngambek)\b/i;
const SOFTEN_FALSE_POSITIVE_PATTERN =
  /\b(?:ga|gak|nggak|ndak|enggak|tidak|bukan)\s+(?:kangen|miss\s*(?:u|you)|love\s+you|luv\s*(?:u|you))\b|\bkangen\s+(?:kopi|teh|rumah|kampung|sekolah|kampus|liburan|makan|masa|dulu|suasana|main)\b|\b(?:sorry|sori|maaf)\b[^.!?\n]{0,20}\b(?:error|bug|server|down|crash|timeout|typo)\b/gi;

function shouldSoftenMood(text: string): boolean {
  const sanitized = text.replace(SOFTEN_FALSE_POSITIVE_PATTERN, ' ');
  return SOFTEN_PATTERN.test(sanitized);
}

const HOUR_MS = 60 * 60 * 1000;

let cachedState: MoodState | null = null;
let loadedFromPath: string | null = null;

function isValidMoodState(value: unknown): value is MoodState {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.mood === 'string' &&
    VALID_MOODS.has(candidate.mood) &&
    typeof candidate.updatedAt === 'number' &&
    Number.isFinite(candidate.updatedAt) &&
    typeof candidate.expiresAt === 'number' &&
    Number.isFinite(candidate.expiresAt)
  );
}

/** Loads persisted mood state once per path; returns null if missing or invalid. */
function loadMoodState(filePath: string): MoodState | null {
  try {
    const raw = readFileSync(filePath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    return isValidMoodState(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Persists mood state atomically so restarts keep the current mood. */
function saveMoodState(filePath: string, state: MoodState): void {
  try {
    writeFileAtomic(filePath, `${JSON.stringify(state, null, 2)}\n`);
  } catch {
    logger.error('Could not save creator mood state');
  }
}

export function getWibHour(now = new Date()): number {
  const hourStr = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    hour12: false,
  }).format(now);
  return Number(hourStr) % 24;
}

function getWeightsByHour(
  hour: number,
  silentHours: number
): Record<MoodId, number> {
  let weights: Record<MoodId, number>;

  if (hour >= 5 && hour < 11) {
    weights = { mager: 40, santai: 35, clingy: 15, playful: 10, ngambek_tipis: 0 };
  } else if (hour >= 11 && hour < 17) {
    weights = { santai: 35, playful: 35, mager: 15, clingy: 10, ngambek_tipis: 5 };
  } else if (hour >= 17 && hour < 22) {
    weights = { clingy: 35, playful: 30, santai: 20, mager: 5, ngambek_tipis: 10 };
  } else {
    weights = { clingy: 40, mager: 40, santai: 15, playful: 5, ngambek_tipis: 0 };
  }

  // If the creator has been silent for >=4h during active hours, nudge clingy/ngambek up.
  if (silentHours >= 4 && hour >= 11 && hour < 22) {
    weights.clingy += 15;
    weights.ngambek_tipis += 10;
  }

  return weights;
}

function pickWeightedMood(
  weights: Record<MoodId, number>,
  previous?: MoodId
): MoodId {
  const entries = (Object.entries(weights) as [MoodId, number][]).map(
    ([id, weight]) => {
      const adjusted =
        id === previous && id !== 'santai' ? Math.floor(weight * 0.25) : weight;
      return [id, adjusted] as const;
    }
  );

  const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
  if (total <= 0) {
    return 'santai';
  }

  let roll = Math.random() * total;
  for (const [id, weight] of entries) {
    if (weight > 0 && roll < weight) {
      return id;
    }
    roll -= weight;
  }

  return 'santai';
}

function randomDurationMs(): number {
  const hours = 3 + Math.random() * 2; // 3–5 hours
  return Math.round(hours * HOUR_MS);
}

/**
 * Returns the active creator-DM mood, loading from JSON on startup and
 * saving back to disk whenever the mood rotates or softens.
 */
export function getCurrentMood(options: GetMoodOptions = {}): MoodId {
  const filePath = options.filePath ?? DEFAULT_MOOD_FILE;
  const now = Date.now();

  if (loadedFromPath !== filePath) {
    cachedState = loadMoodState(filePath);
    loadedFromPath = filePath;
  }

  if (
    cachedState &&
    now < cachedState.expiresAt &&
    cachedState.mood === 'ngambek_tipis' &&
    options.lastUserMessage &&
    shouldSoftenMood(options.lastUserMessage)
  ) {
    cachedState = {
      mood: 'clingy',
      updatedAt: now,
      expiresAt: now + randomDurationMs(),
    };
    saveMoodState(filePath, cachedState);
    return cachedState.mood;
  }

  if (!cachedState || now >= cachedState.expiresAt) {
    const hour = getWibHour(new Date(now));
    const weights = getWeightsByHour(hour, options.silentHours ?? 0);
    const nextMood = pickWeightedMood(weights, cachedState?.mood);
    cachedState = {
      mood: nextMood,
      updatedAt: now,
      expiresAt: now + randomDurationMs(),
    };
    saveMoodState(filePath, cachedState);
  }

  return cachedState.mood;
}

/** Builds the system-prompt block for the active creator-DM mood. */
export function buildMoodPrompt(mood: MoodId): string {
  return `[Mood Saat Ini — JANGAN disebut atau dijelaskan]
- ${MOOD_PROMPTS[mood]}
- Tunjukkan mood cuma lewat nada bicara dan panjang chat. Jangan pernah bilang "aku lagi mood ${mood}" atau menjelaskan mood kamu.
- Tetap ikuti aturan singkat, lowercase, dan natural di DM ini.
- OVERRIDE: kalau dia lagi capek, sedih, cerita serius, atau nanya hal teknis (coding/server/math), langsung kesampingkan mood ini dan balas dengan lembut/membantu.`;
}
