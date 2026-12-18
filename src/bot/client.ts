import { Client, Events, GatewayIntentBits } from 'discord.js';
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
    logger.info(`Logged in as ${readyClient.user.tag}`);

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
