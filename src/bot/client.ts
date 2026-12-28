import { Client, Events, GatewayIntentBits, Partials, Routes } from 'discord.js';
import { Agent } from 'undici';
import { config } from '../config.js';
import type { CreatorTransport } from '../creator/types.js';
import { startPresenceStatusSync } from './presence.js';
import { registerCommands } from './registerCommands.js';
import { handleInteractionCreate } from './events/interactionCreate.js';
import { startCreatorCheckins } from '../creatorCheckins.js';
import { logger } from '../utils/logger.js';
import {
  handleCreatorDmTyping,
  handleMessageCreate,
  initCreatorSleepDelivery,
} from './events/messageCreate.js';

function createDiscordCreatorTransport(readyClient: Client): CreatorTransport {
  return {
    isConnected: () => readyClient.isReady(),
    async sendText(text: string): Promise<void> {
      if (!config.creatorUserId) {
        throw new Error('BOT_CREATOR_ID is not configured');
      }
      const creator = await readyClient.users.fetch(config.creatorUserId);
      await creator.send({
        content: text,
        allowedMentions: { parse: [] },
      });
    },
    async hasCreatorRepliedSince(timestampMs: number): Promise<boolean> {
      if (!config.creatorUserId || timestampMs <= 0) {
        return false;
      }
      const creator = await readyClient.users.fetch(config.creatorUserId);
      const channel = await creator.createDM();
      const messages = await channel.messages.fetch({ limit: 10 });
      for (const message of messages.values()) {
        if (
          message.author.id === config.creatorUserId &&
          message.createdTimestamp > timestampMs
        ) {
          return true;
        }
      }
      return false;
    },
  };
}

/**
 * Creates the Discord client and wires up all listeners.
 * Message intents enable opt-in chat replies while keeping slash commands
 * and scheduled posts available.
 */
export function createClient(): Client {
  // Discord only allows 3 seconds to acknowledge a slash command. On a slow
  // connection, setting up a brand new HTTPS connection can take longer than
  // that, so keep the REST connection alive between requests.
  const restAgent = new Agent({
    keepAliveTimeout: 60_000,
    keepAliveMaxTimeout: 120_000,
  });

  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.DirectMessages,
      GatewayIntentBits.DirectMessageTyping,
      GatewayIntentBits.MessageContent,
    ],
    partials: [Partials.Channel],
    rest: { agent: restAgent },
  });

  // Runs once, right after the bot successfully connects to Discord.
  client.once(Events.ClientReady, async (readyClient) => {
    // Keep the REST connection warm with a tiny request every 30 seconds.
    // Errors are ignored here; normal requests will still report problems.
    const warmUp = () => {
      readyClient.rest.get(Routes.gateway()).catch(() => {});
    };
    warmUp();
    setInterval(warmUp, 30_000).unref();

    // Keep the custom status text from settings while auto-updating the status dot.
    try {
      startPresenceStatusSync(readyClient);
    } catch (error) {
      logger.error('Could not set bot status', error);
    }

    try {
      await registerCommands(readyClient);
    } catch (error) {
      logger.error('Command registration failed', error);
    }

    try {
      if (config.creatorUserId) {
        startCreatorCheckins(createDiscordCreatorTransport(readyClient));
        initCreatorSleepDelivery(readyClient);
      }
      logger.info('Bot is online');
    } catch (error) {
      logger.error('Startup failed', error);
    }
  });

  client.on(Events.InteractionCreate, handleInteractionCreate);
  client.on(Events.MessageCreate, (message) => {
    void handleMessageCreate(message, client).catch(() => {
      logger.error('AI message handler failed');
    });
  });
  client.on(Events.TypingStart, (typing) => {
    try {
      handleCreatorDmTyping(typing);
    } catch {
      logger.error('AI typing handler failed');
    }
  });
  client.on(Events.Error, (error) => logger.error('Discord client error', error));

  return client;
}
