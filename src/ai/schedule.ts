export type ScheduleState = 'free' | 'busy' | 'sleep';

export const HOUR_MS = 60 * 60_000;
export const WIB_OFFSET_MS = 7 * HOUR_MS;
export const SLEEP_START_WIB_HOUR = 23;
export const SLEEP_END_WIB_HOUR = 6;
export const BUSY_AFTERNOON_END_WIB_HOUR = 17;

const MINUTE_MS = 60_000;
const BUSY_DELAY_MIN_MS = 1 * MINUTE_MS;
const BUSY_DELAY_MAX_MS = 5 * MINUTE_MS;
const SLEEP_DELAY_MIN_MS = 2 * MINUTE_MS;
const SLEEP_DELAY_MAX_MS = 8 * MINUTE_MS;

const URGENT_OR_TECHNICAL_PATTERN =
  /```|\b(?:capek|cape|lelah|sedih|nangis|galau|stres|stress|panik|takut|cemas|depresi|curhat|serius|masalah|sakit|pusing|mual|demam|igd|rumah\s+sakit|darurat|urgent|emergency|tolong|bantuin|help|error|bug|crash|debug|coding|ngoding|code|kode|script|server|deploy|docker|nginx|ssh|database|sqlite|sql|api|git|build|compile|typecheck|regex|query|math|rumus|hitung|matematika)\b|\b(?:server|bot|lagi)\s+down\b/i;

function getWibDate(now: number): Date {
  return new Date(now + WIB_OFFSET_MS);
}

/** True when the given timestamp falls in sleep/quiet hours (23:00–06:00 WIB). */
export function isWithinSleepHours(now = Date.now()): boolean {
  const hour = getWibDate(now).getUTCHours();
  return hour >= SLEEP_START_WIB_HOUR || hour < SLEEP_END_WIB_HOUR;
}

/** Returns the next 06:00 WIB timestamp after a moment inside sleep hours. */
export function nextSleepEndAt(now = Date.now()): number {
  const wib = getWibDate(now);
  const dayOffset = wib.getUTCHours() >= SLEEP_START_WIB_HOUR ? 1 : 0;
  return (
    Date.UTC(
      wib.getUTCFullYear(),
      wib.getUTCMonth(),
      wib.getUTCDate() + dayOffset,
      SLEEP_END_WIB_HOUR,
      0,
      0
    ) - WIB_OFFSET_MS
  );
}

/**
 * Returns the daily creator-DM schedule state in WIB:
 * - `sleep`: every day 23:00–06:00
 * - `busy`: Mon–Fri 09:00–12:00 & 13:00–17:00
 * - `free`: all other hours and weekends
 */
export function getCurrentSchedule(now = Date.now()): ScheduleState {
  if (isWithinSleepHours(now)) {
    return 'sleep';
  }

  const wib = getWibDate(now);
  const day = wib.getUTCDay();
  const hour = wib.getUTCHours();
  const isWeekday = day >= 1 && day <= 5;
  const isBusyHour =
    (hour >= 9 && hour < 12) || (hour >= 13 && hour < BUSY_AFTERNOON_END_WIB_HOUR);

  return isWeekday && isBusyHour ? 'busy' : 'free';
}

/** Returns 17:00 WIB on the same WIB calendar day (end of afternoon busy slot). */
export function getAfternoonBusyEndAt(now = Date.now()): number {
  const wib = getWibDate(now);
  return (
    Date.UTC(
      wib.getUTCFullYear(),
      wib.getUTCMonth(),
      wib.getUTCDate(),
      BUSY_AFTERNOON_END_WIB_HOUR,
      0,
      0
    ) - WIB_OFFSET_MS
  );
}

/** True when a message looks urgent, emotionally heavy, serious, or technical. */
export function isUrgentOrSeriousText(text: string): boolean {
  return URGENT_OR_TECHNICAL_PATTERN.test(text);
}

/** Random extra wait before starting to type in creator DMs. */
export function getScheduleDelayMs(schedule: ScheduleState): number {
  if (schedule === 'busy') {
    return (
      BUSY_DELAY_MIN_MS +
      Math.floor(Math.random() * (BUSY_DELAY_MAX_MS - BUSY_DELAY_MIN_MS + 1))
    );
  }
  if (schedule === 'sleep') {
    return (
      SLEEP_DELAY_MIN_MS +
      Math.floor(Math.random() * (SLEEP_DELAY_MAX_MS - SLEEP_DELAY_MIN_MS + 1))
    );
  }
  return 0;
}

/** Optional system-prompt guidance for non-free daily schedule states. */
export function buildSchedulePrompt(
  schedule: ScheduleState
): string | undefined {
  if (schedule === 'busy') {
    return `[Kondisi Waktu — JANGAN disebut atau dijelaskan]
- Sekarang lagi jam sibuk (kamu lagi nyambi aktivitas lain).
- Balas ekstra singkat (3–10 kata cukup), tetap hangat tapi nggak banyak nanya atau panjang lebar.
- Jangan bilang "sesuai jadwalku" atau "aku lagi sibuk banget". Tunjukkan lewat panjang chat aja.
- OVERRIDE: kalau dia lagi capek, sedih, curhat serius, darurat, atau nanya hal teknis (coding/server/math), langsung kesampingkan kondisi ini dan balas dengan penuh/membantu.`;
  }

  if (schedule === 'sleep') {
    return `[Kondisi Waktu — JANGAN disebut atau dijelaskan]
- Sekarang sudah jam tidur (tengah malam / dini hari). Kamu kayak baru kebangun sebentar buat ngecek HP.
- Balas setengah ngantuk dan super singkat (2–6 kata cukup), nada pelan, lembut, dan hangat.
- Jangan pernah bahas jadwal atau aturan ini.
- OVERRIDE: kalau dia lagi capek, sedih, curhat serius, darurat, atau nanya hal teknis (coding/server/math), langsung kesampingkan kondisi ini dan balas dengan penuh/membantu.`;
  }

  return undefined;
}
