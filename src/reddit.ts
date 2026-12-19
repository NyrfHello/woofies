import { logger } from './utils/logger';

/** What kind of media a post contains. */
export type PostKind = 'image' | 'gif' | 'video';

/**
 * A Reddit post, trimmed down to only the fields the bot needs.
 * Keeping our own type means the rest of the code never deals with
 * Reddit's huge raw JSON.
 */
export interface RedditPost {
  id: string;
  title: string;
  author: string;
  subreddit: string;
  permalink: string;
  kind: PostKind;
  /** Image/GIF URL, or the preview picture for a video. */
  imageUrl: string | null;
  /** Reddit's extra preview picture, used if a GIF/video file can't be sent. */
  previewUrl: string | null;
  /** Direct MP4 URL for Reddit-hosted videos. */
  videoUrl: string | null;
  /** Reddit keeps video sound in a separate MP4 file. */
  audioUrl: string | null;
  upvotes: number;
}

/*
 * Where posts come from.
 *
 * Reddit's own API now returns 403 to unauthenticated requests from many
 * servers, and Reddit has stopped handing out new API apps
 * ("Max clients have been reached").
 *
 * Arctic Shift is a free Reddit archive with a public API and no API key:
 * https://arctic-shift.photon-reddit.com
 * We download the latest posts from a subreddit and pick one at random.
 */
const ARCTIC_SHIFT_URL = 'https://arctic-shift.photon-reddit.com/api/posts/search';

/** How many recent posts to download per request (Arctic Shift allows up to 100). */
const POSTS_PER_REQUEST = 100;

/**
 * Upvote tiers. Each post picks one tier at random and looks for posts at
 * or above that tier; if none exist, it falls back to 100+ upvotes.
 */
const UPVOTE_TIERS = [10000, 7500, 5000, 2500, 1000];

/** Last-resort minimum when no post fits the random upvote tier. */
const MIN_UPVOTES = 100;

/** How many times to retry when the archive API has a network problem. */
const MAX_TRIES = 3;

// Identify the bot to the API. Change the username part if you like.
const USER_AGENT = 'woofies-discord-bot/1.0 (by /u/your_reddit_name)';

const IMAGE_EXTENSION = /\.(jpg|jpeg|png|gif|webp)(\?.*)?$/i;

/** Waits for the given number of milliseconds. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Downloads the newest posts from one subreddit.
 * Returns Reddit's raw post objects (same shape as the official API).
 */
async function fetchRecentPosts(subreddit: string): Promise<any[]> {
  const url =
    `${ARCTIC_SHIFT_URL}?subreddit=${encodeURIComponent(subreddit)}` +
    `&limit=${POSTS_PER_REQUEST}&sort=desc`;

  const response = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT },
  });

  if (!response.ok) {
    throw new Error(`Arctic Shift responded with ${response.status}`);
  }

  const json: any = await response.json();

  if (json.error) {
    throw new Error(`Arctic Shift error: ${json.error}`);
  }

  return Array.isArray(json.data) ? json.data : [];
}

interface PostMedia {
  kind: PostKind;
  imageUrl: string | null;
  previewUrl: string | null;
  videoUrl: string | null;
  audioUrl: string | null;
}

/** Reddit sometimes writes "&" as "&amp;" inside URLs. */
function decodeUrlText(url: string): string {
  return url.replace(/&amp;/g, '&');
}

/** The preview/thumbnail picture Reddit makes for a post, if any. */
function getPreviewImage(raw: any): string | null {
  const preview = raw.preview?.images?.[0]?.source?.url;
  if (preview) {
    return decodeUrlText(String(preview));
  }

  if (typeof raw.thumbnail === 'string' && /^https?:\/\//i.test(raw.thumbnail)) {
    return raw.thumbnail;
  }

  return null;
}

/**
 * Reddit stores a video's sound as a separate file next to the video.
 * Example:
 *   https://v.redd.it/<id>/CMAF_720.mp4?source=fallback
 *   -> https://v.redd.it/<id>/CMAF_AUDIO_128.mp4
 */
function findAudioUrl(videoUrl: string): string | null {
  try {
    const url = new URL(videoUrl);
    const slashIndex = url.pathname.lastIndexOf('/');
    const fileName = url.pathname.slice(slashIndex + 1);
    const folder = url.pathname.slice(0, slashIndex + 1);

    if (fileName.startsWith('CMAF_')) {
      return `${url.origin}${folder}CMAF_AUDIO_128.mp4`;
    }

    if (fileName.startsWith('DASH_')) {
      return `${url.origin}${folder}DASH_audio.mp4`;
    }
  } catch {
    // Not a normal URL; just skip the audio.
  }

  return null;
}

/**
 * Works out what media a post has and where to find it.
 * Returns null for posts we can't show (text posts, external links, ...).
 */
function extractMedia(raw: any): PostMedia | null {
  // 1. Normal images and GIFs. Check these first: Reddit also gives GIF
  //    posts a video preview, but the original .gif URL is what we want
  //    so Discord animates it.
  const isImagePost =
    (raw.post_hint === 'image' && typeof raw.url === 'string') ||
    (typeof raw.url === 'string' && IMAGE_EXTENSION.test(raw.url));

  if (isImagePost) {
    const url = String(raw.url);
    return {
      kind: /\.gif(\?.*)?$/i.test(url) ? 'gif' : 'image',
      imageUrl: url,
      previewUrl: getPreviewImage(raw),
      videoUrl: null,
      audioUrl: null,
    };
  }

  // 2. Reddit-hosted videos (v.redd.it) have a direct MP4 we can attach.
  const redditVideo = raw.secure_media?.reddit_video ?? raw.media?.reddit_video;
  if (redditVideo?.fallback_url) {
    const videoUrl = decodeUrlText(String(redditVideo.fallback_url));

    const preview = getPreviewImage(raw);
    return {
      kind: 'video',
      imageUrl: preview,
      previewUrl: preview,
      videoUrl,
      audioUrl: redditVideo.is_gif ? null : findAudioUrl(videoUrl),
    };
  }

  // 3. Video-ish posts without a direct MP4: show the preview picture.
  const isVideoPost =
    raw.is_video || raw.post_hint === 'hosted:video' || raw.post_hint === 'rich:video';
  const preview = getPreviewImage(raw);

  if (isVideoPost && preview) {
    return {
      kind: 'image',
      imageUrl: preview,
      previewUrl: preview,
      videoUrl: null,
      audioUrl: null,
    };
  }

  return null;
}

/** Converts Reddit's raw JSON into our small RedditPost object. */
function toRedditPost(raw: any): RedditPost | null {
  const media = extractMedia(raw);

  if (!media) {
    return null;
  }

  return {
    id: String(raw.id),
    title: String(raw.title),
    author: String(raw.author),
    subreddit: String(raw.subreddit),
    permalink: `https://www.reddit.com${raw.permalink}`,
    ...media,
    upvotes: Number(raw.ups ?? raw.score ?? 0),
  };
}

/**
 * Gets one random post from a subreddit that has an image, GIF, or video
 * and was not posted recently.
 *
 * How it works:
 *   1. download the latest 100 posts from the subreddit
 *   2. throw away posts with fewer than 100 upvotes, posts without media,
 *      and posts we already sent
 *   3. pick a random upvote tier (10000, 7500, 5000, 2500, or 1000) and keep
 *      posts at or above it; if none fit, fall back to 100+ posts
 *   4. pick one of the remaining posts at random
 */
export async function getRandomPost(
  subreddit: string,
  recentPostIds: Set<string>
): Promise<RedditPost | null> {
  let rawPosts: any[] = [];

  for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
    try {
      rawPosts = await fetchRecentPosts(subreddit);
      break;
    } catch (error) {
      logger.error(`Attempt ${attempt}/${MAX_TRIES} failed`, error);

      if (attempt === MAX_TRIES) {
        return null;
      }

      // Small pause before retrying, so we don't hammer the API.
      await sleep(1000);
    }
  }

  const candidates = rawPosts
    .map(toRedditPost)
    .filter((post): post is RedditPost => {
      if (!post) return false;
      if (post.upvotes < MIN_UPVOTES) return false;
      if (recentPostIds.has(post.id)) return false;
      return true;
    });

  if (candidates.length === 0) {
    return null;
  }

  // Pick a random upvote tier, then fall back to 100+ if none match it.
  const tier = UPVOTE_TIERS[Math.floor(Math.random() * UPVOTE_TIERS.length)];
  const tierCandidates = candidates.filter((post) => post.upvotes >= tier);
  const pool = tierCandidates.length > 0 ? tierCandidates : candidates;

  const randomIndex = Math.floor(Math.random() * pool.length);
  return pool[randomIndex];
}
