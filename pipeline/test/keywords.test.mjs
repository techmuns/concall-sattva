// keywords.test.mjs — offline unit tests for the deterministic keyword scanner (no LLM, no deps).
// Run: node pipeline/test/keywords.test.mjs

import { scanKeywords, CONCALL_KEYWORDS } from "../lib/keywords.mjs";

let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS" : "FAIL") + " — " + m); if (!c) fails++; };
const noThrow = (fn, m) => { try { fn(); ok(true, m); } catch (e) { ok(false, `${m} (threw: ${e.message})`); } };
const find = (hits, kw) => hits.find((h) => h.keyword === kw);

// ── shape: one entry per configured keyword ──
{
  const hits = scanKeywords("nothing here");
  ok(hits.length === CONCALL_KEYWORDS.length, "one entry per configured keyword");
  ok(hits.every((h) => "keyword" in h && "present" in h && "count" in h && "sample" in h), "entry shape {keyword,present,count,sample}");
}

// ── word-boundary: "new" must NOT match renew / news / newer ──
ok(find(scanKeywords("We renew the news and renewed newer plans."), "new").count === 0, "word-boundary: 'new' does not match renew/news/newer");
ok(find(scanKeywords("A new plant and a new line. Something new."), "new").count === 3, "'new' counts only real word-boundary occurrences (3)");

// ── multi-word phrase matched as a phrase (whitespace-flexible, not reordered) ──
ok(find(scanKeywords("Volume growth was strong. volume   growth continued. Growth in volume elsewhere."), "volume growth").count === 2, "phrase 'volume growth' matched as a phrase, not reordered");
{
  const hits = scanKeywords("We plan a big debt reduction and operating leverage kicks in.");
  ok(find(hits, "debt reduction").count === 1 && find(hits, "operating leverage").count === 1, "multi-word phrases counted");
}

// ── case-insensitive ──
ok(find(scanKeywords("EXPANSION and Expansion and expansion"), "expansion").count === 3, "case-insensitive counting (3)");

// ── present flag ──
{
  const hits = scanKeywords("A new expansion, nothing else.");
  ok(find(hits, "new").present === true && find(hits, "vision").present === false, "present = count > 0");
}

// ── sample capture: a representative sentence for the first hit, ≤ ~200 chars ──
{
  const hits = scanKeywords("Intro sentence. We announced a major expansion at Dahej this year. Another line.");
  const s = find(hits, "expansion").sample;
  ok(typeof s === "string" && /expansion/i.test(s) && s.length <= 200, "sample: sentence containing the hit, ≤ ~200 chars");
}
ok(find(scanKeywords("no hits at all"), "expansion").sample === null, "sample: null when absent");
ok(find(scanKeywords("x".repeat(300) + " expansion " + "y".repeat(300)), "expansion").sample.length <= 200, "sample: capped ~200 chars even for a huge sentence");

// ── configurable keyword set argument ──
ok(find(scanKeywords("we have a moat", ["moat", "castle"]), "moat").present === true && find(scanKeywords("we have a moat", ["moat", "castle"]), "castle").present === false, "accepts a custom keyword list");

// ── empty / non-string: all absent, never throws ──
noThrow(() => scanKeywords(""), "empty text → no throw");
noThrow(() => scanKeywords(null), "null → no throw");
noThrow(() => scanKeywords(undefined), "undefined → no throw");
ok(scanKeywords("").every((h) => h.present === false && h.count === 0 && h.sample === null), "empty text → every keyword absent, count 0, sample null");

console.log(fails === 0 ? "\nKEYWORDS (scanKeywords) OFFLINE TESTS OK" : `\n${fails} FAILURE(S)`);
process.exit(fails ? 1 : 0);
