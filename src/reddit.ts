import { recordPostFetchFailure } from './stats.js';
import { logger } from './utils/logger.js';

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
const ARCTIC_SHIFT_BY_ID_URL = 'https://arctic-shift.photon-reddit.com/api/posts/ids';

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

/** How many times to retry when the archive API has a network problem. */
const MAX_TRIES = 3;

// Identify the bot to the API. Change the username part if you like.
const USER_AGENT = 'woofies-discord-bot/1.0 (by /u/your_reddit_name)';

const IMAGE_EXTENSION = /\.(jpg|jpeg|png|webp)(\?.*)?$/i;
const GIF_EXTENSION = /\.gif(\?.*)?$/i;

/** How long to wait when checking whether an image link still works. */
const IMAGE_CHECK_TIMEOUT_MS = 10_000;

/** How many random image links to test before giving up. */
const MAX_IMAGE_CHECKS = 10;

/** Waits for the given number of milliseconds. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Checks whether an image link still works.
 *
 * Some archived posts point at images that Reddit has since removed, so the
 * link returns 404. Discord would then show a blank/broken image. We ask for
 * only the first byte to keep this cheap, then cancel the download.
 */
async function isImageAvailable(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        'User-Agent': USER_AGENT,
        Range: 'bytes=0-0',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(IMAGE_CHECK_TIMEOUT_MS),
    });

    const contentType = (
      response.headers.get('content-type') ?? ''
    ).toLowerCase();

    // We only need the headers, so stop the download immediately.
    if (response.body) {
      await response.body.cancel().catch(() => {});
    }

    return (
      response.ok &&
      contentType.startsWith('image/') &&
      !contentType.startsWith('image/gif')
    );
  } catch {
    // Timeouts and network errors count as "not usable".
    return false;
  }
}

/** Returns a shuffled copy of an array, so picks stay random. */
function shuffle<T>(items: T[]): T[] {
  const result = [...items];

  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }

  return result;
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

export interface SubredditSummary {
  /** How many recent posts the archive returned. */
  checked: number;
  /** How many of those are still-image posts Woofies could use. */
  imagePosts: number;
}

/** Quick check used by /health to see if the archive API responds. */
export async function checkArchiveHealth(): Promise<{
  ok: boolean;
  latencyMs: number;
}> {
  const startedAt = Date.now();

  try {
    const response = await fetch(
      `${ARCTIC_SHIFT_URL}?subreddit=aww&limit=1&fields=id`,
      {
        headers: { 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(6000),
      }
    );

    if (!response.ok) {
      return { ok: false, latencyMs: Date.now() - startedAt };
    }

    const json: any = await response.json();
    return {
      ok: Array.isArray(json.data),
      latencyMs: Date.now() - startedAt,
    };
  } catch {
    return { ok: false, latencyMs: Date.now() - startedAt };
  }
}

/** Checks whether a subreddit has recent image posts in the archive. */
export async function getSubredditSummary(
  subreddit: string
): Promise<SubredditSummary | null> {
  try {
    const json = await fetchArcticShift(
      `${ARCTIC_SHIFT_URL}?subreddit=${encodeURIComponent(subreddit)}` +
        `&limit=${POSTS_PER_REQUEST}&sort=desc&fields=${SEARCH_FIELDS}`
    );
    const rawPosts = Array.isArray(json.data) ? json.data : [];
    const imagePosts = rawPosts
      .map(toRedditPost)
      .filter((post: RedditPost | null) => post !== null).length;

    return { checked: rawPosts.length, imagePosts };
  } catch (error) {
    logger.error('Could not fetch subreddit info', error);
    return null;
  }
}

/** Fetches one post by its Reddit ID. Returns null if missing or not a still image. */
export async function getPostById(id: string): Promise<RedditPost | null> {
  try {
    const json = await fetchArcticShift(
      `${ARCTIC_SHIFT_BY_ID_URL}?ids=${encodeURIComponent(id)}`
    );
    const raw = Array.isArray(json.data) ? json.data[0] : null;
    const post = raw ? toRedditPost(raw) : null;

    if (!post) {
      return null;
    }

    return (await isImageAvailable(post.imageUrl)) ? post : null;
  } catch (error) {
    logger.error('Could not fetch post by id', error);
    recordPostFetchFailure();
    return null;
  }
}

async function getRandomPostMatching(
  subreddit: string,
  recentPostIds: Set<string>,
  titleIncludes: string | null = null
): Promise<RedditPost | null> {
  let rawPosts: any[];

  try {
    rawPosts = await fetchRecentPosts(subreddit);
  } catch (error) {
    logger.error('Could not fetch posts', error);
    recordPostFetchFailure();
    return null;
  }

  const candidates = rawPosts
    .map(toRedditPost)
    .filter((post): post is RedditPost => {
      if (!post) return false;
      if (recentPostIds.has(post.id)) return false;
      if (
        titleIncludes &&
        !post.title.toLowerCase().includes(titleIncludes)
      ) {
        return false;
      }
      return true;
    });

  if (candidates.length === 0) {
    return null;
  }

  const postsToTry = shuffle(candidates).slice(0, MAX_IMAGE_CHECKS);

  for (const post of postsToTry) {
    if (await isImageAvailable(post.imageUrl)) {
      return post;
    }
  }

  return null;
}

/**
 * Gets one random image post from a subreddit that was not posted recently.
 *
 * How it works:
 *   1. download up to 1000 recent posts (10 pages) from the subreddit
 *   2. throw away posts without a still image (GIFs and videos are skipped)
 *      and posts we already sent
 *   3. try up to 10 of the remaining posts in random order, checking that
 *      each image link still works (some archived links are dead)
 *   4. return the first working post, or null if none work
 */
export async function getRandomPost(
  subreddit: string,
  recentPostIds: Set<string>
): Promise<RedditPost | null> {
  return getRandomPostMatching(subreddit, recentPostIds);
}

/** Gets a random still-image post whose title includes the keyword. */
export async function searchRandomPost(
  subreddit: string,
  keyword: string,
  recentPostIds: Set<string>
): Promise<RedditPost | null> {
  const needle = keyword.trim().toLowerCase();
  if (!needle) {
    return null;
  }
  return getRandomPostMatching(subreddit, recentPostIds, needle);
}
