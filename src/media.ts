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
 * Discord's default upload limit is 10 MB. We keep videos a little under
 * that so the upload is safe on servers without boosts.
 */
const MAX_VIDEO_BYTES = 8 * 1024 * 1024;

const USER_AGENT = 'woofies-discord-bot/1.0 (by /u/your_reddit_name)';

/**
 * Downloads a file into memory. Returns null if the download fails or
 * the file is bigger than maxBytes.
 */
async function download(url: string, maxBytes: number): Promise<Buffer | null> {
  try {
    const response = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });

    if (!response.ok) {
      logger.warn(`Media download failed with ${response.status}: ${url}`);
      return null;
    }

    const declaredSize = Number(response.headers.get('content-length') ?? 0);
    if (declaredSize > maxBytes) {
      logger.warn(`Media is too big (${(declaredSize / 1024 / 1024).toFixed(1)} MB): ${url}`);
      return null;
    }

    const buffer = Buffer.from(await response.arrayBuffer());

    if (buffer.length > maxBytes) {
      logger.warn(`Media is too big (${(buffer.length / 1024 / 1024).toFixed(1)} MB): ${url}`);
      return null;
    }

    return buffer;
  } catch (error) {
    logger.warn(`Could not download media: ${url}`);
    return null;
  }
}

/**
 * Joins a video and its separate audio file into one MP4.
 * This uses the "ffmpeg" program if it is installed on the computer.
 * If ffmpeg is missing (or fails), the silent video is returned instead.
 */
async function mergeAudio(video: Buffer, audio: Buffer, postId: string): Promise<Buffer> {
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
    logger.warn(
      `Could not add sound to post ${postId} (is ffmpeg installed?). ` +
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

  const video = await download(post.videoUrl, MAX_VIDEO_BYTES);

  if (!video) {
    logger.warn(`Video for post ${post.id} is unavailable or too big; using the preview card.`);
    return null;
  }

  let finalVideo = video;

  // Reddit keeps the sound in its own file. Try to add it if we can.
  if (post.audioUrl) {
    const audio = await download(post.audioUrl, MAX_VIDEO_BYTES);

    if (audio) {
      const merged = await mergeAudio(video, audio, post.id);

      if (merged.length <= MAX_VIDEO_BYTES) {
        finalVideo = merged;
      }
    }
  }

  return new AttachmentBuilder(finalVideo, { name: `reddit-${post.id}.mp4` });
}
