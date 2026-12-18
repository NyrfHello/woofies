import { Client, EmbedBuilder } from 'discord.js';
import { config } from './config';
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

/**
 * Fetches a random usable post from one subreddit and remembers it.
 * Returns null if no usable post was found.
 *
 * options.allowNsfw defaults to the ALLOW_NSFW value in .env.
 */
export async function fetchRandomPost(
  subreddit: string,
  options: { allowNsfw?: boolean } = {}
): Promise<RedditPost | null> {
  logger.info(`Fetching a random post from r/${subreddit}...`);

  const post = await getRandomPost(subreddit, recentPostIds, options);

  if (!post) {
    logger.warn(`Could not find a usable post in r/${subreddit}`);
    return null;
  }

  rememberPost(post.id);
  return post;
}

/**
 * Fetches a random post from a random configured subreddit
 * and sends it to a Discord channel as an embed card.
 */
export async function sendRandomPost(
  client: Client,
  channelId: string = config.channelId
): Promise<RedditPost | null> {
  const channel = await client.channels.fetch(channelId);

  if (!channel || !channel.isSendable()) {
    throw new Error(`Channel ${channelId} was not found or cannot receive messages`);
  }

  const subreddit = pickRandom(config.subreddits);
  const post = await fetchRandomPost(subreddit);

  if (!post) {
    return null;
  }

  await channel.send({ embeds: [buildPostEmbed(post)] });
  logger.info(`Sent post ${post.id} from r/${post.subreddit} to channel ${channelId}`);

  return post;
}
