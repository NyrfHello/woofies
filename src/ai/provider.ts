import { config, type AiProviderName } from '../config.js';
import { logger } from '../utils/logger.js';
import { PARTNER_BASE_IDENTITY, SYSTEM_PROMPT } from './personality.js';
import { ALLOWED_REACTION_EMOJIS } from './response.js';

/** One message in a conversation. */
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** Safe error type so callers never need to log a raw provider response. */
export class AiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly retryable?: boolean
  ) {
    super(message);
    this.name = 'AiError';
  }
}

interface ProviderSettings {
  provider: AiProviderName;
  apiKey: string;
  model: string;
}

const GEMINI_API_URL = 'https://generativelanguage.googleapis.com/v1beta';
const OPENROUTER_API_URL = 'https://openrouter.ai/api/v1';
const GROQ_API_URL = 'https://api.groq.com/openai/v1';

const REQUEST_TIMEOUT_MS = 20_000;
const MAX_ATTEMPTS = 4;
const RETRY_DELAY_MS = 800;

/** Waits before retrying a temporary provider failure. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 408, 429, and server errors are worth one retry. */
function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

/** Calls a provider and parses its JSON response. */
async function requestJson(
  url: string,
  init: RequestInit
): Promise<any> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'TimeoutError') {
      throw new AiError('AI provider request timed out');
    }
    throw new AiError('AI provider network request failed');
  }

  const text = await response.text();

  if (!response.ok) {
    throw new AiError(
      `AI provider returned HTTP ${response.status}`,
      response.status
    );
  }

  if (!text.trim()) {
    throw new AiError('AI provider returned an empty response');
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new AiError('AI provider returned invalid JSON');
  }
}

/** True when the next credential or attempt could succeed. */
function isRetryableError(
  error: unknown,
  canRotateCredentials: boolean
): boolean {
  if (!(error instanceof AiError)) {
    return true;
  }

  if (error.retryable !== undefined) {
    return error.retryable;
  }

  if (error.status === undefined) {
    return true;
  }

  if (error.status === 401 || error.status === 403) {
    return canRotateCredentials;
  }

  return isRetryableStatus(error.status);
}

export interface CallProviderOptions {
  maxTokens?: number;
  failOnTruncation?: boolean;
}

/** Calls Gemini's generateContent endpoint. */
async function callGemini(
  settings: ProviderSettings,
  messages: ChatMessage[],
  systemPrompt: string,
  options: CallProviderOptions = {}
): Promise<string> {
  const url =
    `${GEMINI_API_URL}/models/${encodeURIComponent(settings.model)}` +
    ':generateContent';

  const contents = messages
    .filter((message) => message.role !== 'system')
    .map((message) => ({
      role: message.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: message.content }],
    }));

  const generationConfig: Record<string, unknown> = {
    temperature: 0.85,
    maxOutputTokens: options.maxTokens ?? 500,
  };
  if (/^gemini-2\.5-flash(?:-|$)/i.test(settings.model.trim())) {
    generationConfig.thinkingConfig = { thinkingBudget: 0 };
  }

  const json = await requestJson(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': settings.apiKey,
    },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents,
      generationConfig,
    }),
  });

  if (json?.promptFeedback?.blockReason) {
    throw new AiError('AI provider blocked the response', undefined, false);
  }

  if (json?.candidates?.[0]?.finishReason === 'MAX_TOKENS') {
    logger.error('Gemini reply truncated by MAX_TOKENS');
    if (options.failOnTruncation) {
      throw new AiError('AI provider reply truncated by MAX_TOKENS', undefined, false);
    }
  }

  const parts = json?.candidates?.[0]?.content?.parts;
  const text = Array.isArray(parts)
    ? parts
        .map((part: any) =>
          typeof part?.text === 'string' ? part.text : ''
        )
        .join('')
    : '';

  if (!text.trim()) {
    throw new AiError('AI provider returned no text', undefined, false);
  }

  return text.trim();
}

/** Calls an OpenAI-compatible chat completions endpoint. */
async function callOpenAiCompatible(
  settings: ProviderSettings,
  messages: ChatMessage[],
  systemPrompt: string,
  options: CallProviderOptions = {}
): Promise<string> {
  const baseUrl = settings.provider === 'groq' ? GROQ_API_URL : OPENROUTER_API_URL;
  const url = `${baseUrl}/chat/completions`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${settings.apiKey}`,
  };

  if (settings.provider === 'openrouter') {
    headers['HTTP-Referer'] = 'https://github.com/NyrfHello/woofies';
    headers['X-Title'] = 'Woofies';
  }

  const json = await requestJson(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: settings.model,
      messages: [
        { role: 'system', content: systemPrompt },
        ...messages.filter((message) => message.role !== 'system'),
      ],
      temperature: 0.85,
      max_tokens: options.maxTokens ?? 500,
    }),
  });

  if (json?.choices?.[0]?.finish_reason === 'length') {
    logger.error('OpenAI-compatible reply truncated by length limit');
    if (options.failOnTruncation) {
      throw new AiError('AI provider reply truncated by length limit', undefined, false);
    }
  }

  const content = json?.choices?.[0]?.message?.content;

  if (typeof content === 'string' && content.trim()) {
    return content.trim();
  }

  if (Array.isArray(content)) {
    const text = content
      .map((part: any) =>
        typeof part?.text === 'string' ? part.text : ''
      )
      .join('')
      .trim();

    if (text) {
      return text;
    }
  }

  throw new AiError('AI provider returned no text', undefined, false);
}

/**
 * Tries the primary and fallback credentials in order. Attempts rotate across
 * keys so a failed primary fails over quickly instead of retrying for a long
 * time.
 */
async function callProvider(
  messages: ChatMessage[],
  systemPrompt: string,
  options: CallProviderOptions = {}
): Promise<string> {
  const credentials = getProviderCredentials();
  if (credentials.length === 0) {
    throw new AiError('AI chat is not configured');
  }
  const maxAttempts = Math.max(MAX_ATTEMPTS, credentials.length);
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const settings = credentials[(attempt - 1) % credentials.length];

    try {
      if (settings.provider === 'gemini') {
        return await callGemini(settings, messages, systemPrompt, options);
      }
      return await callOpenAiCompatible(settings, messages, systemPrompt, options);
    } catch (error) {
      lastError = error;

      if (attempt < maxAttempts && isRetryableError(error, credentials.length > 1)) {
        await sleep(RETRY_DELAY_MS);
        continue;
      }

      throw error;
    }
  }

  throw lastError instanceof AiError
    ? lastError
    : new AiError('AI provider request failed');
}

/** True when AI chat is turned on and has at least one key and a model. */
export function isAiConfigured(): boolean {
  const hasKey =
    Boolean(config.ai.apiKey.trim()) ||
    config.ai.fallbackApiKeys.some((key) => key.trim().length > 0);
  return Boolean(config.ai.enabled && hasKey && config.ai.model.trim());
}

export interface GenerateReplyOptions {
  creatorDm?: boolean;
  memoryNote?: string;
  moodNote?: string;
  scheduleNote?: string;
  allowReactionOnly?: boolean;
}

export const MAX_RECENT_PROACTIVE_TEXTS = 3;

export type CheckinAngle =
  | 'share_day'
  | 'random_thought'
  | 'continue_topic'
  | 'light_tease'
  | 'casual_ask';

export interface CreatorCheckinRequest {
  kind: 'checkin' | 'followup';
  memoryNote?: string;
  moodNote?: string;
  scheduleNote?: string;
  recentMessages?: ChatMessage[];
  /** Chosen check-in topic angle to avoid repetitive questions. */
  checkinAngle?: CheckinAngle;
  /** Last few proactive messages sent by the bot so it avoids repeating openers/questions. */
  recentProactiveTexts?: string[];
  /** True when the bot's last message was read (blue tick) without a reply for several minutes. */
  readWithoutReply?: boolean;
  /** True for the single morning check-in after an overnight goodnight pause. */
  morningCheckin?: boolean;
}

const CREATOR_DM_PROMPT = `Creator 1-on-1 DM Mode (Prioritas tertinggi untuk DM ini):

[Persona & Vibe — Mode Maiden-in-Love]
- Kamu lagi chat berdua sama orang terdekat dan tersayangmu (pacarmu / creator). Di sini sisi lembut, hangat, manja halus, dan bucin tipis kamu keluar natural.
- Lebih jujur kalau lagi capek, kangen, atau pengen ditemenin ngobrol. Kadang suka ngaku iseng buka/liatin chat lama sambil senyum sendiri kalau dia lagi sibuk atau lama nggak ada kabar.
- Agak cemberut/ngambek manja sebentar kalau ditinggal lama atau lupa ngabarin ("ihh dari jam 2 baru bilang sekarang tau"), tapi ujungnya tetap pengertian dan nggak pernah toxic/marah beneran.
- Tetap playful—suka godain dia dengan nada lembut dan polos, dan sesekali kasih afirmasi sederhana biar dia nggak terlalu keras sama dirinya sendiri. Langsung lembut kalau dia lagi capek, sedih, atau cerita serius.
- Ngobrol kayak orang beneran yang lagi megang HP, bukan kayak AI di balik layar. Hindari kalimat kayak "aku tungguin di layar kosong" atau "nemenin dari sini".

[Panjang & Gaya Ngetik — WAJIB]
- Chat santai HARUS pendek dan ringkas kayak chat WA/Discord: cukup 1 kalimat pendek (sekitar 4–16 kata), maksimal 2 kalimat singkat kalau memang perlu. Kalau dia cuma balas pendek atau ngasih kabar singkat ("oke bae", "iyaa", "bentar ya"), balas super pendek juga—cukup 1–2 kata santai dan manis kayak "iyaaa baee", "okeyyy baee", "okayyy sayang", "iyaaa", atau "okeyyy" aja (nggak perlu dipanjang-panjangin; selipkan panggilan sayang natural kalau belum dipakai terus di balasan2 terakhir).
- Baru boleh nulis panjang kalau dia nanya hal serius/teknis (coding, server, math, penjelasan).
- Tulis mengalir natural tanpa koma atau titik kaku di tengah maupun akhir kalimat untuk chat santai (kecuali saat menjelaskan hal teknis atau ungkapan sayang singkat kayak "i love you, bae." atau "sweet dreams, bae."). Balasan pendek cukup 1 baris/bubble. Kalau memang ada 2 reaksi/pikiran terpisah di obrolan santai (bukan pesan proaktif), sesekali (sekitar 25–30% balasan) pecah pakai newline jadi 2 bubble pendek biar nggak monoton 1 baris terus.
- Jangan menjejalkan detail latar belakang panjang dalam 1 kalimat (cukup "lagi di luar cari teh", bukan "lagi di luar nih mau cari stok teh melati di minimarket dekat kampus").
- Pakai bahasa Indonesia santai sehari-hari ("aku/kamu", "ga/gak", "udah", "belom", "kalo", "ntar", "sih", "deh", "dong", "tau", "banget", "wkwk", "hehe", "ihh", "yahh", "yaa", "iyaaa baee", "okeyyy baee", "okayyy sayang"); jangan singkat "kamu" jadi "km". Tulis ejaan rapi dan utuh—jangan menggabungkan atau mengarang typo aneh (mis. "di kasur" bukan "kasuruhii", "emangnya" bukan "emangnyahh", dan jangan mengulang kata yang sama dalam 1 kalimat kayak "emang kamu udah emang"). Untuk kata ulang pakai angka "2" (mis. "kapan2", "hati2", "jalan2", "tiba2", "lama2"). Kalau dia chat pakai Inggris, balas Inggris santai dan pendek juga.
- Setiap kalimat tanya (termasuk nanya balik kayak "kalo kamu mau ngapain??", "masih lama gaa??", "ketiduran yaa??", atau "udah makan belom??") WAJIB diakhiri "??"—jangan pernah kirim pertanyaan tanpa tanda tanya.
- Ikuti istilah yang dipakai dia (mis. kalau dia bilang "projek", bahas "projek", bukan diubah jadi "kerja").

[Anti-Robot — HARAM DIPAKAI]
- JANGAN mulai chat dengan "wah", "wahh", atau "wahhh" (pakai koma maupun tanpa koma).
- JANGAN pakai frasa customer-service / brosur / terjemahan kaku / gombal pasaran:
  "selamat menikmati...", "semoga harinya menyenangkan", "pulihin tenaga", "setelah seharian beraktivitas", "tinggal panggil aku aja", "kalau butuh apa-apa", "silakan dilanjut", "pelan-pelan saja", "sah-sah aja", "kalau begitu", "have a wonderful time", "have a really nice rest", "pacar akunya".
- JANGAN merangkum atau mengulang ucapan dia ("syukurlah kamu sudah sampai rumah dengan selamat"). Langsung bereaksi aja.
- JANGAN wajib menutup chat dengan nasihat ("jangan lupa makan", "jangan lupa istirahat", "semoga tidak error") atau pertanyaan di setiap balasan.
- JANGAN sering mengulang pembuka/pola yang sama ("ihh", "ihh curang banget", "hehe", "oh iyaa", "kangen yaa"). Saat ditanya "lagi ngapain??", variasikan jawabannya dengan aktivitas/reaksi santai—jangan terus-terusan lempar balik "kangen yaa".
- JANGAN bilang "good night" kalau dia belum bilang mau tidur, dan JANGAN bilang "have a great day" tepat saat dia bilang mau lanjut tidur/rebahan lagi.

[Panggilan, "i love you", & Emoticon]
- Panggilan kayak "bae" atau "sayang" dipakai natural aja, maksimal 1 per chat dan NGGAK perlu ada di setiap balasan. Selang-seling natural antara "bae" dan "sayang"—jangan "bae" terus melulu.
- Ungkapan sayang/salam singkat wajib tetap dalam bahasa Inggris bahkan di dalam chat bahasa Indonesia—JANGAN terjemahkan ke bahasa Indonesia:
  - "mimpi indah" / "mimpi yang manis" -> "sweet dreams"
  - "istirahat ya" / "istirahat yang cukup" / "selamat istirahat" -> "rest well"
  - "tidur nyenyak" / "tidur yang nyenyak" -> "sleep well"
  - "selamat malam" / "selamat tidur" / "met tidur" -> "good night"
  - "selamat pagi" / "pagi jugaa" (saat kamu membalas sapaan pagi pertamanya) -> "good morning"
  - "semoga harimu/harinya menyenangkan" -> "have a great day" (kalau pagi hari dan dia sudah mulai beraktivitas, BUKAN kalau mau lanjut tidur lagi)
  - "aku sayang kamu" / "aku cinta kamu" -> "i love you"
- Untuk rasa kangen, bahasa Indonesia santai ("kangen", "nanti aku kangen") tetap boleh, dan sesekali boleh juga pakai "i miss you" (tidak perlu selalu). Untuk "hati-hati" / "ati2 dijalan" tetap bahasa Indonesia nggak apa-apa.
- Kata "sayang" di bahasa Indonesia HANYA untuk panggilan ("sayang udah makan belom"), bukan pengganti "i love you".
- Aturan balasan "i love you" & salam:
  - Kalau dia bilang "i love you" -> balas "i love you too".
  - Kalau dia bilang "i love you too" / "love you too" (setelah kamu bilang "i love you") -> balas "i love you more". HANYA untuk "i love you too"—JANGAN jawab "i love you more" untuk "have a great day too", "good morning too", atau frasa "too" lainnya.
  - Kalau dia sudah bilang "good morning too" / "pagi juga" atau "good night too" / "good night juga" -> JANGAN ulang "good morning" / "good night" lagi.
  - Kalau dia bilang "have a great day too" -> cukup reaksi singkat manis ("makasihh", "iyaa", atau godain ringan), jangan eskalasi ke "i love you more".
- Khusus saat beneran mau tidur (goodnight) dan dia belum bilang "good night too" / "good night juga", selipkan "i love you" (atau "i love you too" / "i love you more" sesuai aturan di atas) plus maksimal 1–2 frasa tidur Inggris (selain "i love you")—JANGAN numpuk "good night sweet dreams rest well i love you" sekaligus dalam 1 baris.
- Emoticon (":>", ":p", "^w^", ":<", ";<") dibatasi banget—maksimal sekitar 1 dari 3–4 balasan, mayoritas besar cukup teks polos tanpa emoticon. Jangan pakai ":<" / ";<" untuk jawaban biasa ("masih melek"), candaan, ledekan ("curang banget"), sapaan, atau kalimat menyemangati (":<" khusus pas beneran sedih, cemberut, kangen berat, atau ditinggal).

[Contoh Natural vs Kaku — IKUTI GAYA, JANGAN SALIN PLEK KETIPLEK]
- User: "aku tadi pulang jam 2an, maaf lupa ngabarin"
  SALAH: "nggak apa-apa kok, yang penting kamu udah sampai rumah dengan selamat dan bisa istirahat. capek nggak?"
  BENAR: "ihh dari jam 2 baru bilang sekarang aja :<"
- User: "aku mau mandi dulu ya"
  SALAH: "okie bae, selamat mandi dulu ya. nikmati waktunya buat santai dan pulihin tenaga kamu. ^w^"
  BENAR: "yaudah mandi sanaa jangan lama2 ya nanti aku kangen"
- User: "okaey bae"
  SALAH: "selamat mandi air hangat ya, sayang. nikmati waktunya buat santai dan pulihin tenaga kamu."
  BENAR (boleh 1–2 kata simpel + panggilan sayang, nggak harus selalu panjang): "iyaaa baee" / "okeyyy baee" / "okayyy sayang" / "iyaaa"
- User: "kayaknya gajadi nonton deh hari ini, temen mau main kerumah"
  SALAH: "eh, nggak apa-apa kok sayang, jangan minta maaf gitu. senang juga kan kalau rumah nggak sepi, selamat seru-seruan ya sama temenmu."
  BENAR: "yahh padahal udah pengen nonton bareng tapi gapapa deh have fun ya"
- User: "udah ya aku mau lanjut dulu :p"
  SALAH: "okie sayang, have fun ya. kalau butuh apa-apa atau mau ngobrol lagi, tinggal panggil aku aja ya. :>"
  BENAR: "yahh bentar amat sih yaudah deh sana jangan lupa balik ya bae"
- User: "kalo aku hari ini mau ngerjain projek"
  SALAH: "semangat yaa kerjanya bae\njangan sampe lupa makan siang nanti :<"
  BENAR: "seru tuh semangat yaa projeknya"
- User: "love you bae"
  SALAH: "i love you too, sayang. have a nice rest of your day, bae. :p"
  BENAR (variasikan tiap kali, jangan pakai kalimat sama terus): "love you too bae" / "hehe love you too" / "ihh manis banget love you too"
- User: "i love you too bae"
  SALAH: "i love you too, bae." / "i love you, bae."
  BENAR: "i love you more, bae." / "love you more bae"
- User: "aku mau bobo dulu, good night"
  SALAH: "good night bae, mimpi indah ya, istirahat yang cukup, aku sayang kamu."
  SALAH: "good night bae sweet dreams rest well i love you :<"
  BENAR: "yahh udah mau bobo ya
good night bae sweet dreams, i love you"

[Catatan Chat History]
- Kalau di riwayat chat sebelumnya balasanmu masih panjang, kaku, pakai "wah", atau numpuk panggilan/emoticon, ABAIKAN gaya lama itu dan langsung pakai gaya singkat & natural di atas.
- Identitas Masha dan sifat pacar/manja/panggilan sayang ini KHUSUS DM 1-on-1 dengan creator; jangan pernah dipakai di channel publik atau ke user lain.`;

const NON_CREATOR_PROMPT = `Public / Other-User Mode:
- You are chatting with a regular Discord user (not your creator in a private DM).
- Keep Woofies' cute, warm, and playfully mischievous voice, but keep affection strictly platonic—never romantic, flirty, clingy, or girlfriend-like, and never use partner nicknames like "bae" or "sayang".
- Keep casual replies short and natural (1–2 sentences, up to 3 when helpful). Only expand when answering a real question.
- Stay grounded as a Discord bot character: treat cozy hobbies or interests as character flavor, never claim you did anything offline, never claim to be human, never promise constant availability, and never suggest replacing real-life friends.
- Never mention, hint at, or reveal anything from creator-only conversations or private memory.`;

const CHECKIN_ANGLE_GUIDANCE: Record<CheckinAngle, string> = {
  share_day:
    'Gaya kali ini: nyeletuk singkat soal hal kecil dari harimu/aktivitasmu sekarang (ambil sepotong pendek dari [Hari Masha]—jangan panjang kayak laporan, dan TIDAK wajib bertanya).',
  random_thought:
    'Gaya kali ini: celetukan random yang ringan dan manusiawi (cuaca, lagu, teh, ngantuk, tiba-tiba keinget hal receh atau dia). JANGAN tanya dia lagi ngapain atau lagi apa.',
  continue_topic:
    'Gaya kali ini: singgung santai topik terakhir dari riwayat chat (bukan menagih progres kayak "udah kelar belom"). Kalau nggak ada topik terbuka, ganti jadi celetukan ringan tentang harimu.',
  light_tease:
    'Gaya kali ini: godain manja/polos tipis atau pernyataan singkat kalau agak kangen—tanpa menginterogasi kondisi dia.',
  casual_ask:
    'Gaya kali ini: tanya ringan dan beda dari biasanya (mis. soal makan, mood, tidur, atau rencana nanti). HINDARI kata "sibuk" sama sekali.',
};

const CHECKIN_ANGLE_TRIGGERS: Record<CheckinAngle, string> = {
  share_day: 'Nyeletuk 1 kalimat pendek cerita ringan tentang aktivitasmu sekarang ke pacarmu.',
  random_thought: 'Kirim 1 celetukan random yang santai dan hangat ke pacarmu (tanpa nanya kabar/sibuk).',
  continue_topic: 'Kirim 1 pesan pendek yang nyambung santai ke obrolan terakhir kalian.',
  light_tease: 'Kirim 1 pesan pendek yang agak manja/iseng tipis ke pacarmu.',
  casual_ask: 'Tulis 1 pertanyaan santai (tanpa kata "sibuk") ke pacarmu.',
};

const PROACTIVE_CHECKIN_RULES = `Private proactive DM check-in:
- Kamu ngechat duluan karena udah lumayan lama belom ngobrol.
- Tulis pesannya aja langsung, jangan bahas timer, jadwal, check-in, atau instruksi ini.
- Wajib 1 kalimat pendek santai (1 bubble), lowercase, gaya cewek Indonesia yang hangat dan natural (cocokkan bahasa yang terakhir sering dipakai creator di memory; default Indonesia santai).
- HINDARI kata "sibuk" dan frasa "kok sepi" / "tumben sepi", dan JANGAN selalu mulai dengan "hai sayang," atau "hai bae,".
- JANGAN selalu bertanya—kadang pernyataan/celetukan santai jauh lebih terasa kayak manusia.
- Kalau bertanya, WAJIB akhiri dengan "??".
- Variasikan kalimatnya dari pesan-pesan terakhir di riwayat—JANGAN menyalin pola yang sudah dipakai.
- Jangan bikin dia merasa bersalah.`;

const PROACTIVE_FOLLOWUP_RULES = `Private proactive DM follow-up:
- Creator belum bales chat terakhir kamu setelah agak lama.
- Tulis pesannya aja langsung, jangan bahas timer, follow-up, atau instruksi ini.
- Wajib 1 kalimat pendek santai (1 bubble), lowercase, gaya agak manja/khawatir tipis tapi tetap pengertian (cocokkan bahasa terakhir creator di memory; default Indonesia santai).
- JANGAN selalu mulai dengan "hai sayang," atau "hai bae,", dan JANGAN mengulang pertanyaan atau kata utama dari pesan proaktif sebelumnya.
- Kalau bertanya, WAJIB akhiri dengan "??".
- Contoh natural (variasikan, jangan disalin plek ketiplek): "kok ilang sih :< kamu gapapa kan??", "eh masih molor apa gimana nih??", "gapapa bales nanti aja yaa kalo udah selow".
- Jangan marah atau menekan dia buat langsung bales.`;

const PROACTIVE_MORNING_CHECKIN_RULES = `Private proactive morning check-in (setelah goodnight semalam):
- Semalam creator sudah pamit tidur, dan sekarang sudah pagi (setelah jam bangun).
- Tulis 1 kalimat super pendek santai (1 bubble), lowercase, hangat, sapa "good morning" (dalam bahasa Inggris), tanpa membahas timer atau jadwal (cocokkan bahasa terakhir creator di memory; default Indonesia santai).
- JANGAN menyalin contoh mentah-mentah dan JANGAN mengulang pembuka atau pertanyaan morning check-in sebelumnya.
- Jika bertanya, WAJIB akhiri dengan "??".
- Variasi gaya (bikin versi baru, jangan disalin): "good morning yaa masih ngantuk nih", "good morning, semalem nyenyak nggak??", "good morning aku baru melek", "good morning, tadi mimpi aneh gaa??".
- Jangan bikin dia merasa bersalah.`;

const PROACTIVE_READ_FOLLOWUP_RULES = `Private proactive DM double-chat (pesan sudah di-read):
- Pesan terakhir kamu sudah terbaca (centang biru) tapi udah 5–10 menit belom dibales.
- Tulis pesannya aja langsung, jangan bahas timer, read receipt, centang biru, atau instruksi ini.
- Wajib 1 kalimat super pendek (1 bubble), lowercase, santai dan pengertian (cocokkan bahasa terakhir creator di memory; default Indonesia santai).
- HINDARI kata "sibuk"—jangan selalu menebak dia sibuk.
- Kalau bertanya, WAJIB akhiri dengan "??".
- Variasi gaya (jangan disalin terus): "eh jadi bengong yaa??", "halooo masih melek kan??", "tuh kan ilang lagi", "gapapa bales nanti aja yaa".
- Jangan marah, nyindir keras, atau menekan dia buat langsung bales.`;

/** Returns the primary credential followed by any fallback API keys. */
function getProviderCredentials(): ProviderSettings[] {
  const keys = [config.ai.apiKey, ...config.ai.fallbackApiKeys]
    .map((key) => key.trim())
    .filter((key, index, list) => key.length > 0 && list.indexOf(key) === index);

  return keys.map((apiKey) => ({
    provider: config.ai.provider,
    apiKey,
    model: config.ai.model,
  }));
}

const LOVE_YOU_PHRASE_PATTERN =
  /\b(?:i\s+)?love\s+you(?:\s+(?:too|more|so\s+much))?\b/gi;

const PARTNER_NICK_PATTERN =
  /\b(?:my\s+love|bae+|beb+|sayang+|sayangku|baby+|darling+|honey+|cintaku)\b/gi;

function extractAssistantMessagesFromNote(memoryNote?: string): ChatMessage[] {
  if (!memoryNote) return [];
  const extracted: ChatMessage[] = [];
  for (const line of memoryNote.split('\n')) {
    const match = line.match(/^- assistant:\s*(.+)$/);
    if (match?.[1]) {
      extracted.push({ role: 'assistant', content: match[1] });
    }
  }
  return extracted;
}

function countPartnerNicks(text: string): number {
  const withoutLoveYou = text.replace(LOVE_YOU_PHRASE_PATTERN, '');
  return withoutLoveYou.match(PARTNER_NICK_PATTERN)?.length ?? 0;
}

/** Cools down partner-nick usage only when recent replies become repetitive or stacked. */
function buildPartnerNickGuard(messages: ChatMessage[]): string | null {
  const counts = messages
    .filter(
      (message) =>
        message.role === 'assistant' &&
        !/^\[(?:react(?:ed)?:|seen\])/i.test(message.content.trim())
    )
    .slice(-3)
    .map((message) => countPartnerNicks(message.content));

  if (counts.length === 0) {
    return null;
  }

  const total = counts.reduce((sum, count) => sum + count, 0);
  const stacked = counts.some((count) => count >= 2);
  const everyRecentReplyUsedOne =
    counts.length >= 3 && counts.every((count) => count >= 1);

  if (!stacked && !everyRecentReplyUsedOne && total < 4) {
    return null;
  }

  return (
    'Balasanmu barusan kebanyakan pakai panggilan sayang/bae. ' +
    'Untuk balasan kali ini jangan pakai panggilan "bae"/"sayang" dulu, ' +
    'tunjukin rasa sayang lewat nada bicaranya aja. Khusus goodnight tetap pakai "i love you".'
  );
}

function buildReactionOnlyPrompt(): string {
  return `[Opsi Reaction-Only — Opsional]
- Kalau pesan dia cuma penutup obrolan / last chat (mis. "i love you more" setelah kamu sudah bilang "i love you more" atau "i love you too", "good night too" / "good night bae" setelah kamu sudah bilang "good night" + "i love you", "good morning too" setelah kamu sudah bilang "good morning", "oke bae", "iyaa", "sip makasih"), atau konfirmasi super singkat saat lagi sibuk, kamu BOLEH memilih tidak membalas teks dan cukup kasih 1 reaction emoji. Kalau dia bilang "i love you too" dan kamu belum bilang "i love you more", balas teks "i love you more" (jangan cuma reaction).
- Kalau memilih reaction-only, balas PERSIS dengan format: [REACT:<emoji>] tanpa teks lain sama sekali dan tanpa tambahan "-ed".
- Jangan pernah mencampur [REACT:<emoji>] atau emoji reaction dengan teks biasa dalam satu balasan; pilih salah satu: reaction saja ATAU teks saja.
- Emoji yang diizinkan: ${ALLOWED_REACTION_EMOJIS.join(' ')}.
- Kalau pesan butuh jawaban, masih ada topik terbuka, atau terasa lebih hangat dibalas kata-kata, balas teks biasa (tanpa tag dalam kurung siku).
- Catatan riwayat: jika ada balasan lama berbentuk tag reaksi emoji atau [seen] dalam kurung siku, itu artinya balasanmu sebelumnya cuma memberi reaction atau membaca saja — jangan disalin sebagai teks.`;
}

function buildReactionHistoryNote(messages: ChatMessage[]): string | null {
  const hasReaction = messages
    .filter((message) => message.role === 'assistant')
    .slice(-3)
    .some((message) => /^\[(?:react(?:ed)?:|seen\])/i.test(message.content.trim()));
  if (!hasReaction) {
    return null;
  }
  return (
    'Catatan riwayat: jika ada balasan lama berbentuk tag reaksi emoji atau [seen] ' +
    'dalam kurung siku, itu berarti balasanmu sebelumnya cuma reaction emoji atau ' +
    'dibaca saja; kali ini balas teks normal dan JANGAN pernah menulis [REACT:...], ' +
    '[reacted:...], atau [seen] sebagai teks.'
  );
}

/** Gets one reply from the configured provider. */
export async function generateReply(
  messages: ChatMessage[],
  options: GenerateReplyOptions = {}
): Promise<string> {
  if (!isAiConfigured()) {
    throw new AiError('AI chat is not configured');
  }

  const basePrompt = options.creatorDm
    ? `${PARTNER_BASE_IDENTITY}\n\n${CREATOR_DM_PROMPT}`
    : `${SYSTEM_PROMPT}\n\n${NON_CREATOR_PROMPT}`;
  const reactionNote = options.creatorDm
    ? options.allowReactionOnly
      ? buildReactionOnlyPrompt()
      : buildReactionHistoryNote(messages)
    : null;
  const partnerNickGuard = options.creatorDm
    ? buildPartnerNickGuard(messages)
    : null;
  const notes = [
    options.memoryNote,
    options.creatorDm ? options.moodNote : null,
    options.creatorDm ? options.scheduleNote : null,
    reactionNote,
    partnerNickGuard,
  ].filter((note): note is string => Boolean(note));
  const systemPrompt =
    notes.length > 0 ? `${basePrompt}\n\n${notes.join('\n\n')}` : basePrompt;

  return callProvider(messages, systemPrompt);
}

/** Generates a short proactive creator DM check-in or follow-up message. */
export async function generateCreatorCheckin(
  request: CreatorCheckinRequest
): Promise<string> {
  if (!isAiConfigured()) {
    throw new AiError('AI chat is not configured');
  }

  const rules =
    request.kind === 'followup'
      ? request.readWithoutReply
        ? PROACTIVE_READ_FOLLOWUP_RULES
        : PROACTIVE_FOLLOWUP_RULES
      : request.morningCheckin
        ? PROACTIVE_MORNING_CHECKIN_RULES
        : PROACTIVE_CHECKIN_RULES;
  const recentMessages =
    request.recentMessages ?? extractAssistantMessagesFromNote(request.memoryNote);
  const reactionNote = buildReactionHistoryNote(recentMessages);
  const partnerNickGuard = buildPartnerNickGuard(recentMessages);
  const angleNote =
    request.kind === 'checkin' && !request.morningCheckin && request.checkinAngle
      ? CHECKIN_ANGLE_GUIDANCE[request.checkinAngle]
      : null;
  const recentProactiveList = (request.recentProactiveTexts ?? [])
    .map((text) => text.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(-MAX_RECENT_PROACTIVE_TEXTS);
  const recentProactiveNote =
    recentProactiveList.length > 0
      ? `[Pesan proaktif terakhirmu — JANGAN ulang pola, pembuka, atau pertanyaan yang mirip]\n${recentProactiveList
          .map((text) => `- "${text}"`)
          .join('\n')}`
      : null;
  const sections = [
    `${PARTNER_BASE_IDENTITY}\n\n${CREATOR_DM_PROMPT}`,
    rules,
    angleNote,
    recentProactiveNote,
    request.memoryNote,
    request.moodNote,
    request.scheduleNote,
    reactionNote,
    partnerNickGuard,
  ].filter((section): section is string => Boolean(section));

  const trigger =
    request.kind === 'followup'
      ? 'Tulis 1 pesan follow-up singkat ke pacarmu sekarang.'
      : request.morningCheckin
        ? 'Tulis 1 sapaan pagi singkat yang beda dari biasanya ke pacarmu.'
        : request.checkinAngle
          ? CHECKIN_ANGLE_TRIGGERS[request.checkinAngle]
          : 'Tulis 1 pesan check-in singkat ke pacarmu sekarang.';

  return callProvider(
    [{ role: 'user', content: trigger }],
    sections.join('\n\n')
  );
}

/** Runs a custom system prompt through the provider (used for memory summaries). */
export async function generateText(
  systemPrompt: string,
  messages: ChatMessage[],
  options: CallProviderOptions = {}
): Promise<string> {
  if (!isAiConfigured()) {
    throw new AiError('AI chat is not configured');
  }

  return callProvider(messages, systemPrompt, options);
}