import cron, { type ScheduledTask } from 'node-cron';
import type { Client } from 'discord.js';
import { sendRandomPost } from './poster.js';
import { settings } from './settings.js';
import { recordError } from './stats.js';
import { logger } from './utils/logger.js';

let client: Client | null = null;
let task: ScheduledTask | null = null;

/**
 * Runs one scheduled post. Skips if posting is paused or the bot is not ready.
 */
async function runScheduledPost(): Promise<void> {
  if (!client || settings.paused) {
    return;
  }

  try {
    await sendRandomPost(client, settings.channelId);
  } catch (error) {
    // Catch here so one failure never stops the scheduler.
    logger.error('Scheduled post failed', error);
    recordError('Failed to send scheduled post');
  }
}

/**
 * Stops the current cron job and starts a new one from the current settings.
 * Called at startup and whenever /setschedule, /pause, or /resume is used.
 */
export function reschedule(): void {
  if (task) {
    task.stop();
    task = null;
  }

  if (settings.paused) {
    return;
  }

  if (!cron.validate(settings.postCron)) {
    logger.error('Invalid post schedule in settings');
    return;
  }

  task = cron.schedule(settings.postCron, runScheduledPost, {
    timezone: settings.timezone,
  });
}

/**
 * Starts the repeating job that sends posts.
 *
 * settings.postCron is a standard cron expression, for example:
 *   every 6 hours  ->  minute 0 of hours divisible by 6 (4 posts per day)
 *   9:00 and 21:00 ->  minute 0, hours 9 and 21
 * See .env.example for the exact strings.
 *
 * Handy tool to test expressions: https://crontab.guru
 */
export function startScheduler(botClient: Client): void {
  client = botClient;
  reschedule();
}
