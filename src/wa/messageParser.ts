const MAX_UNWRAP_DEPTH = 5;
const MAX_EPHEMERAL_SECONDS = 7_776_000; // 90 days
const FUTURE_CLOCK_SKEW_MS = 120_000;
const EPHEMERAL_SETTING_PROTOCOL_TYPE = 3;

export interface ParsedWaMessage {
  text: string;
  replyContext?: string;
  ephemeralExpiration?: number;
  /** True for control updates like EPHEMERAL_SETTING that carry metadata but no chat text. */
  ignored?: boolean;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

/** Converts Baileys protobuf timestamps (number, string, bigint, Long) safely to Unix ms. */
export function toUnixMs(timestamp: unknown): number | null {
  let num: number;
  if (typeof timestamp === 'number') {
    num = timestamp;
  } else if (typeof timestamp === 'bigint') {
    num = Number(timestamp);
  } else if (typeof timestamp === 'string') {
    num = Number(timestamp.trim());
  } else if (timestamp && typeof timestamp === 'object') {
    const obj = timestamp as Record<string, unknown>;
    if (typeof obj.toNumber === 'function') {
      num = Number((obj.toNumber as () => unknown)());
    } else if (typeof obj.low === 'number' && typeof obj.high === 'number') {
      const low = obj.low >>> 0;
      const high = obj.high >>> 0;
      num = high * 2 ** 32 + low;
    } else {
      return null;
    }
  } else {
    return null;
  }

  if (!Number.isFinite(num) || num <= 0) {
    return null;
  }
  return num < 1e12 ? Math.round(num * 1000) : Math.round(num);
}

/** Accepts messages within `[now - maxAgeMs, now + 120s]` to tolerate minor NTP drift. */
export function isFreshInboundMessage(
  timestampMs: number | null,
  maxAgeMs = 300_000,
  now = Date.now()
): boolean {
  if (timestampMs === null || !Number.isFinite(timestampMs)) {
    return false;
  }
  return timestampMs >= now - maxAgeMs && timestampMs <= now + FUTURE_CLOCK_SKEW_MS;
}

/**
 * Unwraps ephemeral/view-once/documentWithCaption wrappers up to depth 5.
 * Deliberately does NOT unwrap `editedMessage` so old edited messages cannot
 * bypass freshness checks via `protocolMessage`.
 */
export function unwrapWaMessage(
  rawMessage: unknown,
  maxDepth = MAX_UNWRAP_DEPTH
): Record<string, unknown> | null {
  let current = asRecord(rawMessage);
  let depth = 0;

  while (current && depth < maxDepth) {
    const ephemeral = asRecord(asRecord(current.ephemeralMessage)?.message);
    if (ephemeral) {
      current = ephemeral;
      depth += 1;
      continue;
    }
    const viewOnce = asRecord(asRecord(current.viewOnceMessage)?.message);
    if (viewOnce) {
      current = viewOnce;
      depth += 1;
      continue;
    }
    const viewOnceV2 = asRecord(asRecord(current.viewOnceMessageV2)?.message);
    if (viewOnceV2) {
      current = viewOnceV2;
      depth += 1;
      continue;
    }
    const viewOnceV2Ext = asRecord(
      asRecord(current.viewOnceMessageV2Extension)?.message
    );
    if (viewOnceV2Ext) {
      current = viewOnceV2Ext;
      depth += 1;
      continue;
    }
    const docCaption = asRecord(
      asRecord(current.documentWithCaptionMessage)?.message
    );
    if (docCaption) {
      current = docCaption;
      depth += 1;
      continue;
    }
    break;
  }

  return current;
}

function readValidExpiration(value: unknown): number | undefined {
  if (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= MAX_EPHEMERAL_SECONDS
  ) {
    return value;
  }
  return undefined;
}

function extractTextAndContext(message: Record<string, unknown>): {
  text: string;
  contextInfo: Record<string, unknown> | null;
} {
  if (typeof message.conversation === 'string') {
    return { text: message.conversation.trim(), contextInfo: null };
  }

  const ext = asRecord(message.extendedTextMessage);
  if (ext && typeof ext.text === 'string') {
    return {
      text: ext.text.trim(),
      contextInfo: asRecord(ext.contextInfo),
    };
  }

  for (const key of ['imageMessage', 'videoMessage', 'documentMessage'] as const) {
    const media = asRecord(message[key]);
    if (media && typeof media.caption === 'string' && media.caption.trim()) {
      return {
        text: media.caption.trim(),
        contextInfo: asRecord(media.contextInfo),
      };
    }
  }

  return { text: '', contextInfo: null };
}

/** Extracts clean text, optional quoted reply context, and disappearing-message timer. */
export function parseWaIncomingMessage(
  rawMessage: unknown
): ParsedWaMessage | null {
  const inner = unwrapWaMessage(rawMessage);
  if (!inner) return null;

  // Reject editedMessage, reactions, key distribution, and control messages (except EPHEMERAL_SETTING).
  if (inner.editedMessage || inner.reactionMessage || inner.senderKeyDistributionMessage) {
    return null;
  }

  const protocol = asRecord(inner.protocolMessage);
  if (protocol) {
    if (protocol.type === EPHEMERAL_SETTING_PROTOCOL_TYPE) {
      const exp = readValidExpiration(protocol.ephemeralExpiration);
      if (exp !== undefined) {
        return { text: '', ephemeralExpiration: exp, ignored: true };
      }
    }
    return null;
  }

  const { text, contextInfo } = extractTextAndContext(inner);
  if (!text) return null;

  const result: ParsedWaMessage = { text };

  const exp = readValidExpiration(contextInfo?.expiration);
  if (exp !== undefined) {
    result.ephemeralExpiration = exp;
  }

  if (contextInfo?.quotedMessage) {
    const quotedInner = unwrapWaMessage(contextInfo.quotedMessage);
    if (quotedInner && !quotedInner.protocolMessage && !quotedInner.editedMessage) {
      const quoted = extractTextAndContext(quotedInner);
      if (quoted.text) {
        result.replyContext = quoted.text;
      }
    }
  }

  return result;
}

/** Strips raw URLs and slices safely without cutting inside a UTF-16 surrogate pair. */
export function safeWaPromptText(value: string, maxChars = 4_000): string {
  const cleaned = value.replace(/https?:\/\/\S+/gi, '[link removed]').trim();
  const limit = Math.max(0, maxChars);
  if (cleaned.length <= limit) return cleaned;

  let end = limit;
  if (end > 0) {
    const code = cleaned.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      end -= 1;
    }
  }
  return cleaned.slice(0, end).trimEnd();
}
