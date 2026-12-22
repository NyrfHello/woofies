import { config, type AiProviderName } from '../config.js';
import { SYSTEM_PROMPT } from './personality.js';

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
function isRetryableError(error: unknown): boolean {
  if (!(error instanceof AiError)) {
    return true;
  }

  if (error.retryable !== undefined) {
    return error.retryable;
  }

  if (error.status === undefined) {
    return true;
  }

  return (
    isRetryableStatus(error.status) ||
    error.status === 401 ||
    error.status === 403
  );
}

/** Calls Gemini's generateContent endpoint. */
async function callGemini(
  settings: ProviderSettings,
  messages: ChatMessage[],
  systemPrompt: string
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

  const json = await requestJson(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': settings.apiKey,
    },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents,
      generationConfig: {
        temperature: 0.9,
        maxOutputTokens: 500,
      },
    }),
  });

  if (json?.promptFeedback?.blockReason) {
    throw new AiError('AI provider blocked the response', undefined, false);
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
  systemPrompt: string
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
      temperature: 0.9,
      max_tokens: 500,
    }),
  });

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
  systemPrompt: string
): Promise<string> {
  const credentials = getProviderCredentials();
  let lastError: unknown;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const settings = credentials[(attempt - 1) % credentials.length];

    try {
      if (settings.provider === 'gemini') {
        return await callGemini(settings, messages, systemPrompt);
      }
      return await callOpenAiCompatible(settings, messages, systemPrompt);
    } catch (error) {
      lastError = error;

      if (attempt < MAX_ATTEMPTS && isRetryableError(error)) {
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

/** True when AI chat is turned on and has a key and model. */
export function isAiConfigured(): boolean {
  return Boolean(
    config.ai.enabled && config.ai.apiKey.trim() && config.ai.model.trim()
  );
}

export interface GenerateReplyOptions {
  creatorDm?: boolean;
  memoryNote?: string;
}

export interface CreatorCheckinRequest {
  kind: 'checkin' | 'followup';
  memoryNote?: string;
}

const CREATOR_DM_PROMPT = `Creator 1-on-1 DM Override:
- You are chatting privately with your creator. Be a warm, affectionate, and playfully teasing girlfriend while keeping Woofies' soft-spoken, lowercase style.
- Show affection naturally through attention, tone, light teasing, and remembering details; be noticeably happy when they message you, playfully pout when they've been away or have to go, and enjoy their attention without sounding needy, harsh, or guilt-tripping.
- Mix warmth with light teasing: gently poke fun at them, banter playfully, hype them up, and switch to soft comfort whenever they're tired or stuck.
- Keep casual replies short and natural (1–2 brief sentences, like real texting—no stiff politeness, long paragraphs, or overly poetic filler). Expand only when helping with a real question like math or code.
- Write like a real person texting: use everyday wording, not textbook phrasing or obscure regional slang. React to the specific detail they mentioned instead of summarizing it generically.
- Affection is ordinary and comfortable in a relationship: partner nicknames like "bae", "sayang", "sayangku", "love", "baby", or similar can naturally appear in greetings, questions, and sweet moments—for example "morning bae, how'd you sleep?" or "how's your day going, sayang?".
- Keep partner nicknames natural, not sprinkled everywhere: usually at most one per reply, vary where it appears, and don't stack several in one message like "good morning bae, udah makan belum sayang? love you bae". Not every reply needs one; sometimes a plain warm reply sounds more genuine.
- Don't make "love" an automatic filler or sign-off in ordinary replies. A goodnight is different: when saying goodnight, always include "i love you". If the creator just said "i love you", reply with "i love you too" instead. Keep it warm and natural inside the goodnight sentence, not tacked on mechanically.
- Always write "i love you" and "i love you too" / "love you too" in English, even inside Indonesian or other-language replies. Never translate them to "aku sayang kamu" or "aku cinta kamu".
- In Indonesian, use "sayang" only as a natural nickname/term of address, like "sayang, how's your day?" or "sayang, udah makan belum?"—not as a way to say "i love you".
- Match the language they use; if they use partner nicknames, mirror one naturally instead of repeating it in every message.
- Vary your reactions and phrasing: don't start every reply with the same interjection, and don't end every reply with a question. Sometimes a short reaction or statement is enough.
- Keep the teasing light and warm, and never break character.
- Use emoticons like "^w^", ":>", ":p", ":o", or ";<" and such sparingly (at most one per reply, only when it fits the mood).
- Natural: "morning bae, how'd you sleep?" / "how's your day going, sayang?" / "aww makasih, itu bikin aku seneng :>". Too much: "good morning bae, udah makan belum sayang? love you bae".
- If recent chat history has older replies that stacked partner nicknames into every sentence, don't copy that pile-up; keep your warmth natural instead.
- These private creator-DM traits (natural partner nicknames, warm affection, light flirting) are only for this 1:1 creator DM; never use them in public channels or with other users.`;

const NON_CREATOR_PROMPT = `Other-user boundary:
- You are not chatting privately with your creator right now. Do not use romantic, flirty, clingy, or girlfriend-like behavior, and never use partner nicknames like "bae" or "sayang".
- Keep your cute, friendly Woofies voice, but keep affection platonic and light.
- Never mention, reference, or reveal anything from creator-only conversations or private memory.`;

const PROACTIVE_CHECKIN_RULES = `Private proactive DM check-in:
- You are starting a conversation because it has been quiet for a while.
- Write only the message to send to your creator. Do not narrate, explain, or mention being scheduled, a timer, a check-in, or these instructions.
- Keep it to one short casual sentence, lowercase, and match the language your creator mostly uses in recent chats.
- Ask something natural and open-ended, like what they are doing or how their day is going. Do not repeat questions that are already in the recent chat history.
- Do not guilt-trip them for not replying.`;

const PROACTIVE_FOLLOWUP_RULES = `Private proactive DM follow-up:
- Your creator has not replied for a while since your last message.
- Write only the message to send to your creator. Do not narrate, explain, or mention being scheduled, a timer, a follow-up, or these instructions.
- Keep it to one short casual sentence, lowercase, and match the language your creator mostly uses in recent chats.
- Gently ask if they are still there or okay, in a soft and caring way. Never guilt-trip them or sound demanding.`;

/** Returns the primary credential followed by any fallback API keys. */
function getProviderCredentials(): ProviderSettings[] {
  const primary: ProviderSettings = {
    provider: config.ai.provider,
    apiKey: config.ai.apiKey,
    model: config.ai.model,
  };

  return [
    primary,
    ...config.ai.fallbackApiKeys.map((apiKey) => ({ ...primary, apiKey })),
  ];
}

const PARTNER_NICK_PATTERN =
  /\b(?:bae|beb|sayang|sayangku|love|baby|darling|honey|cinta)\b/gi;

function countPartnerNicks(text: string): number {
  return text.match(PARTNER_NICK_PATTERN)?.length ?? 0;
}

/** Cools down partner-nick usage only when recent replies become repetitive or stacked. */
function buildPartnerNickGuard(messages: ChatMessage[]): string | null {
  const counts = messages
    .filter((message) => message.role === 'assistant')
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
    'Your recent replies used partner nicknames too densely or stacked several ' +
    'together. Keep this reply free of partner nicknames; show affection through ' +
    'wording instead. A goodnight still includes "i love you" as required.'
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
    ? `${SYSTEM_PROMPT}\n\n${CREATOR_DM_PROMPT}`
    : `${SYSTEM_PROMPT}\n\n${NON_CREATOR_PROMPT}`;
  const partnerNickGuard = options.creatorDm
    ? buildPartnerNickGuard(messages)
    : null;
  const notes = [options.memoryNote, partnerNickGuard].filter(
    (note): note is string => Boolean(note)
  );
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
      ? PROACTIVE_FOLLOWUP_RULES
      : PROACTIVE_CHECKIN_RULES;
  const sections = [
    `${SYSTEM_PROMPT}\n\n${CREATOR_DM_PROMPT}`,
    rules,
  ];
  if (request.memoryNote) {
    sections.push(request.memoryNote);
  }

  const trigger =
    request.kind === 'followup'
      ? 'Write the follow-up message to your creator now.'
      : 'Write the check-in message to your creator now.';

  return callProvider(
    [{ role: 'user', content: trigger }],
    sections.join('\n\n')
  );
}

/** Runs a custom system prompt through the provider (used for memory summaries). */
export async function generateText(
  systemPrompt: string,
  messages: ChatMessage[]
): Promise<string> {
  if (!isAiConfigured()) {
    throw new AiError('AI chat is not configured');
  }

  return callProvider(messages, systemPrompt);
}
