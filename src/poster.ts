import {
  Client,
  ContainerBuilder,
  escapeMarkdown,
  MediaGalleryBuilder,
  MessageFlags,
  TextDisplayBuilder,
  type AttachmentBuilder,
  type SendableChannels,
} from 'discord.js';
import { config } from './config';
import { buildGifAttachment, buildVideoAttachment } from './media';
import { getRandomPost, type RedditPost } from './reddit';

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

/**
 * What gets sent to Discord for a post.
 *
 * This uses Discord's "Components V2" message format instead of a normal
 * embed, because normal embeds cannot play videos. A Container with an
 * accent color gives us the Reddit-orange stripe around the card, and a
 * Media Gallery shows images, animated GIFs, and videos inside the card.
 */
export interface PostMessagePayload {
  flags: MessageFlags.IsComponentsV2;
  components: ContainerBuilder[];
  files?: AttachmentBuilder[];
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

/**
 * Builds what gets sent to Discord for a post:
 * - Images: shown in the card's media gallery.
 * - GIFs: downloaded and attached so Discord animates them reliably.
 *   If the original GIF can't be downloaded (for example it was removed
 *   or is too slow), the card shows Reddit's static preview picture instead.
 * - Videos: downloaded, given their sound with ffmpeg, and attached as an
 *   MP4 so they play right inside the card. If a video can't be downloaded
 *   (or is too big), the card shows the preview picture instead.
 */
export async function buildPostMessage(post: RedditPost): Promise<PostMessagePayload> {
  const files: AttachmentBuilder[] = [];
  let mediaUrl: string | null = post.imageUrl;

  if (post.kind === 'video') {
    const videoFile = await buildVideoAttachment(post);

    if (videoFile) {
      files.push(videoFile);
      mediaUrl = `attachment://${videoFile.name}`;
    } else {
      // Fall back to the preview picture in the card.
      mediaUrl = post.previewUrl ?? post.imageUrl;
    }
  } else if (post.kind === 'gif') {
    const gifFile = await buildGifAttachment(post);

    if (gifFile) {
      files.push(gifFile);
      mediaUrl = `attachment://${gifFile.name}`;
    } else {
      // The direct GIF link may return 404 or be too big/slow, so use
      // Reddit's preview picture instead of a link that might stay blank.
      mediaUrl = post.previewUrl;
    }
  }

  return {
    flags: MessageFlags.IsComponentsV2,
    components: [buildPostCard(post, mediaUrl)],
    ...(files.length > 0 ? { files } : {}),
  };
}

/**
 * Fetches a random usable post from one subreddit and remembers it.
 * Returns null if no usable post was found.
 */
export async function fetchRandomPost(
  subreddit: string
): Promise<RedditPost | null> {
  const post = await getRandomPost(subreddit, recentPostIds);

  if (!post) {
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
