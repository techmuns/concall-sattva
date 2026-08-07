// reportsearch.test.mjs — offline unit tests for the in-report keyword search (no DOM, no CDN).
// Run: node worker/test/reportsearch.test.mjs
//
// buildReportSearchIndex / searchReportIndex (public/js/report.js) are pure and DOM-free, so they test
// in Node against the real sample report. The UI wiring (dropdown, jump, highlight) lives in app.js and
// is exercised by the owner's manual QA.

import { readFile } from "node:fs/promises";
import { buildReportSearchIndex, searchReportIndex } from "../../public/js/report.js";

let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS" : "FAIL") + " — " + m); if (!c) fails++; };
const noThrow = (fn, m) => { try { fn(); ok(true, m); } catch (e) { ok(false, `${m} (threw: ${e.message})`); } };

const sample = JSON.parse(await readFile(new URL("../../public/data/sample-report.json", import.meta.url), "utf8"));

// ══ buildReportSearchIndex — a guarded, flat index over the report text ══
const idx = buildReportSearchIndex(sample);
ok(Array.isArray(idx) && idx.length > 20, "index: builds a non-trivial index from the sample");
ok(idx.every((e) => e && typeof e.id === "string" && typeof e.section === "string" && typeof e.kind === "string" && typeof e.text === "string" && e.text.length), "index: every entry has {id, section, kind, non-empty text}");
ok(idx.every((e) => e.id.startsWith("sec-")), "index: every entry targets a section anchor (sec-*)");
{
  const sections = new Set(idx.map((e) => e.section));
  ["Key Takeaways", "About", "Earnings", "Concall", "Keywords", "Q&A", "Thesis", "Model", "Valuation", "Verdict"].forEach((s) => ok(sections.has(s), `index: covers the ${s} section`));
}
// takeaways, risks, catalysts, qa are all indexed with the right anchor
ok(idx.some((e) => e.id === "sec-takeaways" && e.kind === "Takeaway" && /cGMP/.test(e.text)), "index: key takeaways indexed under sec-takeaways");
ok(idx.some((e) => e.id === "sec-keywords" && e.kind === "Catalyst" && /Dahej/.test(e.text)), "index: catalysts indexed under sec-keywords");
ok(idx.some((e) => e.id === "sec-qa" && e.kind === "Q&A" && /Rohit Nagraj/.test(e.text)), "index: Q&A exchanges indexed under sec-qa (analyst name searchable)");
ok(idx.some((e) => e.id === "sec-verdict" && /Hold-watch/.test(e.text)), "index: the verdict/conviction is indexed under sec-verdict");

// ══ searchReportIndex — ranked substring matches ══
{
  const r = searchReportIndex(idx, "margin", 10);
  ok(r.length > 0 && r.length <= 10, "search: 'margin' returns 1..10 ranked hits");
  ok(r.every((h) => /margin/i.test(h.snippet)), "search: every hit's snippet actually contains the query");
  ok(r.every((h) => h.id && h.section && h.kind && typeof h.snippet === "string"), "search: hit shape { id, section, kind, snippet }");
}
// a word-START match ranks above a mid-word match
{
  const r = searchReportIndex(idx, "margin", 10);
  const firstWordStart = /(^|[^a-z])margin/i.test(r[0].snippet.replace(/…/g, ""));
  ok(firstWordStart, "search: a word-start match ranks first ('Margin …' before 'EBITDA margin')");
}
// section mapping: an analyst name only exists in the Q&A section
ok(searchReportIndex(idx, "Nitin Agarwal", 5).every((h) => h.id === "sec-qa"), "search: 'Nitin Agarwal' resolves only to the Q&A section");
// R32 appears across concall + verdict
{
  const secs = new Set(searchReportIndex(idx, "R32", 10).map((h) => h.section));
  ok(secs.size >= 2, "search: 'R32' surfaces matches across multiple sections");
}
// limit is respected
ok(searchReportIndex(idx, "the", 3).length <= 3, "search: honours the result limit");
// no match / too-short / empty query
ok(searchReportIndex(idx, "zznotpresent", 10).length === 0, "search: a non-occurring term → []");
ok(searchReportIndex(idx, "a", 10).length === 0, "search: a single-char query → [] (min 2 chars)");
ok(searchReportIndex(idx, "   ", 10).length === 0, "search: a blank query → []");

// ══ snippet windowing ══
{
  // a long entry is elided; a short entry is returned whole
  const longHit = searchReportIndex(idx, "cGMP", 12).find((h) => h.snippet.includes("…"));
  ok(longHit && longHit.snippet.length <= 110, "snippet: a long line is windowed to a short excerpt with … elision");
  ok(searchReportIndex(idx, "cGMP", 12).some((h) => !h.snippet.includes("…")), "snippet: a short line is returned whole (no elision)");
}

// ══ guards: partial / empty / malformed never throw ══
noThrow(() => buildReportSearchIndex(null), "guard: buildReportSearchIndex(null) no throw");
noThrow(() => buildReportSearchIndex({}), "guard: buildReportSearchIndex({}) no throw");
noThrow(() => buildReportSearchIndex({ concall: "oops", key_takeaways: 5, next_steps: null }), "guard: malformed report no throw");
ok(buildReportSearchIndex({}).length === 0 && buildReportSearchIndex(null).length === 0, "guard: empty/null report → empty index");
noThrow(() => searchReportIndex(null, "x"), "guard: searchReportIndex(null, …) no throw");
noThrow(() => searchReportIndex(undefined, "x"), "guard: searchReportIndex(undefined, …) no throw");
ok(searchReportIndex(null, "margin").length === 0 && searchReportIndex([], "margin").length === 0, "guard: no index → []");
// a legacy/base report (no earnings/keywords/qa/call_over_call) still indexes its core sections
{
  const base = JSON.parse(JSON.stringify(sample));
  delete base.earnings; delete base.concall.keyword_hits; delete base.concall.catalysts; delete base.concall.qa; delete base.call_over_call;
  const bidx = buildReportSearchIndex(base);
  ok(bidx.length > 0 && !bidx.some((e) => e.id === "sec-qa" || e.id === "sec-keywords"), "guard: a base report indexes core sections, none for the absent optional ones");
  ok(searchReportIndex(bidx, "cGMP", 5).length > 0, "guard: search still works on a base report");
}

console.log(fails === 0 ? "\nIN-REPORT SEARCH (report.js) OFFLINE TESTS OK" : `\n${fails} FAILURE(S)`);
process.exit(fails ? 1 : 0);
