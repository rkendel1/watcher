/** Title normalization used for identity lookups and import matching. Deterministic and locale-independent. */

const ARTICLE = /^(the|a|an)\s+/;

/**
 * "The Queen’s Gambit" → "queens gambit"; "Amélie" → "amelie"; "Love, Death & Robots" → "love death and robots".
 * Locale-independent on purpose (no toLocaleLowerCase / Intl), so server, browser and tests agree.
 */
export function normalizeTitle(raw: string): string {
  return raw
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(ARTICLE, "")
    .trim();
}

/** Words for full-text search fields: normalized, de-duplicated. */
export function searchWords(...parts: Array<string | readonly string[] | undefined | null>): string {
  const words = new Set<string>();
  for (const part of parts) {
    if (!part) continue;
    for (const p of typeof part === "string" ? [part] : part) {
      for (const w of p.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").split(" ")) {
        if (w) words.add(w);
      }
    }
  }
  return [...words].join(" ");
}

/** A short stable hash (FNV-1a, 32-bit, hex) for dedupe keys. Not cryptographic. */
export function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}
