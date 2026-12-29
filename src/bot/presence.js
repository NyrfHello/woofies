import { ActivityType } from 'discord.js';
import { getPartnerDayContext } from '../ai/schedule.js';
import { settings } from '../settings.js';
import { logger } from '../utils/logger.js';

const PRESENCE_SYNC_INTERVAL_MS = 15 * 60_000;

/** @type {Record<import('../ai/schedule.js').DayPhase, import('discord.js').PresenceStatusData>} */
const PHASE_STATUS_MAP = {
  santai: 'online',
  transisi: 'idle',
  larut: 'idle',
  sibuk: 'idle',
  tidur: 'invisible',
};

/** @type {ReturnType<typeof setInterval> | null} */
let syncTimer = null;

/**
 * Returns the presence dot status matching Masha's current WIB schedule.
 *
 * @param {number} [now]
 * @returns {import('discord.js').PresenceStatusData}
 */
export function getScheduledPresenceStatus(now = Date.now()) {
  return PHASE_STATUS_MAP[getPartnerDayContext(now).dayPhase];
}

/**
 * Updates the custom status text while matching the scheduled presence dot.
 *
 * @param {import('discord.js').Client} client
 * @param {string} text
 * @returns {void}
 */
export function applyBotStatus(client, text) {
  client.user?.setPresence({
    status: getScheduledPresenceStatus(),
    activities: [
      {
        name: 'Custom Status',
        state: text,
        type: ActivityType.Custom,
      },
    ],
  });
}

/** @param {import('discord.js').Client} client */
function syncPresence(client) {
  try {
    applyBotStatus(client, settings.statusText);
  } catch (error) {
    logger.error('Could not sync bot presence status', error);
  }
}

/**
 * Auto-updates the presence dot every 15 minutes while keeping status text static.
 *
 * @param {import('discord.js').Client} client
 * @returns {void}
 */
export function startPresenceStatusSync(client) {
  stopPresenceStatusSync();
  syncPresence(client);
  syncTimer = setInterval(() => syncPresence(client), PRESENCE_SYNC_INTERVAL_MS);
  syncTimer.unref?.();
}

/**
 * Stops the periodic presence sync timer during shutdown.
 *
 * @returns {void}
 */
export function stopPresenceStatusSync() {
  if (syncTimer) {
    clearInterval(syncTimer);
    syncTimer = null;
  }
}
