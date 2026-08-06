// summary.test.mjs — offline unit tests for buildConcallSummary (the /api/summary read-model).
// Pure, no network, no deps. Run: node pipeline/test/summary.test.mjs
//
// Covers: (1) the full, correctly-shaped summary from the real sample report; (2) a PPT-only-ish
// report exercising every fallback (guidance value ?? statement, catalyst → expansion flag) and
// null-fill (no sector / headline / conviction_note / risks); (3) a bare {} (and null/undefined)
// never throws and null-fills every field. The projection MUST NOT be part of the report contract —
// public/data/report.schema.json is untouched.

import { readFile } from "node:fs/promises";
import { buildConcallSummary } from "../lib/summary.mjs";

let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS" : "FAIL") + " — " + m); if (!c) fails++; };
const noThrow = (fn, m) => { try { fn(); ok(true, m); } catch (e) { ok(false, `${m} (threw: ${e.message})`); } };

const sample = JSON.parse(await readFile(new URL("../../public/data/sample-report.json", import.meta.url), "utf8"));

// ══ 1 · the real sample report ══
const s = buildConcallSummary(sample);
ok(s.slug === "navin-fluorine-international", "sample: slug from meta.slug");
ok(s.company === "Navin Fluorine International Ltd" && s.ticker === "NAVINFLUOR", "sample: company + ticker");
ok(s.sector === "Chemicals", "sample: sector from about.sector");
ok(s.quarter === "Q4FY26" && s.quarter_confirmed === true, "sample: quarter + quarter_confirmed");
ok(s.generated_at === "2026-07-09T06:30:00Z" && s.transcript_available === true, "sample: generated_at + transcript_available");
ok(s.verdict === "Hold-watch", "sample: verdict from next_steps.conviction");
ok(s.verdict_note === sample.next_steps.conviction_note.slice(0, 280) && s.verdict_note.length <= 280, "sample: verdict_note capped to <= 280 chars");
ok(sample.next_steps.conviction_note.length > 280 && s.verdict_note.length === 280, "sample: the long note was actually truncated");
ok(s.headline === sample.key_takeaways[0], "sample: headline is key_takeaways[0]");
ok(Array.isArray(s.tags) && s.tags.length === 3 && s.tags[0] === "In-line quarter", "sample: tags from classification[].tag");
ok(s.result === "In-line", "sample: result normalised from the 'In-line quarter' tag");
ok(s.guidance_headline && s.guidance_headline.metric === "EBITDA margin" && s.guidance_headline.value === "~25%" && s.guidance_headline.type === "hard" && s.guidance_headline.horizon === "FY27", "sample: guidance_headline prefers the first HARD item with a value");
ok(s.top_catalyst && s.top_catalyst.catalyst === "Dahej cGMP-4 block commissioned; commercial supply from H2FY27" && s.top_catalyst.stage === "Commissioned" && s.top_catalyst.confidence === "High" && s.top_catalyst.timing === "H2FY27", "sample: top_catalyst prefers concall.catalysts (best confidence, earliest timing)");
ok(s.keywords_present === 3, "sample: keywords_present counts the present keyword_hits (3)");
ok(s.qa_count === 3, "sample: qa_count counts the analyst Q&A exchanges (3)");
ok(s.top_risk === "cGMP-4 ramp slips or runs below target utilisation", "sample: top_risk is risks[0].risk");
ok(s.partial === false, "sample: partial defaults false when opts omitted");
ok(s.report_path === "#/report/navin-fluorine-international", "sample: report_path = #/report/<slug>");
ok(s.reported.revenue === 700 && s.reported.pat === 95, "sample: reported {revenue,pat} from earnings.reported");
ok(s.yoy.revenue_pct === 22 && s.yoy.pat_pct === 21.8, "sample: yoy {revenue_pct,pat_pct} from earnings.yoy");
ok(s.surprise.pat_pct === 1.1, "sample: surprise.pat_pct from earnings.consensus.pat_surprise_pct");
ok(s.post_result_return_pct === 3.4, "sample: post_result_return_pct from earnings.post_result_return_pct");
ok(s.upcoming_result === "2026-08-05", "sample: upcoming_result = result_date (2026-05-06) + ~91 days (estimate)");
ok(s.verdict_change === null && s.guidance_raised === 0 && s.guidance_cut === 0 && s.guidance_delivered === 0 && s.guidance_missed === 0, "sample: no call_over_call → verdict_change null + guidance counts 0");
ok(Object.prototype.hasOwnProperty.call(s, "upcoming_result") && Object.keys(s).length === 30, "sample: v1 shape has exactly the 30 fields (upcoming_result additive)");

// call-over-call signals populate from the call_over_call block
{
  const withCoc = { concall: {}, call_over_call: { has_prior: true, verdict_change: { from: "Buy-watch", to: "Hold-watch", direction: "downgrade" },
    guidance_changes: [{ change: "raised" }, { change: "cut" }, { change: "cut" }, { change: "maintained" }],
    guidance_delivery: [{ status: "delivered" }, { status: "missed" }, { status: "pending" }, { status: "unclear" }] } };
  const sc = buildConcallSummary(withCoc);
  ok(sc.verdict_change.direction === "downgrade", "call-over-call: verdict_change carried through");
  ok(sc.guidance_raised === 1 && sc.guidance_cut === 2, "call-over-call: guidance_raised/cut counts");
  ok(sc.guidance_delivered === 1 && sc.guidance_missed === 1, "call-over-call: guidance_delivered/missed counts");
}

// top_catalyst precedence: catalysts win over the trigger/flag heuristic; fall back when there are none
ok(buildConcallSummary({ concall: { catalysts: [{ catalyst: "New line", stage: "Ramping", confidence: "High", timing: "FY27" }], thesis_triggers: [{ trigger: "T", flag: "Yes" }] } }).top_catalyst.catalyst === "New line", "top_catalyst: a catalyst wins over a fired thesis trigger");
ok(buildConcallSummary({ concall: { thesis_triggers: [{ trigger: "Fired", flag: "Yes" }] } }).top_catalyst.trigger === "Fired", "top_catalyst: no catalysts → falls back to a fired thesis trigger");
ok(buildConcallSummary({ concall: { expansion_flags: [{ metric: "Capacity", yoy_delta: "+9%" }] } }).top_catalyst.metric === "Capacity", "top_catalyst: no catalysts/triggers → first expansion flag");
{
  // confidence dominates, then earliest timing
  const t = buildConcallSummary({ concall: { catalysts: [
    { catalyst: "late-high", stage: "Announced", confidence: "High", timing: "FY29" },
    { catalyst: "early-high", stage: "Announced", confidence: "High", timing: "H1FY27" },
    { catalyst: "early-low", stage: "Announced", confidence: "Low", timing: "Q1FY26" },
  ] } });
  ok(t.top_catalyst.catalyst === "early-high", "top_catalyst: highest confidence first, then earliest timing");
}

// partial threads through
ok(buildConcallSummary(sample, { partial: true }).partial === true, "partial:true is carried onto the card");

// result precedence: the earnings beat/miss read WINS over the classification-tag heuristic…
ok(buildConcallSummary({ earnings: { beat_miss: { overall: "Beat" } }, concall: { classification: [{ tag: "In-line quarter" }] } }).result === "Beat", "result: earnings.beat_miss.overall wins over the classification tag");
// …and falls back to the classification tag when there's no earnings block (older reports keep working)
ok(buildConcallSummary({ concall: { classification: [{ tag: "In-line quarter" }] } }).result === "In-line", "result: falls back to the classification heuristic when earnings is absent");
ok(buildConcallSummary({ earnings: { beat_miss: { overall: null } }, concall: { classification: [{ tag: "Beat on margins" }] } }).result === "Beat", "result: a null earnings overall → classification fallback");

// ══ 2 · a PPT-only-ish report — fallbacks + null-fills ══
const pptOnly = {
  meta: { slug: "acme-ltd", company: "Acme Ltd", ticker: "ACME", quarter: "Q1FY27", quarter_confirmed: false, generated_at: "2026-05-01T00:00:00Z", transcript_available: false },
  about: {}, // no sector
  key_takeaways: [], // no headline
  concall: {
    guidance: [{ metric: "Revenue", horizon: "FY27", statement: "Grow double digits", type: "directional", value: null }], // no hard-with-value → first item, value ?? statement
    classification: [{ tag: "Guidance raised" }], // no beat/miss/in-line tag
    thesis_triggers: [{ trigger: "New plant", flag: "No" }], // no "Yes" → fall through to expansion flags
    expansion_flags: [{ metric: "Capacity", yoy_delta: "+10%" }],
    risks: [], // no risk
  },
  next_steps: { conviction: "Buy-watch" }, // no conviction_note
};
const p = buildConcallSummary(pptOnly, { partial: true });
ok(p.sector === null, "ppt: missing about.sector → null");
ok(p.transcript_available === false, "ppt: transcript_available false preserved (not coerced to null)");
ok(p.verdict === "Buy-watch" && p.verdict_note === null, "ppt: verdict present, missing conviction_note → null");
ok(p.headline === null, "ppt: empty key_takeaways → headline null");
ok(p.tags.length === 1 && p.result === null, "ppt: tags present but no beat/miss/in-line → result null");
ok(p.guidance_headline.value === "Grow double digits" && p.guidance_headline.type === "directional", "ppt: no hard guidance → first item, value falls back to statement");
ok(p.top_catalyst && p.top_catalyst.metric === "Capacity" && p.top_catalyst.yoy_delta === "+10%", "ppt: no fired trigger → first expansion flag");
ok(p.top_risk === null, "ppt: empty risks → top_risk null");
ok(p.reported.revenue === null && p.reported.pat === null && p.yoy.revenue_pct === null && p.yoy.pat_pct === null, "ppt: no earnings block → reported/yoy null-filled");
ok(p.surprise.pat_pct === null && p.post_result_return_pct === null, "ppt: no earnings → surprise.pat_pct + post_result_return_pct null");
ok(p.upcoming_result === null, "ppt: no result_date / concall_date → upcoming_result null");
ok(p.keywords_present === 0, "ppt: no keyword_hits → keywords_present 0");
ok(p.qa_count === 0, "ppt: no qa block → qa_count 0");
ok(p.partial === true && p.report_path === "#/report/acme-ltd", "ppt: partial threaded, report_path built");

// short conviction_note passes through unchanged (only long ones are capped)
ok(buildConcallSummary({ next_steps: { conviction_note: "short note" } }).verdict_note === "short note", "short verdict_note is not altered");

// ══ 3 · empty / malformed — never throws, null-fills ══
noThrow(() => buildConcallSummary({}), "empty {}: does not throw");
noThrow(() => buildConcallSummary(), "no args: does not throw");
noThrow(() => buildConcallSummary(null), "null report: does not throw");
noThrow(() => buildConcallSummary({ concall: { classification: "oops", guidance: 5, risks: null } }), "malformed non-array concall fields: does not throw");
const e = buildConcallSummary({});
ok(e.slug === null && e.company === null && e.sector === null && e.verdict === null && e.verdict_note === null && e.headline === null, "empty {}: identity/verdict/headline all null");
ok(Array.isArray(e.tags) && e.tags.length === 0, "empty {}: tags degrades to [] (not null)");
ok(e.result === null && e.guidance_headline === null && e.top_catalyst === null && e.top_risk === null, "empty {}: derived fields all null");
ok(e.keywords_present === 0, "empty {}: keywords_present 0");
ok(e.qa_count === 0, "empty {}: qa_count 0");
ok(e.verdict_change === null && e.guidance_raised === 0 && e.guidance_cut === 0 && e.guidance_delivered === 0 && e.guidance_missed === 0, "empty {}: call-over-call signals null/0");
ok(e.reported.revenue === null && e.reported.pat === null && e.yoy.revenue_pct === null && e.yoy.pat_pct === null, "empty {}: reported/yoy objects present with null leaves");
ok(e.surprise.pat_pct === null && e.post_result_return_pct === null, "empty {}: surprise.pat_pct + post_result_return_pct null");
ok(e.upcoming_result === null, "empty {}: upcoming_result null (no base date)");
ok(e.partial === false && e.report_path === null, "empty {}: partial false, report_path null when slug is absent");

console.log(fails === 0 ? "\nSUMMARY (buildConcallSummary) OFFLINE TESTS OK" : `\n${fails} FAILURE(S)`);
process.exit(fails ? 1 : 0);
