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
  /** Direct image URL. */
  imageUrl: string;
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
 * We download recent posts from a subreddit and pick one at random.
 */
const ARCTIC_SHIFT_URL = 'https://arctic-shift.photon-reddit.com/api/posts/search';

/** How many posts to ask for per request (Arctic Shift allows up to 100). */
const POSTS_PER_REQUEST = 100;

/** How many recent posts to collect before picking one (10 pages = 1000). */
const MAX_POSTS_TO_SEARCH = 1000;

/**
 * Only ask for the fields we need. This makes each request faster and
 * smaller.
 */
const SEARCH_FIELDS =
  'id,title,author,subreddit,url,post_hint,score,created_utc';

/**
 * Upvote tiers, tried from highest to lowest. The bot uses the first tier
 * that has a matching post; if none do, it falls back to 100+ upvotes.
 */
const UPVOTE_TIERS = [10000, 7500, 5000, 2500, 1000];

/** Last-resort minimum when no post fits any upvote tier. */
const MIN_UPVOTES = 100;

/** How many times to retry when the archive API has a network problem. */
const MAX_TRIES = 3;

// Identify the bot to the API. Change the username part if you like.
const USER_AGENT = 'woofies-discord-bot/1.0 (by /u/your_reddit_name)';

const IMAGE_EXTENSION = /\.(jpg|jpeg|png|webp)(\?.*)?$/i;
const GIF_EXTENSION = /\.gif(\?.*)?$/i;

/** Waits for the given number of milliseconds. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Calls the archive API, retrying a few times if the network fails. */
async function fetchArcticShift(url: string): Promise<any> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
    try {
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

      return json;
    } catch (error) {
      lastError = error;
      logger.error(`Attempt ${attempt}/${MAX_TRIES} failed`, error);

      if (attempt < MAX_TRIES) {
        // Small pause before retrying, so we don't hammer the API.
        await sleep(1000);
      }
    }
  }

  throw lastError;
}

/**
 * Downloads one page of newest posts from a subreddit.
 * Passing "before" asks for posts older than that timestamp.
 */
async function fetchPostPage(
  subreddit: string,
  before: number | null
): Promise<any[]> {
  let url =
    `${ARCTIC_SHIFT_URL}?subreddit=${encodeURIComponent(subreddit)}` +
    `&limit=${POSTS_PER_REQUEST}&sort=desc&fields=${SEARCH_FIELDS}`;

  if (before !== null) {
    url += `&before=${before}`;
  }

  const json = await fetchArcticShift(url);
  return Array.isArray(json.data) ? json.data : [];
}

/**
 * Downloads up to 1000 recent posts from one subreddit so the bot has a big
 * pool to pick from, instead of only the newest 100.
 */
async function fetchRecentPosts(subreddit: string): Promise<any[]> {
  const posts: any[] = [];
  const seenIds = new Set<string>();
  let before: number | null = null;

  while (posts.length < MAX_POSTS_TO_SEARCH) {
    let page: any[];

    try {
      page = await fetchPostPage(subreddit, before);
    } catch (error) {
      // Keep whatever we already got if an older page fails.
      if (posts.length === 0) {
        throw error;
      }
      break;
    }

    if (page.length === 0) {
      break;
    }

    let added = 0;

    for (const post of page) {
      const id = String(post.id);
      if (seenIds.has(id)) continue;
      seenIds.add(id);
      posts.push(post);
      added++;
    }

    // Stop if the page added nothing new (avoids repeating forever).
    if (added === 0) {
      break;
    }

    const oldest = Number(page[page.length - 1]?.created_utc);
    if (!Number.isFinite(oldest)) {
      break;
    }

    before = oldest - 1;

    if (page.length < POSTS_PER_REQUEST) {
      break;
    }
  }

  return posts;
}

/**
 * Returns the post's image URL, or null if the post is not a normal
 * image (GIFs, videos, text posts, and external links are skipped).
 */
function extractImageUrl(raw: any): string | null {
  if (typeof raw.url !== 'string') {
    return null;
  }

  const url = raw.url;

  // GIF posts are skipped for now; only still images are posted.
  if (GIF_EXTENSION.test(url)) {
    return null;
  }

  if (raw.post_hint === 'image' || IMAGE_EXTENSION.test(url)) {
    return url;
  }

  return null;
}

/** Converts Reddit's raw JSON into our small RedditPost object. */
function toRedditPost(raw: any): RedditPost | null {
  const imageUrl = extractImageUrl(raw);

  if (!imageUrl) {
    return null;
  }

  let permalink = `https://www.reddit.com/r/${raw.subreddit}/comments/${raw.id}`;

  if (typeof raw.permalink === 'string') {
    permalink = raw.permalink.startsWith('http')
      ? raw.permalink
      : `https://www.reddit.com${raw.permalink}`;
  }

  return {
    id: String(raw.id),
    title: String(raw.title),
    author: String(raw.author),
    subreddit: String(raw.subreddit),
    permalink,
    imageUrl,
    upvotes: Number(raw.ups ?? raw.score ?? 0),
  };
}

/**
 * Gets one random image post from a subreddit that has 100+ upvotes
 * and was not posted recently.
 *
 * How it works:
 *   1. download up to 1000 recent posts (10 pages) from the subreddit
 *   2. throw away posts with fewer than 100 upvotes, posts without a still
 *      image (GIFs and videos are skipped), and posts we already sent
 *   3. try upvote tiers from highest to lowest (10000, 7500, 5000, 2500,
 *      then 1000) and use the first tier that has matching posts
 *   4. if no tier matches, fall back to 100+ posts
 *   5. pick one of the matching posts at random
 */
export async function getRandomPost(
  subreddit: string,
  recentPostIds: Set<string>
): Promise<RedditPost | null> {
  let rawPosts: any[];

  try {
    rawPosts = await fetchRecentPosts(subreddit);
  } catch (error) {
    logger.error('Could not fetch posts', error);
    return null;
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

  // Try each upvote tier from highest to lowest. If none match, use 100+.
  for (const tier of UPVOTE_TIERS) {
    const tierCandidates = candidates.filter((post) => post.upvotes >= tier);

    if (tierCandidates.length > 0) {
      const randomIndex = Math.floor(Math.random() * tierCandidates.length);
      return tierCandidates[randomIndex];
    }
  }

  const randomIndex = Math.floor(Math.random() * candidates.length);
  return candidates[randomIndex];
}
