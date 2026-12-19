import { logger } from './utils/logger';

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
  imageUrl: string | null;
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

/** Only posts with at least this many upvotes are sent, for better quality. */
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
    throw new Error(`Arctic Shift responded with ${response.status} for r/${subreddit}`);
  }

  const json: any = await response.json();

  if (json.error) {
    throw new Error(`Arctic Shift error for r/${subreddit}: ${json.error}`);
  }

  return Array.isArray(json.data) ? json.data : [];
}

/**
 * Picks the best image URL we can find on a Reddit post.
 * - Normal image posts -> the direct image URL
 * - Video posts -> the preview thumbnail image
 * - Anything else -> null (we will skip those posts)
 */
function findImageUrl(raw: any): string | null {
  if (raw.post_hint === 'image' && typeof raw.url === 'string') {
    return raw.url;
  }

  if (raw.is_video && raw.preview?.images?.[0]?.source?.url) {
    // Reddit escapes "&" as "&amp;" in preview URLs.
    return String(raw.preview.images[0].source.url).replace(/&amp;/g, '&');
  }

  if (typeof raw.url === 'string' && IMAGE_EXTENSION.test(raw.url)) {
    return raw.url;
  }

  return null;
}

/** Converts Reddit's raw JSON into our small RedditPost object. */
function toRedditPost(raw: any): RedditPost {
  return {
    id: String(raw.id),
    title: String(raw.title),
    author: String(raw.author),
    subreddit: String(raw.subreddit),
    permalink: `https://www.reddit.com${raw.permalink}`,
    imageUrl: findImageUrl(raw),
    upvotes: Number(raw.ups ?? raw.score ?? 0),
  };
}

/**
 * Gets one random post from a subreddit that has an image and was
 * not posted recently.
 *
 * How it works:
 *   1. download the latest 100 posts from the subreddit
 *   2. throw away posts with fewer than 100 upvotes, posts without
 *      images, and posts we already sent
 *   3. pick one of the remaining posts at random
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
      logger.error(`Attempt ${attempt}/${MAX_TRIES} failed for r/${subreddit}`, error);

      if (attempt === MAX_TRIES) {
        return null;
      }

      // Small pause before retrying, so we don't hammer the API.
      await sleep(1000);
    }
  }

  const candidates = rawPosts
    .map(toRedditPost)
    .filter((post) => {
      if (post.upvotes < MIN_UPVOTES) return false;
      if (!post.imageUrl) return false;
      if (recentPostIds.has(post.id)) return false;
      return true;
    });

  if (candidates.length === 0) {
    logger.warn(
      `No usable posts in the latest ${rawPosts.length} from r/${subreddit}. ` +
        `Nothing had an image and ${MIN_UPVOTES}+ upvotes, or the subreddit ` +
        'may be empty, private, or full of text/video posts.'
    );
    return null;
  }

  const randomIndex = Math.floor(Math.random() * candidates.length);
  return candidates[randomIndex];
}
