import { config } from './config';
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
  nsfw: boolean;
}

// Reddit asks API clients to identify themselves.
// Change the username part to your own Reddit username.
const USER_AGENT = 'woofies-discord-bot/1.0 (by /u/your_reddit_name)';

const IMAGE_EXTENSION = /\.(jpg|jpeg|png|gif|webp)(\?.*)?$/i;

/** Waits for the given number of milliseconds. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Calls Reddit's public "random post" endpoint for one subreddit.
 * No login or API key needed.
 */
async function fetchRandomFromSubreddit(subreddit: string): Promise<any | null> {
  const url = `https://www.reddit.com/r/${subreddit}/random.json?limit=1`;

  const response = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT },
  });

  if (!response.ok) {
    throw new Error(`Reddit responded with ${response.status} for r/${subreddit}`);
  }

  const json: any = await response.json();

  // Reddit usually returns an array with one "Listing" object,
  // but sometimes just the object itself. Handle both.
  const listing = Array.isArray(json) ? json[0] : json;
  const post = listing?.data?.children?.[0]?.data;

  return post ?? null;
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
    nsfw: Boolean(raw.over_18),
  };
}

/**
 * Gets one random post from a subreddit that has an image and was
 * not posted recently.
 *
 * Reddit's random endpoint sometimes returns text/video/NSFW posts,
 * so we simply retry a few times until we get something usable.
 */
export async function getRandomPost(
  subreddit: string,
  recentPostIds: Set<string>,
  options: { allowNsfw?: boolean } = {},
  maxTries = 5
): Promise<RedditPost | null> {
  // Use the value passed in by the caller, or the .env default (ALLOW_NSFW).
  const allowNsfw = options.allowNsfw ?? config.allowNsfw;

  for (let attempt = 1; attempt <= maxTries; attempt++) {
    try {
      const raw = await fetchRandomFromSubreddit(subreddit);

      if (!raw) {
        continue;
      }

      const post = toRedditPost(raw);

      if (post.nsfw && !allowNsfw) {
        logger.warn(`Skipping NSFW post ${post.id} from r/${subreddit}`);
        continue;
      }

      if (!post.imageUrl) {
        logger.warn(`Skipping post ${post.id} from r/${subreddit} (no image)`);
        continue;
      }

      if (recentPostIds.has(post.id)) {
        logger.warn(`Skipping duplicate post ${post.id} from r/${subreddit}`);
        continue;
      }

      return post;
    } catch (error) {
      logger.error(`Attempt ${attempt}/${maxTries} failed for r/${subreddit}`, error);
      // Small pause before retrying, so we don't hammer Reddit.
      await sleep(1000);
    }
  }

  return null;
}
