import {
  ActivityType,
  Client,
  Events,
  GatewayIntentBits,
  Routes,
} from 'discord.js';
import { Agent } from 'undici';
import { config } from '../config';
import { registerCommands } from './registerCommands';
import { handleInteractionCreate } from './events/interactionCreate';
import { startScheduler } from '../scheduler';
import { logger } from '../utils/logger';

/**
 * Creates the Discord client and wires up all listeners.
 * We only need the "Guilds" intent because the bot only posts messages
 * and reads slash commands; it does not read normal chat messages.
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
    intents: [GatewayIntentBits.Guilds],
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

    // Show a custom status under the bot's name, like a user's custom status.
    try {
      readyClient.user.setPresence({
        status: 'online',
        activities: [
          {
            name: 'Custom Status',
            state: config.statusText,
            type: ActivityType.Custom,
          },
        ],
      });
    } catch (error) {
      logger.error('Could not set bot status', error);
    }

    try {
      await registerCommands(readyClient);
      startScheduler(readyClient);
    } catch (error) {
      logger.error('Startup failed', error);
    }
  });

  client.on(Events.InteractionCreate, handleInteractionCreate);
  client.on(Events.Error, (error) => logger.error('Discord client error', error));

  return client;
}
