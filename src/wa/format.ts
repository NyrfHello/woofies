const PROTECTED_WA_FORMAT_PATTERN =
  /(```[\s\S]*?```|`[^`]*`|https?:\/\/\S+)/g;

/**
 * Converts Discord-style `**bold**` and `__underline__` to WhatsApp `*bold*`
 * and `_italic_` outside fenced/inline code blocks and URLs, while leaving
 * math (`2**3`), plain chat text, and single-`*` emoticons (`;*`) intact.
 */
export function formatMarkdownForWhatsApp(text: string): string {
  if (!text || (!text.includes('**') && !text.includes('__'))) {
    return text;
  }

  return text
    .split(PROTECTED_WA_FORMAT_PATTERN)
    .map((segment, index) => {
      // Odd indices are fenced code blocks, inline code, or URLs.
      if (index % 2 === 1) {
        return segment;
      }
      return segment
        .replace(
          /(?<![\p{L}\p{N}*])\*\*(?!\s)([^*\n]+?)(?<!\s)\*\*(?![\p{L}\p{N}*])/gu,
          '*$1*'
        )
        .replace(
          /(?<![\p{L}\p{N}_])__(?!\s)([^_\n]+?)(?<!\s)__(?![\p{L}\p{N}_])/gu,
          '_$1_'
        );
    })
    .join('');
}
