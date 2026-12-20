import { ActivityType, Client, Events, GatewayIntentBits } from 'discord.js';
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
  const client = new Client({
    intents: [GatewayIntentBits.Guilds],
  });

  // Runs once, right after the bot successfully connects to Discord.
  client.once(Events.ClientReady, async (readyClient) => {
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
