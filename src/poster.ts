import {
  Client,
  ContainerBuilder,
  escapeMarkdown,
  MediaGalleryBuilder,
  MessageFlags,
  TextDisplayBuilder,
  type SendableChannels,
} from 'discord.js';
import { settings } from './settings.js';
import { recordPostSent } from './stats.js';
import {
  getRandomPost,
  searchRandomPost,
  type RedditPost,
} from './reddit.js';

/**
 * IDs of posts we already sent. Used to avoid posting the same meme twice.
 * This lives in memory, so it resets when the bot restarts. That is fine
 * for a small bot; later you could save this to a file or database.
 */
const recentPostIds = new Set<string>();
const MAX_REMEMBERED_POSTS = 100;

/** The last post sent, kept in memory so /lastpost can show it. */
export interface LastPostEntry {
  post: RedditPost;
  channelId: string | null;
  sentAt: number;
}

let lastPostOverall: LastPostEntry | null = null;
const lastPostByChannel = new Map<string, LastPostEntry>();

/** Remembers a post that was just sent for /lastpost. */
export function rememberLastPost(
  post: RedditPost,
  channelId: string | null
): void {
  const entry: LastPostEntry = {
    post,
    channelId,
    sentAt: Date.now(),
  };

  lastPostOverall = entry;
  if (channelId) {
    lastPostByChannel.set(channelId, entry);
  }
}

/** Gets the last post for a channel, falling back to the latest anywhere. */
export function getLastPost(channelId: string | null): LastPostEntry | null {
  if (channelId) {
    const fromChannel = lastPostByChannel.get(channelId);
    if (fromChannel) {
      return fromChannel;
    }
  }

  return lastPostOverall;
}

/** Picks one random item from an array. */
function pickRandom<T>(items: T[]): T {
  return items[Math.floor(Math.random() * items.length)];
}

/** Adds a post ID to the "already posted" list and keeps the list small. */
function rememberPost(postId: string): void {
  recentPostIds.add(postId);

  if (recentPostIds.size > MAX_REMEMBERED_POSTS) {
    const oldest = recentPostIds.values().next().value;
    if (oldest !== undefined) {
      recentPostIds.delete(oldest);
    }
  }
}

/**
 * What gets sent to Discord for a post.
 *
 * This uses Discord's "Components V2" message format. A Container with an
 * accent color gives us the Reddit-orange stripe around the card, and a
 * Media Gallery shows the post's image inside the card.
 */
export interface PostMessagePayload {
  flags: MessageFlags.IsComponentsV2;
  components: ContainerBuilder[];
}

/** Builds the visual card (orange container + text + media gallery). */
function buildPostCard(
  post: RedditPost,
  mediaUrl: string | null
): ContainerBuilder {
  const container = new ContainerBuilder().setAccentColor(0xff4500); // Reddit orange

  // Make the title safe for Discord markdown but keep it clickable.
  const title = escapeMarkdown(post.title.slice(0, 250))
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`## [${title}](${post.permalink})`)
  );

  if (mediaUrl) {
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems((item) =>
        item
          .setURL(mediaUrl)
          .setDescription(post.title.slice(0, 1024))
      )
    );
  }

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `-# r/${post.subreddit} • u/${post.author} • ${post.upvotes} upvotes`
    )
  );

  return container;
}

/** Builds the message for a post: its image in the orange card. */
export function buildPostMessage(post: RedditPost): PostMessagePayload {
  return {
    flags: MessageFlags.IsComponentsV2,
    components: [buildPostCard(post, post.imageUrl)],
  };
}

/** Builds a small test card for /testpost. */
export function buildTestMessage(): PostMessagePayload {
  const container = new ContainerBuilder().setAccentColor(0xff4500);

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      '## Test card\nIf you can see this, the bot can send cards in this channel.'
    )
  );

  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
  };
}

/**
 * Fetches a random usable post from one subreddit and remembers it.
 * Returns null if no usable post was found.
 */
export async function fetchRandomPost(
  subreddit: string,
  avoidPostId?: string
): Promise<RedditPost | null> {
  const excludedIds = avoidPostId
    ? new Set([...recentPostIds, avoidPostId])
    : recentPostIds;
  const post = await getRandomPost(subreddit, excludedIds);

  if (!post) {
    return null;
  }

  rememberPost(post.id);
  return post;
}

/** Fetches a random matching post from a subreddit and remembers it. */
export async function fetchSearchPost(
  subreddit: string,
  keyword: string
): Promise<RedditPost | null> {
  const post = await searchRandomPost(subreddit, keyword, recentPostIds);

  if (!post) {
    return null;
  }

  rememberPost(post.id);
  return post;
}

/** Fetches a random post without remembering it (used by /preview). */
export async function previewRandomPost(
  subreddit: string
): Promise<RedditPost | null> {
  return getRandomPost(subreddit, recentPostIds);
}

/** Fetches a random post from a random configured subreddit. */
export async function fetchConfiguredRandomPost(): Promise<RedditPost | null> {
  return fetchRandomPost(pickRandom(settings.subreddits));
}

/**
 * Sends a random post from a random configured subreddit to any
 * channel-like destination (server channel or a DM).
 */
export async function sendRandomPostToChannel(
  channel: SendableChannels
): Promise<RedditPost | null> {
  const post = await fetchConfiguredRandomPost();

  if (!post) {
    return null;
  }

  await channel.send(buildPostMessage(post));
  rememberLastPost(post, channel.id);
  recordPostSent();

  return post;
}

/**
 * Fetches a random post from a random configured subreddit
 * and sends it to the scheduled-posts channel.
 */
export async function sendRandomPost(
  client: Client,
  channelId: string = settings.channelId
): Promise<RedditPost | null> {
  const channel = await client.channels.fetch(channelId);

  if (!channel || !channel.isSendable()) {
    throw new Error(`Channel ${channelId} was not found or cannot receive messages`);
  }

  return sendRandomPostToChannel(channel);
}
