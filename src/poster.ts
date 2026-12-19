import {
  Client,
  EmbedBuilder,
  type AttachmentBuilder,
  type SendableChannels,
} from 'discord.js';
import { config } from './config';
import { buildVideoAttachment } from './media';
import { getRandomPost, type RedditPost } from './reddit';
import { logger } from './utils/logger';

/**
 * IDs of posts we already sent. Used to avoid posting the same meme twice.
 * This lives in memory, so it resets when the bot restarts. That is fine
 * for a small bot; later you could save this to a file or database.
 */
const recentPostIds = new Set<string>();
const MAX_REMEMBERED_POSTS = 100;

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

/** Builds the Discord embed card that shows the Reddit post. */
export function buildPostEmbed(post: RedditPost): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setTitle(post.title.slice(0, 250)) // Discord titles max out at 256 characters
    .setURL(post.permalink)
    .setColor(0xff4500) // Reddit orange stripe
    .setFooter({
      text: `r/${post.subreddit} • u/${post.author} • ${post.upvotes} upvotes`,
    });

  if (post.imageUrl) {
    embed.setImage(post.imageUrl);
  }

  return embed;
}

export interface PostMessagePayload {
  embeds: EmbedBuilder[];
  files?: AttachmentBuilder[];
}

/**
 * Builds what gets sent to Discord for a post:
 * - Images and GIFs: the embed card with the picture inside.
 * - Videos: the embed card plus the video attached as an MP4 so it plays
 *   inline. If the video can't be downloaded (or is too big), the card
 *   shows the preview picture instead.
 */
export async function buildPostMessage(post: RedditPost): Promise<PostMessagePayload> {
  const embed = buildPostEmbed(post);

  if (post.kind === 'video') {
    const videoFile = await buildVideoAttachment(post);

    if (videoFile) {
      // The attached video already shows what's happening, so remove
      // the static preview image from the card.
      embed.setImage(null);
      return { embeds: [embed], files: [videoFile] };
    }
  }

  return { embeds: [embed] };
}

/**
 * Fetches a random usable post from one subreddit and remembers it.
 * Returns null if no usable post was found.
 */
export async function fetchRandomPost(
  subreddit: string
): Promise<RedditPost | null> {
  logger.info(`Fetching a random post from r/${subreddit}...`);

  const post = await getRandomPost(subreddit, recentPostIds);

  if (!post) {
    logger.warn(`Could not find a usable post in r/${subreddit}`);
    return null;
  }

  rememberPost(post.id);
  return post;
}

/** Fetches a random post from a random configured subreddit. */
export async function fetchConfiguredRandomPost(): Promise<RedditPost | null> {
  return fetchRandomPost(pickRandom(config.subreddits));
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

  await channel.send(await buildPostMessage(post));
  logger.info(
    `Sent ${post.kind} post ${post.id} from r/${post.subreddit} to channel ${channel.id}`
  );

  return post;
}

/**
 * Fetches a random post from a random configured subreddit
 * and sends it to the scheduled-posts channel.
 */
export async function sendRandomPost(
  client: Client,
  channelId: string = config.channelId
): Promise<RedditPost | null> {
  const channel = await client.channels.fetch(channelId);

  if (!channel || !channel.isSendable()) {
    throw new Error(`Channel ${channelId} was not found or cannot receive messages`);
  }

  return sendRandomPostToChannel(channel);
}
