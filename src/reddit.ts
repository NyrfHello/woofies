import { logger } from './utils/logger';

/** What kind of media a post contains. */
export type PostKind = 'image' | 'gif';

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
  /** Image/GIF URL. */
  imageUrl: string | null;
  /** Reddit's extra preview picture, used if a GIF file can't be sent. */
  previewUrl: string | null;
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
const ARCTIC_SHIFT_BY_ID_URL = 'https://arctic-shift.photon-reddit.com/api/posts/ids';

/** How many posts to ask for per request (Arctic Shift allows up to 100). */
const POSTS_PER_REQUEST = 100;

/** How many recent posts to collect before picking one (10 pages = 1000). */
const MAX_POSTS_TO_SEARCH = 1000;

/**
 * Only ask for the fields we need. This makes each request much faster and
 * smaller. Preview pictures are fetched later, only for the chosen GIF.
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

const IMAGE_EXTENSION = /\.(jpg|jpeg|png|gif|webp)(\?.*)?$/i;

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

/** Looks up one post to get its preview picture and permalink. */
async function fetchPostDetails(id: string): Promise<any | null> {
  try {
    const json = await fetchArcticShift(
      `${ARCTIC_SHIFT_BY_ID_URL}?ids=${encodeURIComponent(id)}`
    );
    return Array.isArray(json.data) ? json.data[0] ?? null : null;
  } catch (error) {
    logger.error('Could not fetch post details', error);
    return null;
  }
}

interface PostMedia {
  kind: PostKind;
  imageUrl: string | null;
  previewUrl: string | null;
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
 * Works out what media a post has and where to find it.
 * Only images and GIFs are supported. Returns null for everything else
 * (text posts, external links, videos, ...).
 */
function extractMedia(raw: any): PostMedia | null {
  // Normal images and GIFs. Check these first: Reddit also gives GIF
  // posts a video preview, but the original .gif URL is what we want
  // so Discord animates it.
  const isImagePost =
    (raw.post_hint === 'image' && typeof raw.url === 'string') ||
    (typeof raw.url === 'string' && IMAGE_EXTENSION.test(raw.url));

  if (isImagePost) {
    const url = String(raw.url);
    return {
      kind: /\.gif(\?.*)?$/i.test(url) ? 'gif' : 'image',
      imageUrl: url,
      previewUrl: getPreviewImage(raw),
    };
  }

  // Videos and other media types are skipped.
  return null;
}

/** Converts Reddit's raw JSON into our small RedditPost object. */
function toRedditPost(raw: any): RedditPost | null {
  const media = extractMedia(raw);

  if (!media) {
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
    ...media,
    upvotes: Number(raw.ups ?? raw.score ?? 0),
  };
}

/** GIFs need Reddit's preview URL in case the original file can't be sent. */
async function addGifPreview(post: RedditPost): Promise<RedditPost> {
  if (post.kind !== 'gif') {
    return post;
  }

  const raw = await fetchPostDetails(post.id);
  if (!raw) {
    return post;
  }

  return toRedditPost(raw) ?? post;
}

/**
 * Gets one random post from a subreddit that has an image or GIF
 * and was not posted recently.
 *
 * How it works:
 *   1. download up to 1000 recent posts (10 pages) from the subreddit
 *   2. throw away posts with fewer than 100 upvotes, posts without media,
 *      and posts we already sent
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
      return addGifPreview(tierCandidates[randomIndex]);
    }
  }

  const randomIndex = Math.floor(Math.random() * candidates.length);
  return addGifPreview(candidates[randomIndex]);
}
