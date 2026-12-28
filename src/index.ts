import { config } from './config.js';
import { closeCreatorMemory } from './ai/creatorChat.js';
import { stopPendingSleepReplies } from './ai/sleepQueue.js';
import { stopCreatorDmEngine } from './creator/dmEngine.js';
import { stopCreatorCheckins } from './creatorCheckins.js';
import { logger } from './utils/logger.js';

/**
 * Entry point. Selects WhatsApp (`mainmode=1`) or Discord (`mainmode=2`, default)
 * with dynamic imports so only the active platform library is loaded.
 */
async function main(): Promise<void> {
  let shuttingDown = false;
  let stopPlatform: () => Promise<void> | void = () => {};

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info(`Received ${signal}; shutting down`);
    stopCreatorDmEngine();
    stopPendingSleepReplies();
    stopCreatorCheckins();
    try {
      await stopPlatform();
    } catch (error) {
      logger.error('Error during platform shutdown', error);
    }
    closeCreatorMemory();
    process.exit(0);
  };

  process.on('SIGINT', () => { void shutdown('SIGINT'); });
  process.on('SIGTERM', () => { void shutdown('SIGTERM'); });

  if (config.mainMode === 'whatsapp') {
    const { startWhatsAppBot, stopWhatsAppBot } = await import('./wa/client.js');
    stopPlatform = () => stopWhatsAppBot();
    await startWhatsAppBot();
    return;
  }

  const [{ createClient }, { stopPresenceStatusSync }] = await Promise.all([
    import('./bot/client.js'),
    import('./bot/presence.js'),
  ]);
  const client = createClient();
  stopPlatform = () => {
    stopPresenceStatusSync();
    client.destroy();
  };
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
