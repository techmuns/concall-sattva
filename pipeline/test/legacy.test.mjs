// legacy.test.mjs — consolidated end-to-end defensiveness for a BASE report that predates every
// post-template feature (no earnings / keyword_hits / catalysts / qa / call_over_call). Confirms it:
//   (1) validates against report.schema.json after the normal salvage pass, with NO false "partial";
//   (2) builds BOTH export models (PDF + Excel) with no throw and NO phantom sections;
//   (3) projects to a /api/summary card with the new fields degraded to null / 0 / [].
// Run: node pipeline/test/legacy.test.mjs  (pure — no network, no DOM, no LLM)

import { readFile } from "node:fs/promises";
import { salvageReport } from "../lib/salvage.mjs";
import { validate } from "../lib/validate.mjs";
import { buildConcallSummary } from "../lib/summary.mjs";
import { buildPdfModel, buildWorkbookModel } from "../../public/js/export.js";

let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS" : "FAIL") + " — " + m); if (!c) fails++; };
const noThrow = (fn, m) => { try { fn(); ok(true, m); } catch (e) { ok(false, `${m} (threw: ${e.message})`); } };

const F = (p) => new URL(p, import.meta.url);
const schema = JSON.parse(await readFile(F("../../public/data/report.schema.json"), "utf8"));
const sample = JSON.parse(await readFile(F("../../public/data/sample-report.json"), "utf8"));

// BASE = a legacy report predating every post-template feature. Derived from the sample so the ORIGINAL
// required sections stay valid; then strip earnings + keyword_hits + catalysts + qa + call_over_call and
// clear the base dates so even the ESTIMATED upcoming_result has no anchor (→ null).
const base = JSON.parse(JSON.stringify(sample));
delete base.earnings;
delete base.concall.keyword_hits; delete base.concall.catalysts; delete base.concall.qa;
delete base.call_over_call; // (the sample has none anyway)
base.meta.sources.concall_date = null;

// ── 1 · validates after the normal salvage pass, and is NOT falsely marked partial ──
const s = salvageReport(base, schema);
ok(s.ok && s.fatal.length === 0, "base: salvages ok (nothing load-bearing broken)");
ok(s.degraded.length === 0, "base: NOT marked partial for the absent optional sections (no false 'data unavailable')");
ok(validate(schema, s.report, schema).length === 0, "base: the salvaged report validates against report.schema.json");
ok(s.report.earnings && !("call_over_call" in s.report), "base: earnings backfilled to a valid empty; absent call_over_call left out");

// ── 2 · both export models build with no throw and NO phantom sections ──
noThrow(() => buildPdfModel(base), "base: buildPdfModel does not throw");
noThrow(() => buildWorkbookModel(base), "base: buildWorkbookModel does not throw");
const pm = buildPdfModel(base);
const pmIds = pm.sections.map((x) => x.id);
ok(!["B.1", "C.9", "C.10", "C.11", "C.12", "C.12a", "C.12b"].some((id) => pmIds.includes(id)), "base: PDF has NO earnings/keywords/catalysts/qa/call-over-call sections (no phantoms)");
ok(["A", "B", "D", "E", "F", "G", "H"].every((id) => pmIds.includes(id)), "base: PDF still carries the core sections A/B/D/E/F/G/H");
const wm = buildWorkbookModel(base);
const hasSection = (name, title) => wm.sheets.find((sh) => sh.name === name).blocks.some((b) => b.type === "section" && b.title === title);
ok(!hasSection("Summary", "Latest Result"), "base: Excel Summary has no Latest Result (no earnings)");
ok(!["Keywords", "Catalysts", "Q&A", "Call vs Last Call"].some((t) => hasSection("Concall", t)), "base: Excel Concall has none of the new sections (no phantoms)");

// ── 3 · summary projection: the new fields degrade to null / 0 / [] ──
const card = buildConcallSummary(base);
ok(card.reported.revenue === null && card.yoy.revenue_pct === null && card.surprise.pat_pct === null && card.post_result_return_pct === null, "base summary: earnings-derived fields null");
ok(card.keywords_present === 0 && card.qa_count === 0, "base summary: keywords_present + qa_count 0");
ok(card.verdict_change === null && card.guidance_raised === 0 && card.guidance_cut === 0 && card.guidance_delivered === 0 && card.guidance_missed === 0, "base summary: call-over-call signals null / 0");
ok(card.upcoming_result === null, "base summary: upcoming_result null (no result / concall date)");

// ── 4 · a truly-bare {} report survives every builder + salvage too ──
noThrow(() => { buildPdfModel({}); buildWorkbookModel({}); buildConcallSummary({}); salvageReport({}, schema); }, "bare {}: every export builder + summary + salvage no-throw");

console.log(fails === 0 ? "\nLEGACY DEFENSIVENESS (base report) OFFLINE TESTS OK" : `\n${fails} FAILURE(S)`);
process.exit(fails ? 1 : 0);
