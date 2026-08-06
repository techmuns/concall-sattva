// keywords.mjs — Sattva's fixed concall keyword set + a DETERMINISTIC scanner (no LLM).
//
// CONCALL_KEYWORDS is a single configurable constant Sattva can edit. scanKeywords() is a pure,
// case-insensitive, word-boundary scan of the concall text: it reports, per keyword, whether it is
// present, how many times, and one representative sentence. Never throws (empty text → all absent).

/** The fixed keyword set Sattva scans every concall for. Edit this one list to change the scan. */
export const CONCALL_KEYWORDS = [
  "volume growth",
  "new",
  "debt reduction",
  "expansion",
  "capabilities",
  "price hike",
  "disruption",
  "operating leverage",
  "vision",
];

/** Escape a string for literal use inside a RegExp. */
function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * A case-insensitive, word-boundary regex for a keyword or multi-word phrase. Internal whitespace in
 * a phrase matches any run of whitespace; `\b` anchors both ends so "new" does NOT match "renew" or
 * "news", and "volume growth" is matched as a phrase.
 */
function keywordRe(keyword) {
  const parts = String(keyword).trim().split(/\s+/).filter(Boolean).map(escapeRe);
  if (!parts.length) return /$^/; // an empty keyword can never match
  return new RegExp(`\\b${parts.join("\\s+")}\\b`, "gi");
}

/** One representative sentence containing the first match of `re` in `text`, whitespace-collapsed and
 *  capped at ~200 chars; null when there is no match. Pure. */
function sampleFor(text, re) {
  re.lastIndex = 0;
  const m = re.exec(text);
  if (!m) return null;
  const hit = m.index;
  const end = hit + m[0].length;
  // Walk out to the nearest sentence terminators (. ! ? or newline) around the match.
  let s = hit;
  while (s > 0 && !/[.!?\n]/.test(text[s - 1])) s--;
  let e = end;
  while (e < text.length && !/[.!?\n]/.test(text[e])) e++;
  if (e < text.length) e++; // include the closing terminator
  const sentence = text.slice(s, e).replace(/\s+/g, " ").trim();
  if (!sentence) return null;
  return sentence.length > 200 ? sentence.slice(0, 200).trim() : sentence;
}

/**
 * Scan `text` for each keyword. Returns [{ keyword, present, count, sample }] in `keywords` order:
 *   • count   = number of word-boundary, case-insensitive occurrences (phrases matched as phrases)
 *   • present = count > 0
 *   • sample  = a representative sentence for the FIRST hit (≤ ~200 chars), or null
 * Pure and defensive: a non-string / empty text yields every keyword absent (count 0, sample null).
 */
export function scanKeywords(text, keywords = CONCALL_KEYWORDS) {
  const t = typeof text === "string" ? text : "";
  const list = Array.isArray(keywords) ? keywords : CONCALL_KEYWORDS;
  return list.map((keyword) => {
    const re = keywordRe(keyword);
    const matches = t ? t.match(re) : null;
    const count = matches ? matches.length : 0;
    return { keyword, present: count > 0, count, sample: count > 0 ? sampleFor(t, re) : null };
  });
}
