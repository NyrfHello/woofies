import { config } from '../config.js';
import { bumpCreatorHistoryCutoff } from '../ai/creatorChat.js';
import { getCurrentMood } from '../ai/mood.js';
import { getPartnerDayContext } from '../ai/schedule.js';
import { hasPendingSleepReply } from '../ai/sleepQueue.js';
import {
  getCreatorCheckinStatus,
  getCreatorSilentHours,
  refreshCreatorCheckins,
} from '../creatorCheckins.js';
import { saveSettings, settings } from '../settings.js';
import { logger } from '../utils/logger.js';

export type WaSecretCommand =
  | { name: 'help' }
  | { name: 'status' }
  | { name: 'checkins'; arg?: 'on' | 'off' }
  | { name: 'cutoff' }
  | { name: 'ping' };

export interface WaCommandContext {
  sendReply(text: string): Promise<void>;
  isConnected(): boolean;
  startedAtMs: number;
}

const CHECKINS_CMD_PATTERN = /^!checkins(?:\s+(on|off))?$/i;

/**
 * Strictly matches only allowlisted creator `!` admin commands so normal chat
 * (e.g. `"!?"`, `"!kaget"`, `"!status kamu"`) keeps flowing to the AI untouched.
 */
export function matchWaSecretCommand(text: string): WaSecretCommand | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('!')) {
    return null;
  }

  const lower = trimmed.toLowerCase();
  if (lower === '!help') return { name: 'help' };
  if (lower === '!status') return { name: 'status' };
  if (lower === '!cutoff') return { name: 'cutoff' };
  if (lower === '!ping') return { name: 'ping' };

  const checkinsMatch = CHECKINS_CMD_PATTERN.exec(trimmed);
  if (checkinsMatch) {
    const arg = checkinsMatch[1]?.toLowerCase();
    if (arg === 'on' || arg === 'off') {
      return { name: 'checkins', arg };
    }
    return { name: 'checkins' };
  }

  return null;
}

function formatUptime(startedAtMs: number): string {
  const totalSeconds = Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

function formatWibTime(timestampMs: number): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return '-';
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(timestampMs));
  return `${parts} WIB`;
}

function formatCheckinsLine(): string {
  const st = getCreatorCheckinStatus();
  if (!st.enabled) {
    return 'checkins: off';
  }
  if (!st.configured) {
    return 'checkins: on (belom terkonfigurasi)';
  }
  if (st.quietUntilReply) {
    return `checkins: paused (${st.quietReason ?? 'quiet'})`;
  }
  if (st.awaitingReply && st.followUpAt > 0) {
    return `checkins: on (follow-up ~${formatWibTime(st.followUpAt)})`;
  }
  if (st.nextCheckinAt > 0) {
    return `checkins: on (berikutnya ~${formatWibTime(st.nextCheckinAt)})`;
  }
  return 'checkins: on';
}

/**
 * Executes a secret creator-only `!` command without touching `memory.db`,
 * `noteCreatorMessage()`, `sleepQueue`, or `lastCreatorBotReplyAt`.
 */
export async function executeWaSecretCommand(
  cmd: WaSecretCommand,
  ctx: WaCommandContext
): Promise<void> {
  if (cmd.name === 'help') {
    await ctx.sendReply(
      [
        'command rahasia:',
        '- !status',
        '- !checkins [on|off]',
        '- !cutoff',
        '- !ping',
        '- !help',
      ].join('\n')
    );
    return;
  }

  if (cmd.name === 'ping') {
    await ctx.sendReply(`pong (${formatUptime(ctx.startedAtMs)})`);
    return;
  }

  if (cmd.name === 'status') {
    const day = getPartnerDayContext();
    const mood = getCurrentMood({ silentHours: getCreatorSilentHours() });
    await ctx.sendReply(
      [
        `mode: ${config.mainMode} (${ctx.isConnected() ? 'connected' : 'disconnected'})`,
        `jadwal: ${day.schedule} / ${day.dayPhase} (${day.timeWib})`,
        `mood: ${mood}`,
        formatCheckinsLine(),
        `sleepQueue: ${hasPendingSleepReply() ? 'pending' : 'kosong'}`,
        `uptime: ${formatUptime(ctx.startedAtMs)}`,
      ].join('\n')
    );
    return;
  }

  if (cmd.name === 'checkins') {
    // Bare `!checkins` is strictly read-only to prevent accidental toggles.
    if (!cmd.arg) {
      await ctx.sendReply(formatCheckinsLine());
      return;
    }
    settings.creatorCheckinsEnabled = cmd.arg === 'on';
    saveSettings();
    refreshCreatorCheckins();
    await ctx.sendReply(formatCheckinsLine());
    return;
  }

  if (cmd.name === 'cutoff') {
    await ctx.sendReply('lagi merangkum memory dulu ya, tunggu bentar...');
    try {
      const result = await bumpCreatorHistoryCutoff();
      await ctx.sendReply(
        `cutoff diperbarui: ${result.summarizedCount} pesan dirangkum (summary ${result.summaryLength} karakter).`
      );
    } catch (error) {
      logger.error('WA !cutoff command failed');
      const message =
        error instanceof Error && /not enabled|already in progress/i.test(error.message)
          ? error.message
          : 'gagal memperbarui cutoff memory sekarang, coba lagi nanti.';
      await ctx.sendReply(message);
    }
  }
}
