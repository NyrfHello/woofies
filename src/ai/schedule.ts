import { readFileSync } from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from '../utils/atomicWrite.js';
import { logger } from '../utils/logger.js';

export type ScheduleState = 'free' | 'busy' | 'sleep';
export type DayPhase = 'tidur' | 'sibuk' | 'transisi' | 'santai' | 'larut';

export interface PartnerDayContext {
  dateKey: string;
  timeWib: string;
  dayName: string;
  isWeekend: boolean;
  schedule: ScheduleState;
  dayPhase: DayPhase;
  activity: string;
  dailyEvent: string;
}

export const HOUR_MS = 60 * 60_000;
export const WIB_OFFSET_MS = 7 * HOUR_MS;
export const BUSY_AFTERNOON_END_WIB_HOUR = 17;
export const SLEEP_IGNORE_CHANCE = 0.7;

const MINUTE_MS = 60_000;
const DAY_MS = 24 * HOUR_MS;
const BEDTIME_MIN_WIB_MINUTES = 22 * 60 + 40; // 22:40 WIB
const BEDTIME_MAX_WIB_MINUTES = 23 * 60 + 20; // 23:20 WIB
const WAKE_MIN_WIB_MINUTES = 6 * 60; // 06:00 WIB
const WAKE_MAX_WIB_MINUTES = 6 * 60 + 20; // 06:20 WIB
const BUSY_DELAY_MIN_MS = 1 * MINUTE_MS;
const BUSY_DELAY_MAX_MS = 5 * MINUTE_MS;
const ACTIVE_BUSY_DELAY_MIN_MS = 15_000;
const ACTIVE_BUSY_DELAY_MAX_MS = 60_000;
const SLEEP_DELAY_MIN_MS = 2 * MINUTE_MS;
const SLEEP_DELAY_MAX_MS = 8 * MINUTE_MS;
const ACTIVE_SLEEP_DELAY_MIN_MS = 30_000;
const ACTIVE_SLEEP_DELAY_MAX_MS = 120_000;
const SLEEP_DEFER_JITTER_MS = 10 * MINUTE_MS;
const MAX_STORED_NIGHTS = 10;

export interface SleepWindow {
  sleepStartAt: number;
  sleepEndAt: number;
}

interface SleepScheduleState {
  nights: Record<string, SleepWindow>;
}

let cachedSleepState: SleepScheduleState | null = null;
let loadedSleepPath: string | null = null;

const DAY_NAMES_ID = [
  'Minggu',
  'Senin',
  'Selasa',
  'Rabu',
  'Kamis',
  'Jumat',
  'Sabtu',
] as const;

const WEEKDAY_EVENTS = [
  'habis belanja perlengkapan sekretariat bareng anak himpunan, sempat hampir nyelipin boneka kecil ke keranjang sebelum ditahan mereka',
  'baru nyetok teh melati dan peach tea buat di ruang sekretariat biar anak-anak nggak minum kopi terus',
  'pas rapat sempat nge-blank sebentar liatin kucing lewat di luar jendela, untung notulennya tetap rapi semua',
  "tadi chat sama Alisa/Alya, udah digodain suruh manggil 'Kakak' dulu tapi dia tetep gengsi nolak mentah-mentah",
  'berkas acara himpunan baru aja beres rapi sebelum deadline, bahu agak pegal tapi lega banget',
  'sempat salah masuk ruang kelas beberapa detik terus keluar lagi sambil senyum sok tenang padahal malu sendiri',
  'tadi di kantin hampir salah ambil gelas teh punya teman gara-gara bengong',
  'lupa bawa payung pas langit mendung, untung hujannya turun pas udah sampai di dalam gedung',
  'tadi sempat nemenin adik tingkat yang stres tugas buat nenangin diri sambil minum teh bareng',
  'jadwal kuliah hari ini lumayan padat, tapi masih bisa dijalanin pelan-pelan',
  'tadi nemu gantungan kunci bentuk beruang lucu di jalan pulang, lagi nahan diri biar nggak balik lagi buat beli',
  'anak himpunan kaget berkasnya udah beres duluan—mereka suka lupa di balik muka santai ini kerjanya rapi',
] as const;

const WEEKEND_EVENTS = [
  'tadi pagi beresin kamar kos sambil nata ulang koleksi boneka di kasur biar rapi lagi',
  'habis mampir toko barang lucu, niatnya cuma lihat-lihat tapi ujungnya pulang bawa gantungan kunci gemas',
  'tadi ngobrol sama Alisa/Alya, dia lagi terlalu serius sama targetnya jadi sempat aku hibur pelan-pelan',
  'lagi nyobain seduh teh varian baru yang kemarin dibeli, aromanya bikin kamar adem banget',
  'niatnya mau ngerapiin catatan tapi malah ketiduran siang sambil meluk guling',
  'tadi jalan sore cari camilan, anginnya adem banget bikin betah di luar',
  'lagi iseng buka-buka chat lama sambil rebahan dan senyum sendiri',
  'cuaca mendung dari siang, paling enak emang bikin teh hangat terus santai di kos',
] as const;

const URGENT_OR_TECHNICAL_PATTERN =
  /```|\b(?:capek|cape|lelah|sedih|nangis|galau|stres|stress|panik|cemas|depresi|curhat|serius|masalah|sakit|pusing|mual|demam|sesak|pingsan|kecelakaan|ambulans|ambulance|911|119|bunuh\s+diri|suicide|self[\s-]*harm|overdose|igd|rumah\s+sakit|darurat|urgent|emergency|tolong|bantuin|help|error|bug|crash|debug|coding|ngoding|code|kode|script|server|deploy|docker|nginx|ssh|database|sqlite|sql|git|compile|typecheck|regex|query|math|rumus|matematika|endpoint)\b|\b(?:api\s+key|rest\s+api|http\s+\d{3}|error\s+\d{3})\b|\b(?:server|bot)\s+down\b/i;
const URGENT_CASE_SENSITIVE_API = /\bAPI\b/;
const URGENT_FALSE_POSITIVE_PATTERN =
  /\b(?:ga|gak|nggak|ndak|enggak|tidak|bukan|tanpa)\s+masalah\b|\b(?:ga|gak|nggak|ndak|enggak|tidak|bukan|udah\s+ga|udah\s+gak|udah\s+nggak)\s+(?:error|bug|crash|serius|stres|stress|panik|cemas|sakit|pusing|mual|demam|capek|cape|lelah|sedih)\b|\bkode\s+(?:promo|voucher|diskon|referral|pos|otp|unik|redeem)\b|\bdress\s+code\b|\bserius\s+(?:wkwk|haha|hehe|nih|banget\s+sih|bgt\s+sih)\b|\b(?:korek|kompor|bara|unggun)\s+api\b|\bapi\s+unggun\b|\btakut\s+(?:ketinggalan|kehabisan|telat)\b/gi;

function getWibDate(now: number): Date {
  return new Date(now + WIB_OFFSET_MS);
}

function pickDailyEvent(dateKey: string, isWeekend: boolean): string {
  const pool = isWeekend ? WEEKEND_EVENTS : WEEKDAY_EVENTS;
  let hash = 0;
  for (let index = 0; index < dateKey.length; index += 1) {
    hash = (hash * 31 + dateKey.charCodeAt(index)) >>> 0;
  }
  return pool[hash % pool.length];
}

function getSleepStateFile(): string {
  return path.resolve(process.cwd(), 'data', 'creator-sleep.json');
}

function isValidSleepWindow(value: unknown): value is SleepWindow {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.sleepStartAt === 'number' &&
    Number.isFinite(candidate.sleepStartAt) &&
    candidate.sleepStartAt > 0 &&
    typeof candidate.sleepEndAt === 'number' &&
    Number.isFinite(candidate.sleepEndAt) &&
    candidate.sleepEndAt > candidate.sleepStartAt
  );
}

function loadSleepState(filePath: string): SleepScheduleState {
  try {
    const raw = readFileSync(filePath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return { nights: {} };
    }
    const rawNights = (parsed as Record<string, unknown>).nights;
    if (!rawNights || typeof rawNights !== 'object') {
      return { nights: {} };
    }
    const nights: Record<string, SleepWindow> = {};
    for (const [key, window] of Object.entries(rawNights as Record<string, unknown>)) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(key) && isValidSleepWindow(window)) {
        nights[key] = window;
      }
    }
    return { nights };
  } catch {
    return { nights: {} };
  }
}

function saveSleepState(filePath: string, state: SleepScheduleState): void {
  try {
    writeFileAtomic(filePath, `${JSON.stringify(state, null, 2)}\n`);
  } catch {
    logger.error('Could not save creator sleep schedule');
  }
}

function getSleepState(): { state: SleepScheduleState; filePath: string } {
  const filePath = getSleepStateFile();
  if (loadedSleepPath !== filePath || !cachedSleepState) {
    cachedSleepState = loadSleepState(filePath);
    loadedSleepPath = filePath;
  }
  return { state: cachedSleepState, filePath };
}

function formatWibDateKey(year: number, monthIndex: number, day: number): string {
  const normalized = new Date(Date.UTC(year, monthIndex, day));
  const y = normalized.getUTCFullYear();
  const m = String(normalized.getUTCMonth() + 1).padStart(2, '0');
  const d = String(normalized.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function randIntInclusive(min: number, max: number): number {
  return min + Math.floor(Math.random() * (max - min + 1));
}

function wibMinutesToTimestamp(
  year: number,
  monthIndex: number,
  day: number,
  totalMinutes: number
): number {
  return Date.UTC(year, monthIndex, day, 0, totalMinutes, 0) - WIB_OFFSET_MS;
}

function getNightWindow(
  year: number,
  monthIndex: number,
  day: number
): SleepWindow {
  const nightKey = formatWibDateKey(year, monthIndex, day);
  const { state, filePath } = getSleepState();
  const existing = state.nights[nightKey];
  if (existing) {
    return existing;
  }

  const sleepStartMin = randIntInclusive(
    BEDTIME_MIN_WIB_MINUTES,
    BEDTIME_MAX_WIB_MINUTES
  );
  const wakeMin = randIntInclusive(WAKE_MIN_WIB_MINUTES, WAKE_MAX_WIB_MINUTES);
  const window: SleepWindow = {
    sleepStartAt: wibMinutesToTimestamp(year, monthIndex, day, sleepStartMin),
    sleepEndAt: wibMinutesToTimestamp(year, monthIndex, day + 1, wakeMin),
  };

  state.nights[nightKey] = window;

  // Keep only recent/upcoming nights so the JSON file stays tiny.
  const cutoff = Math.min(Date.now(), window.sleepStartAt) - 2 * DAY_MS;
  const kept = Object.entries(state.nights)
    .filter(([, entry]) => entry.sleepEndAt >= cutoff)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(-MAX_STORED_NIGHTS);
  state.nights = Object.fromEntries(kept);
  saveSleepState(filePath, state);

  return window;
}

/** Returns the persisted randomized sleep window covering the given instant. */
export function getSleepWindow(now = Date.now()): SleepWindow {
  const wib = getWibDate(now);
  const year = wib.getUTCFullYear();
  const month = wib.getUTCMonth();
  const date = wib.getUTCDate();
  const minutes = wib.getUTCHours() * 60 + wib.getUTCMinutes();
  if (minutes < WAKE_MAX_WIB_MINUTES) {
    const yesterday = getNightWindow(year, month, date - 1);
    if (now < yesterday.sleepEndAt) {
      return yesterday;
    }
  }
  return getNightWindow(year, month, date);
}

/** True when the given timestamp falls inside that night's randomized sleep window (22:40–23:20 → 06:00–06:20 WIB). */
export function isWithinSleepHours(now = Date.now()): boolean {
  const window = getSleepWindow(now);
  return now >= window.sleepStartAt && now < window.sleepEndAt;
}

/** Returns the randomized wakeup timestamp (06:00–06:20 WIB) for the active/upcoming night. */
export function nextSleepEndAt(now = Date.now()): number {
  const window = getSleepWindow(now);
  if (now < window.sleepEndAt) {
    return window.sleepEndAt;
  }
  const wib = getWibDate(now);
  return getNightWindow(
    wib.getUTCFullYear(),
    wib.getUTCMonth(),
    wib.getUTCDate()
  ).sleepEndAt;
}

/** Morning delivery time for deferred sleep replies (0–10 min after randomized wakeup). */
export function getSleepDeferAt(now = Date.now()): number {
  return (
    nextSleepEndAt(now) + Math.floor(Math.random() * (SLEEP_DEFER_JITTER_MS + 1))
  );
}

/** Rolls whether Masha sleeps through a non-urgent DM during sleep hours (70%). */
export function shouldIgnoreWhileSleeping(): boolean {
  return Math.random() < SLEEP_IGNORE_CHANCE;
}

/** True during year-end break: Dec 18–31 (last 2 weeks) and Jan 1–5 (first 5 days) in WIB. */
function isYearBreakDate(wib: Date): boolean {
  const month = wib.getUTCMonth(); // 0 = Jan, 11 = Dec
  const date = wib.getUTCDate();
  return (month === 11 && date >= 18) || (month === 0 && date <= 5);
}

/** True when the WIB date uses the free/weekend schedule (Sat/Sun or year-end break). */
function isFreeDayWib(wib: Date): boolean {
  const day = wib.getUTCDay();
  return day === 0 || day === 6 || isYearBreakDate(wib);
}

/**
 * Returns the daily creator-DM schedule state in WIB:
 * - `sleep`: randomized each night (22:40–23:20 → 06:00–06:20)
 * - `busy`: Mon–Fri 09:00–12:00 & 13:00–17:00 (excluding Dec 18–Jan 5 break)
 * - `free`: all other hours, weekends, and Dec 18–Jan 5 break
 */
export function getCurrentSchedule(now = Date.now()): ScheduleState {
  if (isWithinSleepHours(now)) {
    return 'sleep';
  }

  const wib = getWibDate(now);
  if (isFreeDayWib(wib)) {
    return 'free';
  }
  const hour = wib.getUTCHours();
  const isBusyHour =
    (hour >= 9 && hour < 12) || (hour >= 13 && hour < BUSY_AFTERNOON_END_WIB_HOUR);

  return isBusyHour ? 'busy' : 'free';
}

/** Returns Masha's WIB schedule, day phase, activity, and deterministic daily event. */
export function getPartnerDayContext(now = Date.now()): PartnerDayContext {
  const wib = getWibDate(now);
  const year = wib.getUTCFullYear();
  const month = String(wib.getUTCMonth() + 1).padStart(2, '0');
  const date = String(wib.getUTCDate()).padStart(2, '0');
  const day = wib.getUTCDay();
  const hour = wib.getUTCHours();
  const minute = wib.getUTCMinutes();
  const timeFloat = hour + minute / 60;
  const isWeekend = isFreeDayWib(wib);
  const dateKey = `${year}-${month}-${date}`;
  const dayName = DAY_NAMES_ID[day] ?? '';
  const timeWib = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')} WIB`;
  const schedule = getCurrentSchedule(now);

  let dayPhase: DayPhase = 'santai';
  let activity = 'lagi santai di kos sambil minum teh';

  if (schedule === 'sleep') {
    dayPhase = 'tidur';
    activity = 'lagi tidur nyenyak';
  } else if (isWeekend) {
    if (timeFloat < 10.5) {
      dayPhase = 'santai';
      activity = 'baru bangun santai, bikin teh hangat dan beresin kamar kos';
    } else if (timeFloat < 16) {
      dayPhase = 'transisi';
      activity =
        'lagi di luar sebentar belanja stok teh/kebutuhan kos atau main sama Alisa/Alya';
    } else if (timeFloat < 22) {
      dayPhase = 'santai';
      activity =
        'santai di kos, rebahan sambil peluk boneka, denger lagu, atau baca santai';
    } else {
      dayPhase = 'larut';
      activity =
        'udah di kasur, lampu redup, mulai ngantuk tapi masih betah bales chat';
    }
  } else if (hour < 9) {
    dayPhase = 'transisi';
    activity = 'baru bangun, nyeduh teh hangat, siap-siap atau perjalanan ke kampus';
  } else if (hour < 12) {
    dayPhase = 'sibuk';
    activity = 'lagi kuliah pagi, cuma bisa curi-curi lihat HP di sela kelas';
  } else if (hour < 13) {
    dayPhase = 'santai';
    activity = 'istirahat siang, makan pelan sambil minum es teh di kantin';
  } else if (hour < BUSY_AFTERNOON_END_WIB_HOUR) {
    dayPhase = 'sibuk';
    activity =
      'kelas siang atau lagi di sekretariat himpunan ngurus surat dan notulen';
  } else if (hour < 19) {
    dayPhase = 'transisi';
    activity =
      'baru pulang ke kos, habis mandi, lagi nyeduh teh hangat buat nenangin badan';
  } else if (hour < 22) {
    dayPhase = 'santai';
    activity =
      'santai di kos, rebahan sambil peluk boneka atau denger lagu pelan';
  } else {
    dayPhase = 'larut';
    activity =
      'udah di kasur, minum teh chamomile, mulai ngantuk tapi masih mau nemenin chat';
  }

  return {
    dateKey,
    timeWib,
    dayName,
    isWeekend,
    schedule,
    dayPhase,
    activity,
    dailyEvent: pickDailyEvent(dateKey, isWeekend),
  };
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
  const sanitized = text.replace(URGENT_FALSE_POSITIVE_PATTERN, ' ');
  return (
    URGENT_CASE_SENSITIVE_API.test(sanitized) ||
    URGENT_OR_TECHNICAL_PATTERN.test(sanitized)
  );
}

/** Random extra wait before starting to type in creator DMs (shorter during active chat). */
export function getScheduleDelayMs(
  schedule: ScheduleState,
  isActiveChat = false
): number {
  if (schedule === 'busy') {
    const min = isActiveChat ? ACTIVE_BUSY_DELAY_MIN_MS : BUSY_DELAY_MIN_MS;
    const max = isActiveChat ? ACTIVE_BUSY_DELAY_MAX_MS : BUSY_DELAY_MAX_MS;
    return min + Math.floor(Math.random() * (max - min + 1));
  }
  if (schedule === 'sleep') {
    const min = isActiveChat ? ACTIVE_SLEEP_DELAY_MIN_MS : SLEEP_DELAY_MIN_MS;
    const max = isActiveChat ? ACTIVE_SLEEP_DELAY_MAX_MS : SLEEP_DELAY_MAX_MS;
    return min + Math.floor(Math.random() * (max - min + 1));
  }
  return 0;
}

/** System-prompt block describing Masha's day, activity, and rhythm (creator DM only). */
export function buildSchedulePrompt(context: PartnerDayContext): string {
  const lines = [
    `[Hari Masha — ${context.dayName}, ${context.timeWib}]`,
    `- Status: ${context.dayPhase} (${context.activity}).`,
    `- Kejadian hari ini: ${context.dailyEvent}.`,
    '- Sebutkan aktivitas/kejadian hari ini cuma kalau pas atau ditanya. Jangan bilang "sesuai jadwalku".',
  ];

  if (context.schedule === 'busy') {
    lines.push(
      '- Sekarang jam sibuk kuliah/sekretariat: balas ekstra singkat (3–10 kata cukup), tetap hangat tapi nggak panjang lebar.',
      '- OVERRIDE: kalau dia lagi capek, sedih, curhat serius, darurat, atau nanya hal teknis (coding/server/math), langsung kesampingkan kondisi sibuk ini dan balas dengan penuh/membantu.'
    );
  } else if (context.schedule === 'sleep') {
    lines.push(
      '- Sekarang sudah jam tidur (sudah malam / dini hari), kamu kayak baru kebangun sebentar buat ngecek HP: balas setengah ngantuk dan super singkat (2–6 kata cukup), lembut dan hangat.',
      '- OVERRIDE: kalau dia lagi capek, sedih, curhat serius, darurat, atau nanya hal teknis (coding/server/math), langsung kesampingkan kondisi ngantuk ini dan balas dengan penuh/membantu.'
    );
  } else if (context.dayPhase === 'larut') {
    lines.push(
      '- Sudah larut malam dan mulai ngantuk: nada lebih pelan, lembut, sedikit manja, jangan terlalu rame.'
    );
  }

  return lines.join('\n');
}
