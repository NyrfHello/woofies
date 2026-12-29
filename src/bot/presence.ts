import { ActivityType, type Client, type PresenceStatusData } from 'discord.js';
import { getPartnerDayContext, type DayPhase } from '../ai/schedule.js';
import { settings } from '../settings.js';
import { logger } from '../utils/logger.js';

const PRESENCE_SYNC_INTERVAL_MS = 15 * 60_000;

const PHASE_STATUS_MAP: Record<DayPhase, PresenceStatusData> = {
  santai: 'online',
  transisi: 'idle',
  larut: 'idle',
  sibuk: 'idle',
  tidur: 'invisible',
};

let syncTimer: ReturnType<typeof setInterval> | null = null;

/** Returns the presence dot status matching Masha's current WIB schedule. */
export function getScheduledPresenceStatus(
  now = Date.now()
): PresenceStatusData {
  return PHASE_STATUS_MAP[getPartnerDayContext(now).dayPhase];
}

/** Updates the custom status text while matching the scheduled presence dot. */
export function applyBotStatus(client: Client, text: string): void {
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

function syncPresence(client: Client): void {
  try {
    applyBotStatus(client, settings.statusText);
  } catch (error) {
    logger.error('Could not sync bot presence status', error);
  }
}

/** Auto-updates the presence dot every 15 minutes while keeping status text static. */
export function startPresenceStatusSync(client: Client): void {
  stopPresenceStatusSync();
  syncPresence(client);
  syncTimer = setInterval(() => syncPresence(client), PRESENCE_SYNC_INTERVAL_MS);
  syncTimer.unref?.();
}

/** Stops the periodic presence sync timer during shutdown. */
export function stopPresenceStatusSync(): void {
  if (syncTimer) {
    clearInterval(syncTimer);
    syncTimer = null;
  }
}
