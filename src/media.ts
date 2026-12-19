import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { AttachmentBuilder } from 'discord.js';
import type { RedditPost } from './reddit';
import { logger } from './utils/logger';

const execFileAsync = promisify(execFile);

/**
 * Discord's default upload limit is 10 MB. We keep files a little under
 * that so uploads are safe on servers without boosts.
 */
const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;

/** Stop slow downloads (some Reddit media hosts are very slow). */
const DOWNLOAD_TIMEOUT_MS = 60_000;

/** Big GIFs are downloaded up to this size so we can shrink them. */
const MAX_GIF_DOWNLOAD_BYTES = 25 * 1024 * 1024;

const USER_AGENT = 'woofies-discord-bot/1.0 (by /u/your_reddit_name)';

/**
 * Downloads a file into memory. Returns null if the download fails or
 * the file is bigger than maxBytes.
 */
async function download(url: string, maxBytes: number): Promise<Buffer | null> {
  try {
    const response = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });

    if (!response.ok) {
      logger.error(`Media download failed with status ${response.status}`);
      return null;
    }

    const declaredSize = Number(response.headers.get('content-length') ?? 0);
    if (declaredSize > maxBytes) {
      logger.error('Media file is too big to upload.');
      return null;
    }

    const buffer = Buffer.from(await response.arrayBuffer());

    if (buffer.length > maxBytes) {
      logger.error('Media file is too big to upload.');
      return null;
    }

    return buffer;
  } catch (error) {
    logger.error('Could not download media.');
    return null;
  }
}

/**
 * Joins a video and its separate audio file into one MP4.
 * This uses the "ffmpeg" program if it is installed on the computer.
 * If ffmpeg is missing (or fails), the silent video is returned instead.
 */
async function mergeAudio(video: Buffer, audio: Buffer): Promise<Buffer> {
  const folder = await mkdtemp(join(tmpdir(), 'woofies-'));
  const videoPath = join(folder, 'video.mp4');
  const audioPath = join(folder, 'audio.mp4');
  const outputPath = join(folder, 'merged.mp4');

  try {
    await writeFile(videoPath, video);
    await writeFile(audioPath, audio);

    await execFileAsync(
      'ffmpeg',
      ['-y', '-i', videoPath, '-i', audioPath, '-c', 'copy', '-shortest', outputPath],
      { timeout: 60_000 }
    );

    return await readFile(outputPath);
  } catch (error) {
    logger.error(
      'Could not add sound to video (is ffmpeg installed?). ' +
        'Sending the video without sound.'
    );
    return video;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/**
 * Downloads a video post and returns it as a Discord attachment.
 * Returns null if the post is not a video or the file is too big.
 */
export async function buildVideoAttachment(
  post: RedditPost
): Promise<AttachmentBuilder | null> {
  if (post.kind !== 'video' || !post.videoUrl) {
    return null;
  }

  const video = await download(post.videoUrl, MAX_ATTACHMENT_BYTES);

  if (!video) {
    return null;
  }

  let finalVideo = video;

  // Reddit keeps the sound in its own file. Try to add it if we can.
  if (post.audioUrl) {
    const audio = await download(post.audioUrl, MAX_ATTACHMENT_BYTES);

    if (audio) {
      const merged = await mergeAudio(video, audio);

      if (merged.length <= MAX_ATTACHMENT_BYTES) {
        finalVideo = merged;
      }
    }
  }

  return new AttachmentBuilder(finalVideo, { name: `reddit-${post.id}.mp4` });
}

/**
 * Shrinks an oversized GIF with ffmpeg so it fits under Discord's upload
 * limit. Returns null if ffmpeg is missing or the GIF is still too big.
 */
async function shrinkGif(
  gif: Buffer,
  maxWidth: number,
  fps: number
): Promise<Buffer | null> {
  const folder = await mkdtemp(join(tmpdir(), 'woofies-'));
  const inputPath = join(folder, 'input.gif');
  const outputPath = join(folder, 'output.gif');

  try {
    await writeFile(inputPath, gif);

    const filter =
      `fps=${fps},scale='min(${maxWidth},iw)':-1:flags=lanczos,` +
      'split[s0][s1];[s0]palettegen=max_colors=128[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3';

    await execFileAsync(
      'ffmpeg',
      ['-y', '-i', inputPath, '-vf', filter, '-loop', '0', outputPath],
      { timeout: 120_000 }
    );

    const smaller = await readFile(outputPath);
    return smaller.length <= MAX_ATTACHMENT_BYTES ? smaller : null;
  } catch (error) {
    logger.error('Could not shrink GIF (is ffmpeg installed?).');
    return null;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/**
 * Downloads a GIF post and returns it as a Discord attachment.
 * Attaching the file makes Discord host and animate it reliably,
 * unlike a remote image URL. Big GIFs are shrunk first. Returns null
 * if the file is missing or still too big.
 */
export async function buildGifAttachment(
  post: RedditPost
): Promise<AttachmentBuilder | null> {
  if (post.kind !== 'gif' || !post.imageUrl) {
    return null;
  }

  let gif = await download(post.imageUrl, MAX_GIF_DOWNLOAD_BYTES);

  if (!gif) {
    return null;
  }

  if (gif.length > MAX_ATTACHMENT_BYTES) {
    const shrunk =
      (await shrinkGif(gif, 480, 15)) ??
      (await shrinkGif(gif, 320, 10));

    if (!shrunk) {
      return null;
    }

    gif = shrunk;
  }

  return new AttachmentBuilder(gif, { name: `reddit-${post.id}.gif` });
}
