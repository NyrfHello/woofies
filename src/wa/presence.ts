export const WA_SANTAI_ACTIVE_PRE_OPEN_MS = [15_000, 45_000] as const;
export const WA_SANTAI_COLD_PRE_OPEN_MS = [60_000, 180_000] as const;
export const WA_URGENT_PRE_OPEN_MS = [1_000, 2_500] as const;
export const WA_ACTIVE_AFTER_READ_MS = [7_000, 12_000] as const;
export const WA_COLD_AFTER_READ_MS = [10_000, 30_000] as const;
export const WA_URGENT_AFTER_READ_MS = [2_000, 5_000] as const;
export const WA_ONLINE_LINGER_MS = [20_000, 45_000] as const;
export const WA_PROACTIVE_COMPOSING_MS = [12_000, 22_000] as const;
export const WA_COMPOSING_REFRESH_MS = 8_000;

export function randomInRange([min, max]: readonly [number, number]): number {
  return min + Math.floor(Math.random() * (max - min + 1));
}

export function getWaPreOpenDelayMs(
  isUrgent: boolean,
  isActiveChat: boolean
): number {
  if (isUrgent) {
    return randomInRange(WA_URGENT_PRE_OPEN_MS);
  }
  return randomInRange(
    isActiveChat ? WA_SANTAI_ACTIVE_PRE_OPEN_MS : WA_SANTAI_COLD_PRE_OPEN_MS
  );
}

export function getWaAfterReadPauseMs(
  isUrgent: boolean,
  isActiveChat: boolean
): number {
  if (isUrgent) {
    return randomInRange(WA_URGENT_AFTER_READ_MS);
  }
  return randomInRange(
    isActiveChat ? WA_ACTIVE_AFTER_READ_MS : WA_COLD_AFTER_READ_MS
  );
}

/**
 * Manages WhatsApp "burst online" presence (`available`/`unavailable`) with a
 * reference counter so overlapping replies and check-ins never flip offline
 * mid-typing, and never pop online solely because the creator started typing.
 */
export class WaPresenceController {
  private readonly sendPresence: (
    status: 'available' | 'unavailable'
  ) => Promise<void>;
  private readonly enabled: boolean;
  private activeSessions = 0;
  private online = false;
  private lingerTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    sendPresence: (status: 'available' | 'unavailable') => Promise<void>,
    enabled: boolean
  ) {
    this.sendPresence = sendPresence;
    this.enabled = enabled;
  }

  private clearLinger(): void {
    if (this.lingerTimer) {
      clearTimeout(this.lingerTimer);
      this.lingerTimer = null;
    }
  }

  private async safeSend(status: 'available' | 'unavailable'): Promise<void> {
    try {
      await this.sendPresence(status);
    } catch {
      // Transient presence failures must never break message delivery.
    }
  }

  private scheduleOffline(lingerMs: number): void {
    this.clearLinger();
    if (!this.enabled || !this.online) return;
    if (lingerMs <= 0) {
      void this.markOfflineNow();
      return;
    }
    this.lingerTimer = setTimeout(() => {
      this.lingerTimer = null;
      if (this.activeSessions === 0) {
        void this.markOfflineNow();
      }
    }, lingerMs);
    this.lingerTimer.unref?.();
  }

  /** Marks an active open/read/type/send session; holds `available` until `endSession()`. */
  async beginSession(): Promise<void> {
    if (!this.enabled) return;
    this.activeSessions += 1;
    this.clearLinger();
    if (!this.online) {
      this.online = true;
      await this.safeSend('available');
    }
  }

  /** Ends one session; starts the 20–45s offline linger only when `activeSessions === 0`. */
  endSession(lingerMs = randomInRange(WA_ONLINE_LINGER_MS)): void {
    if (!this.enabled) return;
    this.activeSessions = Math.max(0, this.activeSessions - 1);
    if (this.activeSessions === 0 && this.online) {
      this.scheduleOffline(lingerMs);
    }
  }

  /** Extends the offline linger while the creator is typing ONLY if already `available`. */
  holdWhileCreatorTyping(lingerMs = randomInRange(WA_ONLINE_LINGER_MS)): void {
    if (!this.enabled || !this.online || this.activeSessions > 0) return;
    this.scheduleOffline(lingerMs);
  }

  isOnline(): boolean {
    return this.online;
  }

  /** True only while actively reading/typing/sending (NOT during offline linger). */
  isInActiveSession(): boolean {
    return this.activeSessions > 0;
  }

  async markOfflineNow(): Promise<void> {
    this.clearLinger();
    this.activeSessions = 0;
    if (!this.enabled || !this.online) return;
    this.online = false;
    await this.safeSend('unavailable');
  }

  stop(): void {
    this.clearLinger();
    this.activeSessions = 0;
    this.online = false;
  }
}

export interface ProactiveComposingOptions {
  durationMs: number;
  refreshMs?: number;
  sleepFn?: (ms: number) => Promise<void>;
  sendComposing: () => Promise<void>;
  sendPaused: () => Promise<void>;
  shouldCancel: () => boolean;
}

/**
 * Simulates 12–22s of `composing`, refreshing every 8s so WhatsApp's ~10s
 * indicator stays alive, and stops immediately if cancelled.
 */
export async function runProactiveComposing(
  options: ProactiveComposingOptions
): Promise<boolean> {
  const refreshMs = options.refreshMs ?? WA_COMPOSING_REFRESH_MS;
  const sleepFn =
    options.sleepFn ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  let remaining = Math.max(0, options.durationMs);
  let untilRefresh = 0;

  try {
    while (remaining > 0) {
      if (options.shouldCancel()) {
        return false;
      }
      if (untilRefresh <= 0) {
        await options.sendComposing();
        untilRefresh = refreshMs;
        if (options.shouldCancel()) {
          return false;
        }
      }
      const step = Math.min(remaining, untilRefresh, 500);
      await sleepFn(step);
      remaining -= step;
      untilRefresh -= step;
    }
    return !options.shouldCancel();
  } finally {
    await options.sendPaused();
  }
}
