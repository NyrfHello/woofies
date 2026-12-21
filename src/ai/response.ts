/** Cleans provider output and makes up to four natural Discord message bubbles. */
export function splitReply(value: string, maxChars: number): string[] {
  const text = value
    .replace(/@everyone|@here/gi, '@\u200beveryone')
    .replace(/<@!?\d+>|<@&\d+>/g, '[mention removed]')
    .trim()
    .slice(0, maxChars);

  if (!text) return [];
  const parts = text.match(/.*?(?:\.{2,}|[.!?,](?=\s|$)|$)/gs)?.map((part) => part.trim()).filter(Boolean) ?? [text];
  if (parts.length <= 1) {
    if (text.length <= 1000) return [text];
    const splitAt = text.lastIndexOf(' ', 1000);
    if (splitAt < 1) return [text];
    return [text.slice(0, splitAt).trim(), text.slice(splitAt).trim()];
  }

  const substantialParts: string[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    let part = parts[index];
    while (part.length < 45 && index + 1 < parts.length) {
      index += 1;
      part = `${part} ${parts[index]}`;
    }
    substantialParts.push(part);
  }

  if (substantialParts.length <= 4) return substantialParts;
  return [...substantialParts.slice(0, 3), substantialParts.slice(3).join(' ')];
}

/** Random 5–10 second pause before Woofies starts typing in the creator's DM. */
export function getCreatorDmTypingDelayMs(): number {
  return 5_000 + Math.floor(Math.random() * 5_001);
}

/** Waits a set time before starting to type. */
export function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Maps response length to a 5–30 second composing delay. */
export function getReplyDelayMs(textLength: number, maxChars: number): number {
  const progress = Math.min(Math.max(textLength, 0) / Math.max(maxChars, 1), 1);
  return 5_000 + Math.round(progress * 25_000);
}

/** Waits for the composing delay and refreshes Discord's typing indicator. */
export async function waitWhileTyping(
  delayMs: number,
  sendTyping: () => Promise<unknown>
): Promise<void> {
  let remaining = delayMs;
  while (remaining > 0) {
    const step = Math.min(remaining, 8_000);
    await new Promise<void>((resolve) => setTimeout(resolve, step));
    remaining -= step;
    if (remaining > 0) await sendTyping();
  }
}
