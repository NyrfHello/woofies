const MIN_BUBBLE_CHARS = 16;
const CREATOR_MIN_BUBBLE_CHARS = 8;
const COMMA_SPLIT_MIN_TOTAL = 42;
const MAX_SINGLE_BUBBLE_CHARS = 1900;

const EMOTICON_ONLY_PATTERN = /^[:;^><=xXwWoOpPdDvVuU_\-~()[\].,!?/*\s]+$/;
const LIST_FORMAT_PATTERN = /^\s*(?:[-*]|\d+\.)\s/m;
const EMOTICON_TOKEN_SOURCE =
  '(?:[:;]-?[)(pPdDoO3><|\\/\\\\*]+|[>^<;=~][wWoO_.-][><;=^~])';
const MID_SENTENCE_EMOTICON_SPLIT_PATTERN = new RegExp(
  `((?<=\\s)${EMOTICON_TOKEN_SOURCE}[.,]*)[ \\t]+(?!${EMOTICON_TOKEN_SOURCE}(?:\\s|$))(?=\\S)`,
  'g'
);
const SENTENCE_SPLIT_PATTERN = new RegExp(
  `(?<!\\b(?:dr|mr|ms|mrs|st|no|jl|pt|cv|dll|dsb|dst)[.])(?<=[.!?])\\s+(?!${EMOTICON_TOKEN_SOURCE}(?:\\s|$))`,
  'i'
);
const PROTECTED_CODE_OR_URL_PATTERN = /(`[^`]*`|https?:\/\/\S+)/g;
const PROTECTED_CASUAL_PUNCT_PATTERN = new RegExp(
  `(\`[^\`]*\`|https?:\\/\\/\\S*[^\\s.,]|:[a-zA-Z0-9_+-]+:|<[^>]+>|${EMOTICON_TOKEN_SOURCE})`,
  'g'
);
const AFFECTIONATE_PHRASE_SOURCE =
  '(?:(?:i\\s+)?(?:love|luv)\\s+(?:you+|u)(?:\\s+(?:too+|more|so\\s+much))?|(?:i\\s+)?miss\\s+(?:you+|u)(?:\\s+(?:too+|so\\s+much))?|sweet\\s+dreams|good\\s+morning|good\\s+night|nighty\\s+night|rest\\s+well|sleep\\s+(?:well|tight)|take\\s+care|have\\s+a\\s+(?:great|nice)\\s+day|(?:aku\\s+)?(?:kangen|sayang)(?:\\s+(?:kamu|banget))?)';
const VOCATIVE_SOURCE =
  '(?:bae+|beb+|sayang+|sayangku|baby+|darling+|honey+|cintaku|sya+|sha+|masha|saa+)';
const AFFECTIONATE_VOCATIVE_END_PATTERN = new RegExp(
  `(?:^|\\s)(${AFFECTIONATE_PHRASE_SOURCE}(?:(?:,\\s+|\\s+)${VOCATIVE_SOURCE})?\\.?(?:\\s+${EMOTICON_TOKEN_SOURCE})*)$`,
  'i'
);

export interface SplitReplyOptions {
  /** Uses creator-DM chat bubble style: emoticon/clause-comma splits, shorter bubbles, and no casual commas/periods (except affectionate vocatives). */
  creatorStyle?: boolean;
}

/** Splits off a trailing affectionate phrase with vocative comma (e.g. "i love you, bae.") so its comma and period stay intact. */
function splitAffectionateVocativeSuffix(text: string): { head: string; tail: string } {
  const match = AFFECTIONATE_VOCATIVE_END_PATTERN.exec(text);
  if (!match) {
    return { head: text, tail: '' };
  }
  const tail = match[1];
  return {
    head: text.slice(0, text.length - tail.length),
    tail,
  };
}

function isOrphanPart(text: string, minChars = MIN_BUBBLE_CHARS): boolean {
  const trimmed = text.trim();
  return trimmed.length < minChars || EMOTICON_ONLY_PATTERN.test(trimmed);
}

/** Splits a line after mid-sentence emoticons while leaving inline code and URLs intact. */
function splitAfterEmoticons(line: string): string[] {
  const marked = line
    .split(PROTECTED_CODE_OR_URL_PATTERN)
    .map((segment, index) =>
      index % 2 === 1
        ? segment
        : segment.replace(MID_SENTENCE_EMOTICON_SPLIT_PATTERN, '$1\n')
    )
    .join('');

  return marked
    .split('\n')
    .map((part) => part.trim())
    .filter(Boolean);
}

/** Removes casual commas and periods outside code, URLs, domains, decimals, emoticons, and affectionate vocatives. */
function stripCasualPunctuation(text: string): string {
  const { head, tail } = splitAffectionateVocativeSuffix(text);
  const cleanHead = head
    .split(PROTECTED_CASUAL_PUNCT_PATTERN)
    .map((segment, index) => {
      if (index % 2 === 1) {
        return segment;
      }
      return segment
        .replace(/(?<!\d),(?!\d)[ \t]*/g, ' ')
        .replace(/(?<!\/)\.+(?![\p{L}\p{N}/])/gu, '');
    })
    .join('')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();

  if (!tail) {
    return cleanHead;
  }
  return cleanHead ? `${cleanHead} ${tail}` : tail;
}

/** Avoids cutting inside a UTF-16 surrogate pair when slicing text. */
function safeSliceEnd(value: string, limit: number): number {
  let end = Math.max(0, Math.min(limit, value.length));
  if (end > 0 && end < value.length) {
    const code = value.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      end -= 1;
    }
  }
  return end;
}

/** Splits a long message into chunks that fit comfortably inside Discord's limit. */
function chunkLongText(text: string, limit: number): string[] {
  if (text.length <= limit) return [text];

  const chunks: string[] = [];
  let remaining = text;

  while (remaining.length > limit) {
    let splitAt = remaining.lastIndexOf('\n', limit);
    if (splitAt < Math.floor(limit * 0.5)) {
      splitAt = remaining.lastIndexOf(' ', limit);
    }
    if (splitAt < 1) {
      splitAt = safeSliceEnd(remaining, limit);
    }
    if (splitAt < 1) {
      splitAt = Math.min(limit, remaining.length);
    }

    chunks.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }

  if (remaining) chunks.push(remaining);
  return chunks.filter(Boolean);
}

/** Splits one comma-joined clause near the middle without leaving short orphans or breaking inline code/affectionate vocatives. */
function splitOnBalancedComma(
  text: string,
  minBubbleChars = MIN_BUBBLE_CHARS,
  minTotal = COMMA_SPLIT_MIN_TOTAL,
  preserveAffectionate = false
): string[] {
  if (text.length < minTotal || !text.includes(', ')) {
    return [text];
  }

  const protectedFrom = preserveAffectionate
    ? splitAffectionateVocativeSuffix(text).head.length
    : text.length;
  const midpoint = text.length / 2;
  let bestIndex = -1;
  let bestDistance = Infinity;
  let searchFrom = 0;

  while (true) {
    const commaIndex = text.indexOf(', ', searchFrom);
    if (commaIndex === -1) break;

    const backticksBefore = (text.slice(0, commaIndex).match(/`/g) ?? []).length;
    const insideInlineCode = backticksBefore % 2 === 1;
    if (!insideInlineCode && commaIndex < protectedFrom) {
      const left = text.slice(0, commaIndex).trim();
      const right = text.slice(commaIndex + 2).trim();

      if (
        !isOrphanPart(left, minBubbleChars) &&
        !isOrphanPart(right, minBubbleChars)
      ) {
        const distance = Math.abs(commaIndex - midpoint);
        if (distance < bestDistance) {
          bestDistance = distance;
          bestIndex = commaIndex;
        }
      }
    }

    searchFrom = commaIndex + 2;
  }

  if (bestIndex === -1) return [text];
  return [
    text.slice(0, bestIndex).trim(),
    text.slice(bestIndex + 2).trim(),
  ];
}

/** Truncates without splitting a UTF-16 surrogate pair or leaving an unclosed code fence. */
function truncateSafely(value: string, maxChars: number): string {
  const limit = Math.max(0, maxChars);
  if (value.length <= limit) return value;

  let result = value.slice(0, safeSliceEnd(value, limit)).trimEnd();
  const fenceCount = (result.match(/```/g) ?? []).length;
  if (fenceCount % 2 === 1) {
    const closing = '\n```';
    if (limit < closing.length) {
      return result.slice(0, safeSliceEnd(result, limit));
    }
    if (result.length + closing.length > limit) {
      result = truncateSafely(result, limit - closing.length);
    }
    result = `${result}${closing}`;
  }
  return result;
}

const REDUPLICATION_PATTERN =
  /(?<![\p{L}\p{N}_/'-])([a-zA-Z]{3,})-\1(an|in|nya|ku|mu)?(?![\p{L}\p{N}_/'-])(?!\.[\p{L}\p{N}])/giu;
const REDUPLICATION_EXCLUDED_WORDS = new Set(['win', 'bye', 'boo']);

/** Shortens exact Indonesian reduplicated words (e.g. "kapan-kapan" -> "kapan2", "males-malesan" -> "males2an") outside code, URLs, and tags. */
export function shortenReduplication(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || !trimmed.includes('-') || shouldSkipStretch(trimmed)) {
    return value;
  }

  return trimmed
    .split(PROTECTED_CASUAL_PUNCT_PATTERN)
    .map((segment, index) => {
      if (index % 2 === 1) {
        return segment;
      }
      return segment.replace(
        REDUPLICATION_PATTERN,
        (match, word: string, suffix = '') => {
          const lower = word.toLowerCase();
          if (
            word === word.toUpperCase() ||
            REDUPLICATION_EXCLUDED_WORDS.has(lower)
          ) {
            return match;
          }
          return `${word}2${suffix}`;
        }
      );
    })
    .join('');
}

const LEADING_WAH_PATTERN = /^wah+[,!.\s]+(?=\S)/i;
const NYA_H_DOUBLE_PATTERN =
  /(?<![\p{L}\p{N}])([a-z]{3,}nya)h{2,}(?![\p{L}\p{N}])/giu;
const NYA_H_REAL_WORDS = /^(?:ng|meng|dik|mer|di)?(?:kunyah|unyah|renyah|enyah)h*$/i;
const EMANGNYAH_PATTERN =
  /(?<![\p{L}\p{N}])(emangnya)h+(?![\p{L}\p{N}])/giu;
const SYUKURLAH_PATTERN =
  /(?<![\p{L}\p{N}])syukurlah(?:\s+(?:(?:kalo|kalau)\s+gitu|deh+))?(?![\p{L}\p{N}])/giu;
const STATEMENT_REMINDER_PATTERN =
  /\b(?:jangan\s+(?:terlalu\s+)?(?:lupa|ngebut|diporsir|kecapekan|capek2?|cape2?|keseringan|kebanyakan|begadang|telat|bandel)|(?:ati2|hati2|hati-hati)\s+di\s*jalan|langsung\s+(?:istirahat|rest\s+well|mandi|makan|tidur|bobo)|selamat\s+(?:makan|tidur|jalan2?))\b/i;
const QUESTION_INDICATOR_PATTERN =
  /\b(?:apa|apakah|adakah|benarkah|bisakah|maukah|sudahkah|udahkah|bukankah|tidakkah|haruskah|bolehkah|tahukah|kenapa|knp|mengapa|gimana|gmn|bagaimana|kapan|siapa|dimana|di\s+mana|kemana|ke\s+mana|berapa|belom|belum|kan|kok|masa|serius|beneran|atau|ga|gak|nggak|engga|enggak|bisa|mau|emang|udah|sudah)\b/i;

/** Removes robotic leading "wah", fixes "emangnyah(h)" / "*nyahh" typos, swaps stiff "syukurlah", and strips bogus trailing "?" on pure reminder/advice lines outside code/URLs. */
function normalizeCreatorQuirks(text: string): string {
  const parts = text.split(PROTECTED_CASUAL_PUNCT_PATTERN);
  const cleanedParts = parts.map((segment, index) => {
    if (index % 2 === 1) {
      return segment;
    }
    return segment
      .replace(EMANGNYAH_PATTERN, '$1')
      .replace(NYA_H_DOUBLE_PATTERN, (match, base: string) =>
        NYA_H_REAL_WORDS.test(match) ? match : base
      )
      .replace(SYUKURLAH_PATTERN, 'bagus dehh');
  });

  const plainText = cleanedParts
    .filter((_, index) => index % 2 === 0)
    .join(' ');
  const lastPlainIndex =
    cleanedParts.length % 2 === 1
      ? cleanedParts.length - 1
      : cleanedParts.length - 2;

  if (
    lastPlainIndex >= 0 &&
    /\?+\s*$/.test(cleanedParts[lastPlainIndex]) &&
    STATEMENT_REMINDER_PATTERN.test(plainText) &&
    !QUESTION_INDICATOR_PATTERN.test(plainText)
  ) {
    cleanedParts[lastPlainIndex] = cleanedParts[lastPlainIndex]
      .replace(/\?+\s*$/, '')
      .trimEnd();
  }

  return cleanedParts.join('').trim();
}

/** Doubles single casual question marks (e.g. "ngapain?" -> "ngapain??") outside code, URLs, shortcodes, markup, and emoticons. */
function doubleQuestionMarks(text: string): string {
  if (!text.includes('?')) {
    return text;
  }

  return text
    .split(PROTECTED_CASUAL_PUNCT_PATTERN)
    .map((segment, index) =>
      index % 2 === 1
        ? segment
        : segment.replace(/(?<![?!])\?(?![?!])/g, '??')
    )
    .join('');
}

/** Splits a line at sentence boundaries while keeping inline code and URLs intact. */
function splitSentencesPreservingCode(line: string): string[] {
  const tokens: string[] = [];
  const placeholder = (index: number) => `\u0000CODE${index}\u0000`;
  const masked = line.replace(PROTECTED_CODE_OR_URL_PATTERN, (match) => {
    const idx = tokens.push(match) - 1;
    return placeholder(idx);
  });
  return masked
    .split(SENTENCE_SPLIT_PATTERN)
    .map((part) =>
      part
        .replace(/\u0000CODE(\d+)\u0000/g, (_m, idx) => tokens[Number(idx)] ?? '')
        .trim()
    )
    .filter(Boolean);
}

/** Cleans provider output and splits it into natural message bubbles without a bubble-count cap. */
export function splitReply(
  value: string,
  maxChars: number,
  options: SplitReplyOptions = {}
): string[] {
  const text = truncateSafely(
    value
      .replace(/@(everyone|here)/gi, '@\u200b$1')
      .replace(/<@!?\d+>|<@&\d+>/g, '[mention removed]')
      .trim(),
    maxChars
  );

  if (!text) return [];

  // Keep code blocks and structured lists intact instead of breaking them into chat bubbles.
  if (text.includes('```') || LIST_FORMAT_PATTERN.test(text)) {
    return chunkLongText(text, MAX_SINGLE_BUBBLE_CHARS);
  }

  const creatorStyle = Boolean(options.creatorStyle);
  const minBubbleChars = creatorStyle ? CREATOR_MIN_BUBBLE_CHARS : MIN_BUBBLE_CHARS;
  const normalizedText = creatorStyle
    ? text.replace(LEADING_WAH_PATTERN, '').trim()
    : text;
  if (!normalizedText) return [];

  const rawParts = normalizedText
    .split(/\n+/)
    .flatMap((line) => (creatorStyle ? splitAfterEmoticons(line.trim()) : [line.trim()]))
    .flatMap((line) => splitSentencesPreservingCode(line))
    .flatMap((part) =>
      creatorStyle
        ? splitOnBalancedComma(part.trim(), minBubbleChars, COMMA_SPLIT_MIN_TOTAL, true)
        : splitOnBalancedComma(part.trim())
    )
    .map((part) =>
      creatorStyle
        ? doubleQuestionMarks(
            normalizeCreatorQuirks(
              shortenReduplication(stripCasualPunctuation(part))
            )
          )
        : part
    )
    .filter(Boolean);

  if (rawParts.length === 0) {
    return [];
  }

  if (rawParts.length === 1) {
    return chunkLongText(rawParts[0], MAX_SINGLE_BUBBLE_CHARS);
  }

  // Merge tiny pieces or standalone emoticons so they don't become awkward bubbles.
  const bubbles: string[] = [];
  for (let index = 0; index < rawParts.length; index += 1) {
    let part = rawParts[index];

    if (EMOTICON_ONLY_PATTERN.test(part.trim()) && bubbles.length > 0) {
      bubbles[bubbles.length - 1] = `${bubbles[bubbles.length - 1]} ${part}`;
      continue;
    }

    while (isOrphanPart(part, minBubbleChars) && index + 1 < rawParts.length) {
      index += 1;
      part = `${part} ${rawParts[index]}`;
    }

    if (isOrphanPart(part, minBubbleChars) && bubbles.length > 0) {
      bubbles[bubbles.length - 1] = `${bubbles[bubbles.length - 1]} ${part}`;
    } else {
      bubbles.push(part);
    }
  }

  return bubbles.flatMap((bubble) => chunkLongText(bubble, MAX_SINGLE_BUBBLE_CHARS));
}

export const ALLOWED_REACTION_EMOJIS = [
  '🤍'
] as const;

export type ParsedReactionReply =
  | { kind: 'reaction'; emoji: string }
  | { kind: 'text'; text: string };

const EXACT_REACT_PATTERN = /^\s*\[REACT(?:ED)?:\s*([^\]]+?)\s*\]\s*$/i;
const EXACT_SEEN_PATTERN = /^\s*\[seen\]\s*$/i;
const ANY_REACT_TAG_PATTERN = /\[REACT(?:ED)?:[^\]]*\]/gi;
const STANDALONE_SEEN_TAG_PATTERN =
  /(?<![\p{L}\p{N}_])\[seen\](?![\p{L}\p{N}_])/giu;
const CODE_SPAN_OR_FENCE_PATTERN = /(```[\s\S]*?```|`[^`]*`)/g;

function normalizeEmojiKey(value: string): string {
  return value.trim().replace(/\uFE0F/g, '');
}

const CANONICAL_REACTION_MAP = new Map<string, string>(
  ALLOWED_REACTION_EMOJIS.map((emoji) => [normalizeEmojiKey(emoji), emoji])
);

/** Removes any stray `[REACT:...]`, `[reacted:...]`, or standalone `[seen]` markers (leaving code spans and identifier indexing like `visited[seen]` intact). */
export function stripReactionTags(value: string): string {
  const withoutReact = value.replace(ANY_REACT_TAG_PATTERN, '');
  if (!/\[seen\]/i.test(withoutReact)) {
    return withoutReact.trim();
  }
  return withoutReact
    .split(CODE_SPAN_OR_FENCE_PATTERN)
    .map((segment, index) => {
      if (index % 2 === 1) {
        return segment;
      }
      const replaced = segment.replace(STANDALONE_SEEN_TAG_PATTERN, '');
      return replaced === segment
        ? segment
        : replaced.replace(/[ \t]{2,}/g, ' ');
    })
    .join('')
    .trim();
}

/** Parses `[REACT:<emoji>]`, `[reacted:<emoji>]`, `[seen]`, or bare allowed emoji responses and strips stray markers from text. */
export function parseReactionReply(value: string): ParsedReactionReply {
  if (EXACT_SEEN_PATTERN.test(value)) {
    return { kind: 'text', text: '' };
  }
  const exact = value.match(EXACT_REACT_PATTERN);
  if (exact) {
    const canonical = CANONICAL_REACTION_MAP.get(normalizeEmojiKey(exact[1]));
    if (canonical) {
      return { kind: 'reaction', emoji: canonical };
    }
    return { kind: 'text', text: '' };
  }

  const bareEmoji = CANONICAL_REACTION_MAP.get(normalizeEmojiKey(value));
  if (bareEmoji) {
    return { kind: 'reaction', emoji: bareEmoji };
  }

  return {
    kind: 'text',
    text: stripReactionTags(value),
  };
}

const TRAILING_EMOTICON_PATTERN =
  /\s+(?:[:;][)(pPdDoO3><|/\\]+|[>^<;=][wWoO_.-][><;=^]|[:;=]-?[)(pPdDoO]+|[^\p{L}\p{N}\s]+)$/u;
const STRETCH_EXCLUDED_ENDINGS = /[qvxzj]$/i;
const STRETCH_EXCLUDED_WORDS = /^[wk]{3,}$/i;
const STRETCH_SHORT_WORDS = new Set(['ya', 'hi', 'oh', 'eh', 'ok', 'no', 'ga']);
const PROTECTED_INLINE_TOKEN_PATTERN = /(`[^`]*`|:[a-zA-Z0-9_+-]+:|<[^>]+>)/g;
const INLINE_SHORT_STRETCH_PATTERN =
  /(?<![\p{L}\p{N}_/'-])(?<![\p{L}\p{N}]\.)(ya|hi|eh|ok|no|ga|oh[ \t]+iya)(?![\p{L}\p{N}_/'-])(?!\.[\p{L}\p{N}])/giu;
const TRAILING_INLINE_CODE_PATTERN = /`[^`]*`[^\p{L}\p{N}\s]*$/u;

function shouldSkipStretch(trimmed: string): boolean {
  return (
    !trimmed ||
    trimmed.includes('```') ||
    /https?:\/\//i.test(trimmed) ||
    LIST_FORMAT_PATTERN.test(trimmed)
  );
}

/**
 * Stretches whitelisted inline short words (e.g. "ya", "hi", "eh", "ok", "no", "ga", "oh iya")
 * while skipping code blocks, inline code, Discord shortcodes, URLs, domains, hyphen/slash tokens,
 * newlines between "oh" and "iya", and ALL-CAPS tokens.
 */
export function stretchInlineShortWords(value: string): string {
  const trimmed = value.trim();
  if (shouldSkipStretch(trimmed)) {
    return value;
  }

  return trimmed
    .split(PROTECTED_INLINE_TOKEN_PATTERN)
    .map((segment, index) => {
      // Odd indices are captured protected tokens (inline code, :shortcode:, <markup>).
      if (index % 2 === 1) {
        return segment;
      }
      return segment.replace(INLINE_SHORT_STRETCH_PATTERN, (match) =>
        match === match.toUpperCase()
          ? match
          : `${match}${match[match.length - 1]}`
      );
    })
    .join('');
}

/**
 * Adds one extra copy of the final letter on casual text endings and whitelisted
 * short response words (e.g. "good morning" -> "good morningg",
 * "ya aku kurang tau" -> "yaa aku kurang tauu", "oh ya" -> "oh yaa",
 * "oh iya aku lupa" -> "oh iyaa aku lupaa", "kangen :>" -> "kangenn :>").
 * Skips code blocks, inline code, shortcodes, URLs, lists, already-doubled endings,
 * uppercase acronyms, and unlisted short words.
 */
export function stretchEndingLetter(value: string): string {
  const trimmed = value.trim();
  if (shouldSkipStretch(trimmed)) {
    return value;
  }

  const base = stretchInlineShortWords(trimmed);
  let core = base;
  let trailing = '';
  while (true) {
    const match = TRAILING_EMOTICON_PATTERN.exec(core);
    if (!match) break;
    trailing = `${match[0]}${trailing}`;
    core = core.slice(0, match.index);
  }

  if (TRAILING_INLINE_CODE_PATTERN.test(core.trimEnd())) {
    return base;
  }

  const wordMatch = /(^|\s)([a-zA-Z]{2,})([^\p{L}\p{N}]*)$/u.exec(core);
  if (!wordMatch) {
    return base;
  }

  const [, prefix, word, punct] = wordMatch;
  if (word.length === 2 && !STRETCH_SHORT_WORDS.has(word.toLowerCase())) {
    return base;
  }
  // Preserve uppercase acronyms like "WIB", "DNS", or "PDF".
  if (word === word.toUpperCase()) {
    return base;
  }
  const lastChar = word[word.length - 1];
  const prevChar = word[word.length - 2];
  if (
    lastChar.toLowerCase() === prevChar.toLowerCase() ||
    STRETCH_EXCLUDED_ENDINGS.test(lastChar) ||
    STRETCH_EXCLUDED_WORDS.test(word)
  ) {
    return base;
  }

  const stretched = `${core.slice(0, wordMatch.index)}${prefix}${word}${lastChar}${punct}${trailing}`;
  return stretched;
}

/** Brief natural pause (0.8–2.5s) before placing a reaction-only response. */
export function getReactionDelayMs(): number {
  return 800 + Math.floor(Math.random() * 1_701);
}

/**
 * Random pause before Masha starts typing in the creator's DM:
 * 4–12s for normal chats, 1–3.5s during active back-and-forth chat,
 * 1–2.5s for urgent/serious/technical messages.
 */
export function getCreatorDmTypingDelayMs(
  isUrgent = false,
  isActiveChat = false
): number {
  if (isUrgent) {
    return 1_000 + Math.floor(Math.random() * 1_501);
  }
  if (isActiveChat) {
    return 1_000 + Math.floor(Math.random() * 2_501);
  }
  return 4_000 + Math.floor(Math.random() * 8_001);
}

/** Waits a set time before starting to type. */
export function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Maps response length to a natural 1.2–12 second typing delay (public/non-creator). */
export function getReplyDelayMs(textLength: number, maxChars: number): number {
  const safeLength = Math.min(Math.max(textLength, 0), Math.max(maxChars, 1));
  const msPerChar = 55 + Math.random() * 30;
  const rawDelay = 800 + Math.round(safeLength * msPerChar);
  return Math.min(Math.max(rawDelay, 1_200), 12_000);
}

/** Maps response length to a slower, more reflective 2–16 second typing delay for creator DMs. */
export function getCreatorReplyDelayMs(textLength: number, maxChars: number): number {
  const safeLength = Math.min(Math.max(textLength, 0), Math.max(maxChars, 1));
  const msPerChar = 85 + Math.random() * 45;
  const rawDelay = 1_200 + Math.round(safeLength * msPerChar);
  return Math.min(Math.max(rawDelay, 2_000), 16_000);
}

/** Brief pause (0.8–2.2s) before starting to type a follow-up bubble in creator DMs. */
export function getInterBubblePauseMs(): number {
  return 800 + Math.floor(Math.random() * 1_401);
}

/**
 * Picks whether to simulate typing -> stopping -> typing again in creator DMs.
 * Skips urgent/technical and super short replies (<15 chars), and slows down
 * less frequently during active back-and-forth chat (15% only for >=45 chars).
 */
export function shouldPauseWhileTyping(
  textLength: number,
  isUrgent: boolean,
  isActiveChat = false
): boolean {
  if (isUrgent) {
    return false;
  }
  if (isActiveChat) {
    return textLength >= 45 && Math.random() < 0.15;
  }
  if (textLength < 15) {
    return false;
  }
  const chance = textLength < 35 ? 0.25 : 0.45;
  return Math.random() < chance;
}

/**
 * Pause without refreshing Discord's ~10s typing indicator (11.5–14s) so the
 * indicator visibly fades out for ~1.5–4s before typing resumes.
 */
export function getTypingStopPauseMs(): number {
  return 11_500 + Math.floor(Math.random() * 2_501);
}

/** Second typing burst (2.5–7s) after pausing mid-thought in creator DMs. */
export function getResumeTypingDelayMs(textLength: number, maxChars: number): number {
  const safeLength = Math.min(Math.max(textLength, 0), Math.max(maxChars, 1));
  const rawDelay = 2_500 + Math.round(Math.min(safeLength, 90) * (30 + Math.random() * 20));
  return Math.min(Math.max(rawDelay, 2_500), 7_000);
}

/** Waits for the composing delay and refreshes Discord's typing indicator. */
export async function waitWhileTyping(
  delayMs: number,
  sendTyping: () => Promise<unknown>,
  shouldCancel?: () => boolean
): Promise<void> {
  let remaining = delayMs;
  let untilRefresh = 8_000;
  const pollStep = shouldCancel ? 250 : 8_000;

  while (remaining > 0) {
    if (shouldCancel?.()) return;
    const step = Math.min(remaining, untilRefresh, pollStep);
    await wait(step);
    remaining -= step;
    untilRefresh -= step;
    if (shouldCancel?.()) return;
    if (remaining > 0 && untilRefresh <= 0) {
      untilRefresh = 8_000;
      try {
        await sendTyping();
      } catch {
        // Ignore transient typing indicator failures so the reply still sends.
      }
    }
  }
}