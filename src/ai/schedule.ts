import { readFileSync } from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from '../utils/atomicWrite.js';
import { logger } from '../utils/logger.js';

export type ScheduleState = 'free' | 'busy' | 'sleep';
export type DayPhase = 'tidur' | 'sibuk' | 'transisi' | 'santai' | 'larut';
export type EventSlot = 'siang' | 'malam';

export interface PartnerDayContext {
  dateKey: string;
  timeWib: string;
  dayName: string;
  isWeekend: boolean;
  schedule: ScheduleState;
  dayPhase: DayPhase;
  eventSlot: EventSlot;
  isSpontaneousOuting: boolean;
  activity: string;
  dailyEvent: string;
}

interface OutingScenario {
  outingActivity: string;
  postOutingActivity: string;
  eventText: string;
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

const SPONTANEOUS_OUTING_MOD = 6; // ~16.7% chance per day on free afternoon/evening windows
const PLAIN_SLOT_MOD = 5; // 20% uneventful slot chance

const WEEKDAY_SIANG_EVENTS = [
  'tadi pas jam kosong diajak main UNO bareng temen sekelas, rame banget sampai hampir lupa bel masuk',
  'diajak temen mampir beli es krim/jajanan di depan sekolah pas istirahat',
  'dimintain tolong nemenin temen nyari pulpen sama kado mendadak di toko dekat sekolah',
  'numpang neduh bareng temen gara-gara hujan deras pas jam pulang, ujungnya malah ngobrol ngalor-ngidul',
  'tiba-tiba diajak foto bareng sama temen-temen di lorong kelas abis jam pelajaran beres',
  'pas jam istirahat diajak tukeran bekal sama temen sebangku, lauknya ternyata lebih enak dari punyaku',
  'abis pelajaran terakhir tiba-tiba diajak temen mampir beli minuman manis di depan gerbang',
  'temen sekelas minta diajarin sedikit bagian catatan yang tadi kelewat, jadi ikutan ngulang bareng',
  'mau beli jajanan favorit di kantin, eh habis tepat pas giliran aku',
  'iket rambut/pulpen kesayangan sempat hilang, ternyata nyelip di kantong tas paling bawah',
  'ketemu kucing duduk santai di parkiran sekolah terus sempat keasyikan ngajak ngobrol bentar',
  'niat pulang cepet tapi kelamaan nunggu jemputan gara-gara jalanan macet',
  'sepatu yang baru dibersihin malah kena cipratan genangan air di jalan',
  'hampir bawa buku tulis yang salah ke sekolah pagi tadi, untung ketahuan pas baru keluar kamar',
  'tadi pas beli minum uang pasnya kurang receh seribu, untung nemu koin nyelip di saku rok/tas',
  'notulen rapat OSIS akhirnya beres rapi lebih cepet, bahu agak pegal tapi lega',
  'tadi salah masuk kelas beberapa detik terus keluar lagi sambil senyum sok tenang padahal malu sendiri',
  'sempat nge-blank sebentar liatin kucing lewat di luar jendela kelas padahal lagi nyatet pelajaran',
  'jadwal sekolah sama OSIS hari ini lumayan padat, tapi masih kejalanin pelan-pelan',
  'tadi sempat nahan ngantuk banget pas jam pelajaran siang yang kelasnya agak gerah',
  'diminta bantuin nyusun jadwal singkat buat acara sekolah bulan depan, lumayan seru tapi bikin pegal juga',
  "tadi ketemu adek di sekolah, udah digodain suruh manggil 'Kakak' dulu tapi tetep gengsi nolak",
  'tadi nemu gantungan kunci beruang lucu di jalan pulang sekolah, masih nahan diri biar nggak balik lagi buat beli',
  'sempat hampir salah ambil gelas minuman gara-gara bengong pas istirahat',
  'lupa bawa payung pas langit mendung pulang sekolah, untung hujannya turun pas udah sampai di rumah',
  'tadi sempat nemenin temen/adik kelas yang lagi stres soal tugas biar tenang lagi sebentar',
] as const;

const WEEKDAY_MALAM_EVENTS = [
  'lagi mager rebahan, tiba-tiba disuruh ke warung/minimarket dekat rumah buat beli kebutuhan dapur',
  'iseng bikin mi/telur sendiri buat camilan malam tapi agak kebanyakan air',
  'WiFi rumah sempat lemot belasan menit jadi cuma bisa bengong sambil dengerin lagu offline',
  'ketiduran sebentar sore tadi, pas bangun sempat bingung ini udah besok apa masih hari yang sama',
  'habis bantuin nyiapin meja makan bentar di rumah sebelum masuk kamar lagi',
  'baterai HP tadi sempet tinggal 6% gara-gara lupa colok charger pas balik dari sekolah',
  'lagi nyari judul lagu yang cuma inget nadanya doang tapi lupa liriknya',
  'keterusan nonton potongan video/series yang nggak sengaja lewat di beranda',
  'iseng coret-coret gambar kecil di halaman belakang buku catatan',
  'ganti wallpaper sama nata ulang layar HP karena bosan sama tampilan lama',
  'niat ngerapiin meja belajar, malah nemu barang lama terus berakhir nostalgia sebentar',
  'tadi niat cuma buka catatan 10 menit, malah keterusan nyusun stiker lucu di sampul buku',
  'sempet iseng lihat-lihat resep roti/kue simpel padahal bahannya belum tentu ada di dapur',
  'malam ini anginnya adem banget, enak cuma selimutan sambil buka chat santai',
  'habis mandi air hangat, badan yang tadi agak pegal jadi lumayan rileks',
  'tadi hujan turun pelan pas sore, suaranya bikin betah banget diem di kamar',
  'makan malam tadi lumayan lahap gara-gara abis kegiatan seharian terasa lebih lapar',
  'baru nyeduh teh chamomile hangat di kamar sambil santai sebentar sebelum tidur',
  'lagi nata ulang posisi boneka di kasur gara-gara tadi kesenggol berantakan',
  'sempat godain adek lewat chat rumah karena dia masih kelihatan serius banget',
  'stok teh melati di rumah tinggal sedikit, kepikiran besok-besok pengen nyari varian lain sekalian',
  'nemu stiker kecil lucu waktu beresin tempat pensil buat besok sekolah',
] as const;

const WEEKEND_SIANG_EVENTS = [
  'tiba-tiba diajak temen jajan seblak/es krim siang ini padahal niatnya cuma di rumah',
  'diajak temen mampir ke photobooth/toko kecil dekat rumah sebentar',
  'janjian ngerjain tugas bareng temen, tapi ujungnya kebanyakan ngobrol daripada nugas',
  'numpang neduh sebentar bareng temen gara-gara gerimis turun mendadak di jalan',
  'nemenin temen lihat-lihat buku/alat tulis di toko buku dekat rumah sebentar',
  'diajak temen jalan sore santai cari angin sambil beli jajanan kaki lima',
  'baterai HP sempat sisa dikit pas di luar gara-gara lupa bawa charger',
  'habis mampir beli camilan, antreannya lumayan panjang tapi untung dapat yang terakhir',
  'ketemu anak kucing di depan minimarket sampai betah diem beberapa menit',
  'niatnya cuma beli satu barang, eh pulang-pulang malah bawa jajanan tambahan',
  'sempat salah masuk gang pas cari warung jajanan baru, untung ketemu juga',
  'nyobain bikin resep camilan/minuman yang lewat di FYP tapi hasilnya biasa aja',
  'ketiduran siang sambil meluk guling padahal niatnya mau beresin catatan',
  'bantuin beresin dapur/rumah sebentar siang tadi, lumayan bikin capek dikit',
  'niat beresin kamar dari pagi, akhirnya baru mulai pas siang karena keburu rebahan',
  'habis jemur/beresin baju sendiri terus langsung rebahan lagi gara-gara cuaca agak panas',
  'siang ini rumah agak sepi jadi enak banget nyetel lagu agak keras sambil beres-beres',
  'habis mampir toko barang lucu dan pulang bawa gantungan kunci gemas',
  'ngobrol sama adek yang terlalu serius sama targetnya jadi sempat dihibur pelan-pelan',
  'nyobain seduh milk tea sendiri siang ini biar nggak jajan manis di luar terus',
] as const;

const WEEKEND_MALAM_EVENTS = [
  'lagi maraton nonton film/series ringan sambil ngemil santai di kamar',
  'keterusan scroll video lucu terus ketawa sendiri di kasur',
  'lagi dengerin playlist nostalgia pelan-pelan biar suasana makin adem',
  'iseng bongkar laci meja ketemu foto/stiker lama yang udah lama lupa disimpan',
  'WiFi sempat putus sebentar malam ini jadi akhirnya lanjut baca santai',
  'iseng nyari rekomendasi lagu baru buat nemenin rebahan malam',
  'lagi iseng nyobain filter foto/wallpaper lucu di HP buat koleksi sendiri',
  'sempat bingung mau nonton apa selama 20 menit, ujungnya malah nggak jadi nonton',
  'cuaca habis hujan bikin kamar adem banget, paling enak cuma selimutan',
  'makan malam agak telat tadi gara-gara kelamaan santai di kamar',
  'iseng masak camilan simpel malam-malam dan untung rasanya lumayan berhasil',
  'lagi iseng buka-buka chat lama sambil rebahan dan senyum sendiri',
  'suara jangkrik/hujan tipis di luar bikin suasananya tenang banget malam ini',
  'habis minum air hangat sambil ngurangin lihat layar biar mata nggak terlalu pegal',
  'nyobain seduh teh varian baru yang kemarin dibeli, aromanya bikin tenang banget',
  'habis beresin koleksi boneka di ujung kasur biar nggak desak-desakan pas tidur',
  'sempat ngobrol santai sebentar sama adek di ruang tengah sebelum balik ke kamar',
  'lagi milih-milih baju/tas buat persiapan awal minggu nanti biar pagi nggak buru-buru',
] as const;

const SPONTANEOUS_OUTING_SCENARIOS: readonly OutingScenario[] = [
  {
    outingActivity: 'lagi keluar sebentar, tiba-tiba diajak temen jajan seblak/es krim',
    postOutingActivity: 'baru pulang abis diajak jajan bareng temen, lagi bersih-bersih & rebahan santai',
    eventText: 'tiba-tiba diajak temen jajan sore padahal niatnya langsung santai di rumah',
  },
  {
    outingActivity: 'lagi di luar bentar nemenin temen nyari kado/ATK dadakan',
    postOutingActivity: 'baru sampe rumah abis nemenin temen belanja dadakan, lumayan pegal tapi seru',
    eventText: 'mendadak dimintain tolong nemenin temen nyari kado/ATK di luar',
  },
  {
    outingActivity: 'lagi keluar sebentar nongkrong santai bareng temen',
    postOutingActivity: 'baru pulang abis main bentar bareng temen, lagi ganti baju & istirahat',
    eventText: 'tiba-tiba diajak main sebentar sama temen padahal awalnya mau mager di rumah',
  },
  {
    outingActivity: 'lagi jalan sebentar ke minimarket/warung dekat rumah sekalian beli jajan',
    postOutingActivity: 'baru balik dari minimarket dekat rumah, lagi ngemil santai di kamar',
    eventText: 'tadi tiba-tiba disuruh ke minimarket, sekalian mampir beli camilan kecil',
  },
  {
    outingActivity: 'lagi nunggu reda sebentar di luar gara-gara gerimis dadakan abis main sama temen',
    postOutingActivity: 'baru sampe rumah abis kejebak gerimis, langsung mandi & nyeduh minuman hangat',
    eventText: 'tadinya cuma keluar sebentar sama temen, eh malah sempat neduh gara-gara gerimis',
  },
  {
    outingActivity: 'lagi keluar sebentar diajak temen beli minuman manis dekat rumah',
    postOutingActivity: 'baru pulang abis beli minuman bareng temen, sekarang lanjut santai di kamar',
    eventText: 'tiba-tiba diajak temen nyari minuman manis sore ini, sekalian jalan cari angin',
  },
  {
    outingActivity: 'lagi di luar bentar nemenin temen mampir toko buku/alat tulis',
    postOutingActivity: 'baru balik dari toko buku, untung nggak kalap beli stiker lucu kebanyakan',
    eventText: 'dadakan nemenin temen ke toko buku dekat sini sambil lihat-lihat stiker sebentar',
  },
  {
    outingActivity: 'lagi keluar cari makan malam santai di sekitar sini bareng temen',
    postOutingActivity: 'baru sampe rumah abis makan bareng temen, perut kenyang banget sekarang',
    eventText: 'tadi tiba-tiba diajak temen cari makan di luar biar nggak masak sendiri',
  },
];

const URGENT_OR_TECHNICAL_PATTERN =
  /```|\b(?:capek|cape|lelah|sedih|nangis|galau|stres|stress|panik|cemas|depresi|curhat|serius|masalah|sakit|pusing|mual|demam|sesak|pingsan|kecelakaan|ambulans|ambulance|911|119|bunuh\s+diri|suicide|self[\s-]*harm|overdose|igd|rumah\s+sakit|darurat|urgent|emergency|tolong|bantuin|help|error|bug|crash|debug|coding|ngoding|code|kode|script|server|deploy|docker|nginx|ssh|database|sqlite|sql|git|compile|typecheck|regex|query|math|rumus|matematika|endpoint)\b|\b(?:api\s+key|rest\s+api|http\s+\d{3}|error\s+\d{3})\b|\b(?:server|bot)\s+down\b/i;
const URGENT_CASE_SENSITIVE_API = /\bAPI\b/;
const URGENT_FALSE_POSITIVE_PATTERN =
  /\b(?:ga|gak|nggak|ndak|enggak|tidak|bukan|tanpa)\s+masalah\b|\b(?:ga|gak|nggak|ndak|enggak|tidak|bukan|udah\s+ga|udah\s+gak|udah\s+nggak)\s+(?:error|bug|crash|serius|stres|stress|panik|cemas|sakit|pusing|mual|demam|capek|cape|lelah|sedih)\b|\bkode\s+(?:promo|voucher|diskon|referral|pos|otp|unik|redeem)\b|\bdress\s+code\b|\bserius\s+(?:wkwk|haha|hehe|nih|banget\s+sih|bgt\s+sih)\b|\b(?:korek|kompor|bara|unggun)\s+api\b|\bapi\s+unggun\b|\btakut\s+(?:ketinggalan|kehabisan|telat)\b/gi;

function getWibDate(now: number): Date {
  return new Date(now + WIB_OFFSET_MS);
}

function hashSeed(input: string): number {
  let hash = 2166136261;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash >>> 0;
}

function getPreviousDateKey(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const prev = new Date(Date.UTC(y, m - 1, d - 1));
  const year = prev.getUTCFullYear();
  const month = String(prev.getUTCMonth() + 1).padStart(2, '0');
  const day = String(prev.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function isFreeDayDateKey(dateKey: string): boolean {
  const [y, m, d] = dateKey.split('-').map(Number);
  return isFreeDayWib(new Date(Date.UTC(y, m - 1, d)));
}

function resolveEventSlot(wib: Date, dateKey: string): {
  eventDateKey: string;
  eventSlot: EventSlot;
} {
  const hour = wib.getUTCHours();
  if (hour >= 6 && hour < 18) {
    return { eventDateKey: dateKey, eventSlot: 'siang' };
  }
  // Early-morning chats (00:00–05:59 WIB) stay on the previous night's malam slot.
  const eventDateKey = hour < 6 ? getPreviousDateKey(dateKey) : dateKey;
  return { eventDateKey, eventSlot: 'malam' };
}

function getEventPool(isWeekend: boolean, slot: EventSlot): readonly string[] {
  if (isWeekend) {
    return slot === 'siang' ? WEEKEND_SIANG_EVENTS : WEEKEND_MALAM_EVENTS;
  }
  return slot === 'siang' ? WEEKDAY_SIANG_EVENTS : WEEKDAY_MALAM_EVENTS;
}

function pickSpontaneousOuting(eventDateKey: string): OutingScenario | null {
  if (hashSeed(`${eventDateKey}:outing`) % SPONTANEOUS_OUTING_MOD !== 0) {
    return null;
  }
  const index =
    hashSeed(`${eventDateKey}:outing:pick`) % SPONTANEOUS_OUTING_SCENARIOS.length;
  return SPONTANEOUS_OUTING_SCENARIOS[index];
}

function pickSlotEvent(
  eventDateKey: string,
  isWeekend: boolean,
  slot: EventSlot
): string {
  if (hashSeed(`${eventDateKey}:${slot}:plain`) % PLAIN_SLOT_MOD === 0) {
    return '';
  }

  const pool = getEventPool(isWeekend, slot);
  let index = hashSeed(`${eventDateKey}:${slot}:event`) % pool.length;
  const prevDateKey = getPreviousDateKey(eventDateKey);
  if (
    isFreeDayDateKey(prevDateKey) === isWeekend &&
    hashSeed(`${prevDateKey}:${slot}:plain`) % PLAIN_SLOT_MOD !== 0
  ) {
    const prevIndex = hashSeed(`${prevDateKey}:${slot}:event`) % pool.length;
    if (index === prevIndex) {
      index = (index + 1) % pool.length;
    }
  }
  return pool[index];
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
  const { eventDateKey, eventSlot } = resolveEventSlot(wib, dateKey);
  const eventIsWeekend = isFreeDayDateKey(eventDateKey);

  let dayPhase: DayPhase = 'santai';
  let activity = 'lagi santai di rumah sambil minum teh';

  if (schedule === 'sleep') {
    dayPhase = 'tidur';
    activity = 'lagi tidur nyenyak';
  } else if (isWeekend) {
    if (timeFloat < 10.5) {
      dayPhase = 'santai';
      activity = 'baru bangun santai, bikin teh hangat dan beresin kamar';
    } else if (timeFloat < 16) {
      dayPhase = 'transisi';
      activity =
        'lagi di luar sebentar belanja stok teh/kebutuhan atau main sama adek';
    } else if (timeFloat < 22) {
      dayPhase = 'santai';
      activity =
        'santai di rumah, rebahan sambil peluk boneka, denger lagu, atau baca santai';
    } else {
      dayPhase = 'larut';
      activity =
        'udah di kasur, lampu redup, mulai ngantuk tapi masih betah bales chat';
    }
  } else if (hour < 9) {
    dayPhase = 'transisi';
    activity = 'baru bangun, nyeduh teh hangat, siap-siap berangkat ke sekolah';
  } else if (hour < 12) {
    dayPhase = 'sibuk';
    activity = 'lagi di sekolah / urusan OSIS, cuma bisa curi-curi lihat HP pas jam kosong';
  } else if (hour < 13) {
    dayPhase = 'santai';
    activity = 'istirahat siang di kantin, makan pelan sambil minum es teh';
  } else if (hour < BUSY_AFTERNOON_END_WIB_HOUR) {
    dayPhase = 'sibuk';
    activity = 'lagi rapat atau ngerapiin notulen/berkas OSIS sepulang sekolah';
  } else if (hour < 19) {
    dayPhase = 'transisi';
    activity =
      'baru pulang ke rumah, habis mandi, lagi nyeduh teh hangat buat nenangin badan';
  } else if (hour < 22) {
    dayPhase = 'santai';
    activity =
      'santai di rumah, rebahan sambil peluk boneka atau denger lagu pelan';
  } else {
    dayPhase = 'larut';
    activity =
      'udah di kasur, minum teh chamomile, mulai ngantuk tapi masih mau nemenin chat';
  }

  let isSpontaneousOuting = false;
  let dailyEvent = '';
  if (schedule !== 'sleep') {
    const outing = pickSpontaneousOuting(dateKey);
    const inActiveOutingWindow =
      outing !== null &&
      schedule === 'free' &&
      (isWeekend ? hour >= 13 && hour < 20 : hour >= 17 && hour < 20);
    const inPostOutingWindow =
      outing !== null && schedule === 'free' && hour >= 20 && hour < 22;

    if (inActiveOutingWindow && outing) {
      isSpontaneousOuting = true;
      dayPhase = 'transisi';
      activity = outing.outingActivity;
      dailyEvent = outing.eventText;
    } else if (inPostOutingWindow && outing) {
      activity = outing.postOutingActivity;
      dailyEvent = outing.eventText;
    } else {
      dailyEvent = pickSlotEvent(eventDateKey, eventIsWeekend, eventSlot);
    }
  }

  return {
    dateKey,
    timeWib,
    dayName,
    isWeekend,
    schedule,
    dayPhase,
    eventSlot,
    isSpontaneousOuting,
    activity,
    dailyEvent,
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
  ];

  if (context.dailyEvent) {
    const label =
      context.eventSlot === 'siang' ? 'Kejadian siang ini' : 'Kejadian malam ini';
    lines.push(`- ${label}: ${context.dailyEvent}.`);
  }

  lines.push(
    '- Sebutkan aktivitas/kejadian hari ini cuma kalau pas atau ditanya. Jangan bilang "sesuai jadwalku".'
  );

  if (context.schedule === 'busy') {
    lines.push(
      '- Sekarang lagi jam sekolah/OSIS: balas ekstra singkat (3–10 kata cukup), tetap hangat tapi nggak panjang lebar.',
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
