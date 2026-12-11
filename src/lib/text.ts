const NAMED_ENTITIES: Record<string, string> = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  '#39': "'",
  ndash: '–',
  mdash: '—',
  laquo: '«',
  raquo: '»',
  hellip: '…',
};

/**
 * Decodes common HTML entities and strips HTML tags into clean plain text
 * suitable for card excerpts, metadata descriptions, and word counting.
 */
export function stripHtml(value?: string | null): string {
  if (!value) return '';

  return String(value)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#x?[0-9a-f]+|[a-z0-9]+);/gi, (match, entity: string) => {
      const lower = entity.toLowerCase();
      if (lower.startsWith('#x')) {
        const code = Number.parseInt(lower.slice(2), 16);
        return Number.isNaN(code) ? match : String.fromCodePoint(code);
      }
      if (lower.startsWith('#')) {
        const code = Number.parseInt(lower.slice(1), 10);
        return Number.isNaN(code) ? match : String.fromCodePoint(code);
      }
      return NAMED_ENTITIES[lower] ?? match;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

/** Splits a comma/Arabic-comma separated technologies string into clean badges. */
export function parseTechnologies(value?: string | null, limit = 0): string[] {
  if (!value) return [];
  const items = String(value)
    .split(/[,،]+/)
    .map((item) => item.trim())
    .filter(Boolean);
  return limit > 0 ? items.slice(0, limit) : items;
}
