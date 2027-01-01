import { randomInt } from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
} from 'node:fs';
import path from 'node:path';
import type { MoodId } from '../ai/mood.js';

export const STICKER_CHANCE_DENOMINATOR = 10;
export const MIN_REPLIES_BETWEEN_STICKERS = 2;
export const MAX_STICKER_BYTES = 500 * 1024;
export const STICKER_DELAY_MIN_MS = 1_000;
export const STICKER_DELAY_MAX_MS = 2_500;

const MIN_WEBP_BYTES = 20;
const CACHE_TTL_MS = 60_000;
const IMAGE_CHUNK_TYPES = new Set(['VP8 ', 'VP8L', 'VP8X']);
const VALID_MOODS = new Set<string>([
  'santai',
  'clingy',
  'playful',
  'mager',
  'ngambek_tipis',
]);

export interface StickerPayload {
  filePath: string;
  buffer: Buffer;
  isAnimated: boolean;
}

export interface PickStickerOptions {
  stickersDir: string;
  now?: number;
  /** Injectable RNG returning an integer in `[0, max)`, used by unit tests. */
  randomIntFn?: (max: number) => number;
}

interface CacheEntry {
  expiresAt: number;
  files: string[];
}

const folderCache = new Map<string, CacheEntry>();
const lastSentByMood = new Map<MoodId, string>();
let repliesSinceSticker = MIN_REPLIES_BETWEEN_STICKERS;

/** Validates WebP RIFF magic bytes, full chunk structure, size limit, and animation flag without extra dependencies. */
export function inspectWebpSticker(buffer: Buffer): { isAnimated: boolean } | null {
  if (buffer.length < MIN_WEBP_BYTES || buffer.length > MAX_STICKER_BYTES) {
    return null;
  }
  if (
    buffer.subarray(0, 4).toString('latin1') !== 'RIFF' ||
    buffer.subarray(8, 12).toString('latin1') !== 'WEBP'
  ) {
    return null;
  }

  const riffSize = buffer.readUInt32LE(4);
  if (riffSize + 8 !== buffer.length) {
    return null;
  }

  let hasImageChunk = false;
  let isAnimated = false;
  let offset = 12;
  while (offset < buffer.length) {
    if (offset + 8 > buffer.length) {
      return null;
    }
    const fourCc = buffer.subarray(offset, offset + 4).toString('latin1');
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const payloadStart = offset + 8;
    const payloadEnd = payloadStart + chunkSize;
    if (payloadEnd > buffer.length) {
      return null;
    }

    if (IMAGE_CHUNK_TYPES.has(fourCc)) {
      hasImageChunk = true;
    }
    if (fourCc === 'VP8X' && chunkSize >= 10 && (buffer[payloadStart] & 0x02) !== 0) {
      isAnimated = true;
    } else if (fourCc === 'ANIM') {
      isAnimated = true;
    }

    const paddedEnd = payloadEnd + (chunkSize & 1);
    if (paddedEnd <= offset || paddedEnd > buffer.length) {
      return null;
    }
    offset = paddedEnd;
  }

  return hasImageChunk ? { isAnimated } : null;
}

function readBoundedFd(fd: number, maxBytes: number): Buffer | null {
  const chunks: Buffer[] = [];
  const scratch = Buffer.allocUnsafe(Math.min(16 * 1024, maxBytes + 1));
  let total = 0;

  while (true) {
    const remaining = maxBytes + 1 - total;
    if (remaining <= 0) {
      return null;
    }
    const bytesRead = readSync(
      fd,
      scratch,
      0,
      Math.min(scratch.length, remaining),
      null
    );
    if (bytesRead === 0) {
      break;
    }
    total += bytesRead;
    if (total > maxBytes) {
      return null;
    }
    chunks.push(Buffer.from(scratch.subarray(0, bytesRead)));
  }

  return total >= MIN_WEBP_BYTES ? Buffer.concat(chunks, total) : null;
}

function safeReadStickerFile(
  filePath: string,
  rootDir: string,
  moodDir: string
): Buffer | null {
  let fd: number | null = null;
  try {
    const rootStat = lstatSync(rootDir);
    const moodStat = lstatSync(moodDir);
    if (
      rootStat.isSymbolicLink() ||
      !rootStat.isDirectory() ||
      moodStat.isSymbolicLink() ||
      !moodStat.isDirectory()
    ) {
      return null;
    }

    const realRoot = realpathSync(rootDir);
    const realMood = realpathSync(moodDir);
    const rootPrefix = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`;
    if (!realMood.startsWith(rootPrefix)) {
      return null;
    }

    const resolved = path.resolve(filePath);
    const moodPrefix = moodDir.endsWith(path.sep) ? moodDir : `${moodDir}${path.sep}`;
    if (!resolved.startsWith(moodPrefix)) {
      return null;
    }

    const realFile = realpathSync(resolved);
    const realMoodPrefix = realMood.endsWith(path.sep) ? realMood : `${realMood}${path.sep}`;
    if (!realFile.startsWith(realMoodPrefix)) {
      return null;
    }

    const flags =
      fsConstants.O_RDONLY |
      (fsConstants.O_NOFOLLOW ?? 0) |
      (fsConstants.O_NONBLOCK ?? 0);
    fd = openSync(realFile, flags);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size < MIN_WEBP_BYTES || stat.size > MAX_STICKER_BYTES) {
      return null;
    }
    return readBoundedFd(fd, MAX_STICKER_BYTES);
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors.
      }
    }
  }
}

/** Lists valid `.webp` candidate paths inside `<stickersDir>/<mood>` (rejecting symlinks and cached for 60s). */
export function listMoodStickerFiles(
  mood: MoodId,
  stickersDir: string,
  now = Date.now()
): string[] {
  if (!VALID_MOODS.has(mood)) {
    return [];
  }

  const rootDir = path.resolve(stickersDir);
  const cacheKey = `${rootDir}\0${mood}`;
  const cached = folderCache.get(cacheKey);
  if (cached && now < cached.expiresAt) {
    return cached.files;
  }

  let files: string[] = [];
  try {
    const rootStat = lstatSync(rootDir);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      folderCache.set(cacheKey, { expiresAt: now + CACHE_TTL_MS, files: [] });
      return [];
    }

    const moodDir = path.resolve(rootDir, mood);
    const rootPrefix = rootDir.endsWith(path.sep) ? rootDir : `${rootDir}${path.sep}`;
    if (!moodDir.startsWith(rootPrefix)) {
      return [];
    }

    const moodStat = lstatSync(moodDir);
    if (moodStat.isSymbolicLink() || !moodStat.isDirectory()) {
      folderCache.set(cacheKey, { expiresAt: now + CACHE_TTL_MS, files: [] });
      return [];
    }

    const moodPrefix = moodDir.endsWith(path.sep) ? moodDir : `${moodDir}${path.sep}`;
    const entries = readdirSync(moodDir, { withFileTypes: true });
    files = entries
      .filter(
        (entry) =>
          entry.isFile() &&
          !entry.isSymbolicLink() &&
          entry.name.toLowerCase().endsWith('.webp')
      )
      .map((entry) => path.resolve(moodDir, entry.name))
      .filter((fullPath) => {
        if (!fullPath.startsWith(moodPrefix)) return false;
        try {
          const st = lstatSync(fullPath);
          return (
            !st.isSymbolicLink() &&
            st.isFile() &&
            st.size >= MIN_WEBP_BYTES &&
            st.size <= MAX_STICKER_BYTES
          );
        } catch {
          return false;
        }
      })
      .sort();
  } catch {
    files = [];
  }

  folderCache.set(cacheKey, { expiresAt: now + CACHE_TTL_MS, files });
  return files;
}

/** Increments the completed-text-reply counter once per chat turn (multi-bubble counts as 1). */
export function noteTextReplySent(): void {
  repliesSinceSticker = Math.min(
    repliesSinceSticker + 1,
    MIN_REPLIES_BETWEEN_STICKERS
  );
}

/** Records a successfully sent sticker to enforce cooldown and avoid immediate repeats. */
export function recordStickerSent(mood: MoodId, filePath: string): void {
  repliesSinceSticker = 0;
  lastSentByMood.set(mood, filePath);
}

/** Clears sticker cooldown, last-sent history, and folder cache (used on stop and in tests). */
export function resetStickerState(): void {
  folderCache.clear();
  lastSentByMood.clear();
  repliesSinceSticker = MIN_REPLIES_BETWEEN_STICKERS;
}

/** Returns a random delay in `[1000, 2500]` ms before sending a follow-up sticker. */
export function getStickerDelayMs(): number {
  return randomInt(STICKER_DELAY_MIN_MS, STICKER_DELAY_MAX_MS + 1);
}

/**
 * Performs the two-step randomInt roll for a mood sticker after 1 completed chat:
 * 1) Flat `1 / 10` chance across all moods (skipped during cooldown).
 * 2) Uniform random pick from valid `.webp` files in `<stickersDir>/<mood>`.
 */
export function pickMoodSticker(
  mood: MoodId,
  options: PickStickerOptions
): StickerPayload | null {
  if (!VALID_MOODS.has(mood)) {
    return null;
  }
  if (repliesSinceSticker < MIN_REPLIES_BETWEEN_STICKERS) {
    return null;
  }

  const rng = options.randomIntFn ?? ((max: number) => randomInt(max));
  if (rng(STICKER_CHANCE_DENOMINATOR) !== 0) {
    return null;
  }

  const rootDir = path.resolve(options.stickersDir);
  const moodDir = path.resolve(rootDir, mood);
  const files = listMoodStickerFiles(mood, rootDir, options.now);
  if (files.length === 0) {
    return null;
  }

  const lastPath = lastSentByMood.get(mood);
  const preferred =
    files.length >= 2 && lastPath
      ? files.filter((filePath) => filePath !== lastPath)
      : [...files];
  const fallback =
    files.length >= 2 && lastPath && files.includes(lastPath) ? [lastPath] : [];

  for (const group of [preferred, fallback]) {
    const remaining = [...group];
    while (remaining.length > 0) {
      const index = rng(remaining.length);
      const candidate = remaining.splice(index, 1)[0];
      const buffer = safeReadStickerFile(candidate, rootDir, moodDir);
      if (!buffer) {
        continue;
      }
      const meta = inspectWebpSticker(buffer);
      if (!meta) {
        continue;
      }
      return {
        filePath: candidate,
        buffer,
        isAnimated: meta.isAnimated,
      };
    }
  }

  return null;
}
