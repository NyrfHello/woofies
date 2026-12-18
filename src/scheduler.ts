import cron from 'node-cron';
import type { Client } from 'discord.js';
import { config } from './config';
import { sendRandomPost } from './poster';
import { logger } from './utils/logger';

/**
 * Starts the repeating job that sends posts.
 *
 * config.postCron is a standard cron expression, for example:
 *   every 6 hours  ->  minute 0 of hours divisible by 6 (4 posts per day)
 *   9:00 and 21:00 ->  minute 0, hours 9 and 21
 * See .env.example for the exact strings.
 *
 * Handy tool to test expressions: https://crontab.guru
 */
export function startScheduler(client: Client): void {
  if (!cron.validate(config.postCron)) {
    logger.error(`Invalid POST_CRON expression: "${config.postCron}"`);
    return;
  }

  cron.schedule(config.postCron, async () => {
    logger.info('Scheduled post is starting...');

    try {
      const post = await sendRandomPost(client);
      if (!post) {
        logger.warn('Scheduled post skipped: no suitable post found.');
      }
    } catch (error) {
      // Catch here so one failure never stops the scheduler.
      logger.error('Scheduled post failed', error);
    }
  });

  logger.info(`Scheduler started with cron "${config.postCron}"`);
}
