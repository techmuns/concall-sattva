// salvage.test.mjs — best-effort partial reports. Confirms salvageReport() publishes a valid report
// by degrading ONLY best-effort fields, and hard-fails only when something load-bearing is broken.
// Run: node pipeline/test/salvage.test.mjs

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { salvageReport } from "../lib/salvage.mjs";
import { validate } from "../lib/validate.mjs";

const F = (p) => fileURLToPath(new URL(p, import.meta.url));
const schema = JSON.parse(await readFile(F("../../public/data/report.schema.json"), "utf8"));
const base = JSON.parse(await readFile(F("../../public/data/sample-report.json"), "utf8"));
const clone = () => JSON.parse(JSON.stringify(base));

let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS" : "FAIL") + " — " + m); if (!c) fails++; };
const valid = (r) => validate(schema, r, schema).length === 0;

// sanity: the sample report is already valid; salvage leaves it clean & un-degraded
{
  const s = salvageReport(clone(), schema);
  ok(s.ok && s.degraded.length === 0 && valid(s.report), "valid report → ok, no degradation, still valid");
}

// a malformed best-effort ITEM (theme with an out-of-enum stance) → dropped, report published valid
{
  const r = clone();
  r.concall.themes.push({ theme: "Bad", stance: "Bullish", evidence: "x", source: "Transcript" }); // stance not in enum
  const before = r.concall.themes.length;
  const s = salvageReport(r, schema);
  ok(s.ok && valid(s.report), "bad theme item → still ok + valid");
  ok(s.report.concall.themes.length === before - 1, "bad theme item dropped (kept the good ones)");
  ok(s.degraded.some((d) => d.startsWith("concall.themes")), "degradation recorded for concall.themes");
}

// the OLD Vedanta bug shape (string segment margin) → dropped as best-effort, report still valid
{
  const r = clone();
  r.about.margin_by_segment.push({ segment: "Mystery Div", ebitda_margin: "not disclosed" });
  const s = salvageReport(r, schema);
  ok(s.ok && valid(s.report), "string segment margin → salvaged (item dropped), report valid");
  ok(!s.report.about.margin_by_segment.some((m) => typeof m.ebitda_margin === "string"), "no string margins survive salvage");
}

// a malformed valuation multiple → becomes n.m. (null), not a hard fail
{
  const r = clone();
  r.valuation.pe = { fy27e: "n.m.", fy28e: "n.m." }; // strings, invalid
  const s = salvageReport(r, schema);
  ok(s.ok && valid(s.report) && s.report.valuation.pe.fy27e === null, "bad multiple → null (n.m.), report valid");
}

// a totally broken best-effort SECTION → coarse skeleton, still valid
{
  const r = clone();
  r.about = "totally broken";
  const s = salvageReport(r, schema);
  ok(s.ok && valid(s.report) && Array.isArray(s.report.about.revenue_mix), "broken about section → empty skeleton, valid");
  ok(s.degraded.some((d) => d.startsWith("about")), "about replacement recorded");
}

// LOAD-BEARING break — out-of-enum conviction (the verdict) → HARD FAIL (never faked)
{
  const r = clone();
  r.next_steps.conviction = "Strong Buy";
  const s = salvageReport(r, schema);
  ok(!s.ok && s.fatal.some((e) => e.includes("next_steps")), "broken verdict → not ok (fatal), never salvaged");
}

// LOAD-BEARING break — a broken financial model → HARD FAIL
{
  const r = clone();
  r.financials.rows = [{ key: "revenue" }]; // missing required fields + < 6 rows
  const s = salvageReport(r, schema);
  ok(!s.ok && s.fatal.some((e) => e.includes("financials")), "broken financial model → not ok (fatal)");
}

// LOAD-BEARING break — missing price input → HARD FAIL (can't value a company with no price)
{
  const r = clone();
  r.meta.inputs.cmp = null;
  const s = salvageReport(r, schema);
  ok(!s.ok && s.fatal.some((e) => e.includes("meta.inputs.cmp")), "missing CMP → not ok (fatal)");
}

// best-effort next_steps array (monitorables) with a bad item → dropped, verdict preserved, ok
{
  const r = clone();
  r.next_steps.monitorables.push(42); // not a string
  const s = salvageReport(r, schema);
  ok(s.ok && valid(s.report) && !s.report.next_steps.monitorables.includes(42), "bad monitorable dropped, verdict intact, ok");
}

// (Codex P2) a MISSING best-effort array in the load-bearing verdict object → materialized to [],
// recorded as degraded (so the report reads as partial), and NOT a hard fail
{
  const r = clone();
  delete r.next_steps.monitorables;
  const s = salvageReport(r, schema);
  ok(s.ok && valid(s.report) && Array.isArray(s.report.next_steps.monitorables), "missing next_steps.monitorables → [] (not a hard fail)");
  ok(s.degraded.some((d) => d.startsWith("next_steps.monitorables")), "a missing best-effort array is recorded as degraded (report reads partial)");
}

// (Codex P2) a stray non-load-bearing violation (unexpected top-level key) must NOT report ok while invalid
{
  const r = clone();
  r.junk_field = { anything: 1 }; // root is additionalProperties:false → a schema violation, not load-bearing
  const s = salvageReport(r, schema);
  ok(s.ok === valid(s.report), "ok reflects genuine validity, never true-while-invalid");
  ok(s.ok && valid(s.report) && !("junk_field" in s.report), "stray top-level key stripped → valid + ok");
}

// earnings is BEST-EFFORT (added later than the core sections): a malformed block → all-null skeleton,
// recorded as degraded (partial), never a hard fail
{
  const r = clone();
  r.earnings = "totally broken";
  const s = salvageReport(r, schema);
  ok(s.ok && valid(s.report), "broken earnings → salvaged to skeleton, report valid + ok (not fatal)");
  ok(s.report.earnings && s.report.earnings.reported.revenue === null && s.report.earnings.beat_miss.overall === null, "earnings replaced with the all-null skeleton (correct shape)");
  ok(s.report.earnings.consensus.pat_est === null && s.report.earnings.consensus.source === null && s.report.earnings.post_result_return_pct === null, "skeleton includes null consensus + post_result_return_pct");
  ok(s.degraded.some((d) => d.startsWith("earnings")), "earnings degradation recorded → report reads partial");
}

// a MISSING earnings block (a report generated before the Earnings Hub) → skeleton, valid, and NOT
// marked partial: earnings is an absent-OK post-template section, so a complete-for-its-era legacy
// report must not show a false "some data was unavailable" note. (A PRESENT-but-malformed block above
// DOES still degrade — that is a real problem this quarter.)
{
  const r = clone();
  delete r.earnings;
  const s = salvageReport(r, schema);
  ok(s.ok && valid(s.report) && s.report.earnings, "missing earnings → skeleton, valid + ok (not a hard fail)");
  ok(s.report.earnings.yoy.prior_quarter === null, "skeleton earnings.yoy.prior_quarter is null");
  ok(!s.degraded.some((d) => d.startsWith("earnings")), "absent earnings backfilled SILENTLY (legacy report is not falsely partial)");
}

// keyword_hits / catalysts are BEST-EFFORT arrays: malformed items dropped (partial), never fatal
{
  const r = clone();
  r.concall.keyword_hits.push({ keyword: "bad", present: "yes", count: "lots", sample: 3 }); // wrong types
  r.concall.catalysts.push({ catalyst: "bad", stage: "Nope" }); // bad enum + missing required fields
  const s = salvageReport(r, schema);
  ok(s.ok && valid(s.report), "malformed keyword_hit + catalyst → dropped, report still valid + ok");
  ok(s.report.concall.keyword_hits.length === 9 && s.report.concall.catalysts.length === 3, "the malformed items were dropped, the good ones kept");
  ok(s.degraded.some((d) => d.startsWith("concall.keyword_hits")) && s.degraded.some((d) => d.startsWith("concall.catalysts")), "keyword_hits + catalysts degradation recorded");
}

// concall.qa is a BEST-EFFORT array: malformed exchanges dropped (partial), never fatal
{
  const r = clone();
  r.concall.qa.push({ analyst: "X", firm: null, question: "Q?", topic: null, responder: null, response: "A.", tone: "Furious", quote: null }); // bad tone enum
  r.concall.qa.push({ question: "half" }); // missing required fields
  const s = salvageReport(r, schema);
  ok(s.ok && valid(s.report), "malformed qa exchanges → dropped, report still valid + ok");
  ok(s.report.concall.qa.length === 3, "the malformed qa items were dropped, the 3 good ones kept");
  ok(s.degraded.some((d) => d.startsWith("concall.qa")), "concall.qa degradation recorded");
}

// a broken concall section → coarse skeleton that INCLUDES keyword_hits + catalysts + qa (all [])
{
  const r = clone();
  r.concall = "totally broken";
  const s = salvageReport(r, schema);
  ok(s.ok && valid(s.report), "broken concall → skeleton, valid + ok");
  ok(Array.isArray(s.report.concall.keyword_hits) && Array.isArray(s.report.concall.catalysts) && Array.isArray(s.report.concall.qa), "concall skeleton includes keyword_hits + catalysts + qa as []");
}

// call_over_call is OPTIONAL + BEST-EFFORT: a malformed block → { has_prior:false } skeleton, partial, never fatal
{
  const r = clone();
  r.call_over_call = "totally broken";
  const s = salvageReport(r, schema);
  ok(s.ok && valid(s.report), "broken call_over_call → salvaged to skeleton, valid + ok (not fatal)");
  ok(s.report.call_over_call && s.report.call_over_call.has_prior === false, "call_over_call replaced with the has_prior:false skeleton");
  ok(s.degraded.some((d) => d.startsWith("call_over_call")), "call_over_call degradation recorded → report reads partial");
}

// an ABSENT call_over_call (legacy / first-run report) is VALID as-is — not materialized, not marked partial
{
  const r = clone();
  delete r.call_over_call; // the sample has none anyway; assert the optional section stays absent
  const s = salvageReport(r, schema);
  ok(s.ok && valid(s.report), "absent call_over_call → valid + ok");
  ok(!("call_over_call" in s.report), "absent optional call_over_call is left out (no spurious skeleton)");
  ok(!s.degraded.some((d) => d.startsWith("call_over_call")), "absent call_over_call is NOT recorded as degraded (report stays complete)");
}

// a VALID call_over_call block passes through untouched (has_prior:true diff survives salvage)
{
  const r = clone();
  r.call_over_call = { has_prior: true, prior_quarter: "Q3FY26", current_quarter: "Q4FY26",
    verdict_change: { from: "Buy-watch", to: "Hold-watch", direction: "downgrade" },
    guidance_changes: [{ metric: "Revenue growth", prior_value: "15%", current_value: "18%", change: "raised" }],
    guidance_delivery: [{ metric: "EBITDA margin", horizon: "FY26", guided_value: 25, actual_value: 20, status: "missed" }],
    themes_added: ["Agrochem"], themes_dropped: [], stance_flips: [], note: "Downgraded to Hold-watch." };
  const s = salvageReport(r, schema);
  ok(s.ok && valid(s.report), "valid call_over_call diff → valid + ok");
  ok(s.report.call_over_call.has_prior === true && s.report.call_over_call.verdict_change.direction === "downgrade", "valid call_over_call preserved (not degraded to skeleton)");
  ok(!s.degraded.some((d) => d.startsWith("call_over_call")), "a valid call_over_call is not recorded as degraded");
}

// ══ PARTIAL-FLAG HARDENING — a complete report is never falsely partial ══
// (a) a FULLY-populated valid report (earnings + call_over_call{has_prior:true} + keyword_hits +
// catalysts + qa ALL present) salvages with degraded == [] — it is NOT marked partial.
{
  const r = clone(); // the sample already carries earnings + keyword_hits + catalysts + qa
  r.call_over_call = { has_prior: true, prior_quarter: "Q3FY26", current_quarter: "Q4FY26",
    verdict_change: { from: "Buy-watch", to: "Hold-watch", direction: "downgrade" },
    guidance_changes: [{ metric: "EBITDA margin", prior_value: "25%", current_value: "23%", change: "cut" }],
    guidance_delivery: [{ metric: "Revenue growth", horizon: "FY26", guided_value: 20, actual_value: 22, status: "delivered" }],
    themes_added: ["Agrochem"], themes_dropped: [], stance_flips: [], note: "Downgraded." };
  const s = salvageReport(r, schema);
  ok(valid(s.report) && s.ok && s.degraded.length === 0, "HARDEN: a fully-populated valid report → degraded == [] (NEVER marked partial)");
}

// (b) a report that simply OMITS the optional post-template sections (earnings, keyword_hits, catalysts,
// qa, call_over_call) is NOT marked partial for their absence — while a genuinely-malformed best-effort
// field in the SAME report still degrades (so partial still means something).
{
  const r = clone();
  delete r.earnings; delete r.concall.keyword_hits; delete r.concall.catalysts; delete r.concall.qa; // (sample has no call_over_call)
  const s = salvageReport(r, schema);
  ok(valid(s.report) && s.ok, "HARDEN: base report omitting the optional sections → valid + ok");
  ok(s.degraded.length === 0, "HARDEN: absent optional sections are NOT flagged partial (no false 'data unavailable')");
  ok(!("call_over_call" in s.report) && s.report.earnings && Array.isArray(s.report.concall.qa), "HARDEN: absent call_over_call left out; earnings + qa backfilled to a valid empty");

  const r2 = clone();
  delete r2.earnings; delete r2.concall.keyword_hits; delete r2.concall.catalysts; delete r2.concall.qa;
  r2.concall.themes.push({ theme: "Bad", stance: "Bullish", evidence: "x", source: "Transcript" }); // a REAL malformed field
  const s2 = salvageReport(r2, schema);
  ok(s2.degraded.length === 1 && s2.degraded[0].startsWith("concall.themes"), "HARDEN: a genuinely-malformed field still degrades (partial keeps its meaning)");
}

console.log(fails === 0 ? "\nSALVAGE (best-effort partial) OFFLINE TESTS OK" : `\n${fails} FAILURE(S)`);
process.exit(fails ? 1 : 0);
