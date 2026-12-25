import { createClient } from './bot/client.js';
import { config } from './config.js';
import { closeCreatorMemory } from './ai/creatorChat.js';
import { stopPendingSleepReplies } from './ai/sleepQueue.js';
import { stopPresenceStatusSync } from './bot/presence.js';
import { stopCreatorCheckins } from './creatorCheckins.js';
import { logger } from './utils/logger.js';

/**
 * Entry point. Run with:
 *   npm run dev    (development, auto-restarts on file changes)
 *   npm run build && npm start   (production)
 */
async function main(): Promise<void> {
  const client = createClient();

  // Shut down cleanly when the process is stopped (Ctrl+C, Docker stop).
  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info(`Received ${signal}; shutting down`);
    stopPresenceStatusSync();
    stopPendingSleepReplies();
    stopCreatorCheckins();
    closeCreatorMemory();
    client.destroy();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  await client.login(config.token);
}

// Never let an unexpected error kill the bot silently.
process.on('unhandledRejection', (error) => {
  logger.error('Unhandled promise rejection', error);
});

main().catch((error) => {
  logger.error('Failed to start the bot', error);
  process.exit(1);
});
