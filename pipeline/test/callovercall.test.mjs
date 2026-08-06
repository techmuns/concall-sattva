// callovercall.test.mjs — offline unit tests for the deterministic call-over-call comparator.
// Run: node pipeline/test/callovercall.test.mjs  (pure, no network, no LLM)

import { compareReports, parseLeadingNumber } from "../lib/callovercall.mjs";

let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS" : "FAIL") + " — " + m); if (!c) fails++; };
const noThrow = (fn, m) => { try { fn(); ok(true, m); } catch (e) { ok(false, `${m} (threw: ${e.message})`); } };
const gc = (c, metric) => c.guidance_changes.find((g) => g.metric === metric);
const gd = (c, metric) => c.guidance_delivery.find((g) => g.metric === metric);

/** Build a minimal report. */
const R = (quarter, { conviction, guidance = [], themes = [], earnings } = {}) => ({
  meta: { slug: "co", quarter },
  next_steps: conviction ? { conviction } : {},
  earnings,
  concall: { guidance, themes },
});

// ── no prior / same quarter → has_prior:false ──
ok(compareReports(null, R("Q4FY26")).has_prior === false, "no prior → has_prior:false");
ok(compareReports(R("Q4FY26"), R("Q4FY26")).has_prior === false, "same quarter → has_prior:false");
ok(compareReports({ meta: {} }, R("Q4FY26")).has_prior === false, "prior with no quarter → has_prior:false");
ok(compareReports(R("Q3FY26"), R("Q4FY26")).has_prior === true, "different quarter → has_prior:true (prior_quarter carried)");
ok(compareReports(R("Q3FY26"), R("Q4FY26")).prior_quarter === "Q3FY26", "prior_quarter reported");

// ── verdict change (order Buy-watch > Hold-watch > Avoid-watch) ──
ok(compareReports(R("Q3FY26", { conviction: "Hold-watch" }), R("Q4FY26", { conviction: "Buy-watch" })).verdict_change.direction === "upgrade", "verdict: Hold→Buy = upgrade");
ok(compareReports(R("Q3FY26", { conviction: "Buy-watch" }), R("Q4FY26", { conviction: "Avoid-watch" })).verdict_change.direction === "downgrade", "verdict: Buy→Avoid = downgrade");
ok(compareReports(R("Q3FY26", { conviction: "Hold-watch" }), R("Q4FY26", { conviction: "Hold-watch" })).verdict_change.direction === "unchanged", "verdict: same = unchanged");
ok(compareReports(R("Q3FY26"), R("Q4FY26")).verdict_change === null, "verdict: neither has a conviction → null");

// ── guidance changes: raised / cut / maintained / restated / new / dropped ──
{
  const c = compareReports(
    R("Q3FY26", { guidance: [
      { metric: "Revenue growth", horizon: "FY27", value: "15%" },
      { metric: "EBITDA margin", horizon: "FY27", value: "25%" },
      { metric: "Capex", horizon: "FY27", value: "Rs 500 cr" },
      { metric: "Dividend", horizon: "FY27", value: "steady" },
      { metric: "Old metric", horizon: "FY27", value: "1" },
    ] }),
    R("Q4FY26", { guidance: [
      { metric: "Revenue growth", horizon: "FY27", value: "18%" },
      { metric: "EBITDA margin", horizon: "FY27", value: "22%" },
      { metric: "Capex", horizon: "FY27", value: "Rs 500 cr" },
      { metric: "Dividend", horizon: "FY27", value: "steady" },
      { metric: "New metric", horizon: "FY27", value: "9%" },
    ] }),
  );
  ok(gc(c, "Revenue growth").change === "raised", "guidance: 15→18 = raised");
  ok(gc(c, "EBITDA margin").change === "cut", "guidance: 25→22 = cut");
  ok(gc(c, "Capex").change === "maintained", "guidance: 500=500 = maintained");
  ok(gc(c, "Dividend").change === "restated", "guidance: unparseable both = restated");
  ok(gc(c, "New metric").change === "new", "guidance: only current = new");
  ok(gc(c, "Old metric").change === "dropped", "guidance: only prior = dropped");
  ok(gc(c, "Revenue growth").prior_value === "15%" && gc(c, "Revenue growth").current_value === "18%", "guidance: prior/current values carried");
}

// ── guidance delivery: delivered / missed / pending / unclear ──
{
  const cur = R("Q4FY26", { earnings: { yoy: { revenue_pct: 22, pat_pct: 5 }, reported: { ebitda_margin_pct: 20, net_margin_pct: 12, revenue: 700 } } });
  const prior = R("Q3FY26", { guidance: [
    { metric: "Revenue growth", horizon: "FY26", value: "20%" },
    { metric: "EBITDA margin", horizon: "FY26", value: "25%" },
    { metric: "PAT growth", horizon: "FY27", value: "15%" },
    { metric: "Some vague metric", horizon: "FY26", value: "10%" },
  ] });
  const c = compareReports(prior, cur);
  ok(gd(c, "Revenue growth").status === "delivered" && gd(c, "Revenue growth").guided_value === 20 && gd(c, "Revenue growth").actual_value === 22, "delivery: revenue growth delivered (guided 20, actual 22 ≥ 20×0.97)");
  ok(gd(c, "EBITDA margin").status === "missed", "delivery: EBITDA margin missed (20 < 25×0.97)");
  ok(gd(c, "PAT growth").status === "pending", "delivery: a FUTURE FY horizon → pending");
  ok(gd(c, "Some vague metric").status === "unclear", "delivery: unmappable metric → unclear");
}
// a report with NO earnings → all unclear, never throws
{
  const c = compareReports(R("Q3FY26", { guidance: [{ metric: "Revenue growth", horizon: "FY26", value: "20%" }] }), R("Q4FY26"));
  ok(c.guidance_delivery.every((g) => g.status === "unclear"), "delivery: no earnings block → all unclear");
}
// conservative near-miss: A just below G*0.97 is missed, at/above is delivered
{
  const near = (rev) => gd(compareReports(R("Q3FY26", { guidance: [{ metric: "Revenue growth", horizon: "FY26", value: "20%" }] }), R("Q4FY26", { earnings: { yoy: { revenue_pct: rev } } })), "Revenue growth").status;
  ok(near(19.4) === "delivered" && near(19.3) === "missed", "delivery: 3% tolerance boundary (20×0.97 = 19.4)");
}

// ── themes added / dropped + stance flip ──
{
  const c = compareReports(
    R("Q3FY26", { themes: [{ theme: "CDMO ramp", stance: "Positive" }, { theme: "R32 pricing", stance: "Neutral" }] }),
    R("Q4FY26", { themes: [{ theme: "CDMO ramp", stance: "Positive" }, { theme: "R32 pricing", stance: "Negative" }, { theme: "Agrochem", stance: "Negative" }] }),
  );
  ok(c.themes_added.length === 1 && c.themes_added[0] === "Agrochem", "themes: Agrochem added");
  ok(c.themes_dropped.length === 0, "themes: none dropped");
  ok(c.stance_flips.length === 1 && c.stance_flips[0].theme === "R32 pricing" && c.stance_flips[0].from === "Neutral" && c.stance_flips[0].to === "Negative", "themes: R32 stance flip Neutral→Negative");
}

// ── note ──
ok(/Downgraded to Hold-watch/.test(compareReports(R("Q3FY26", { conviction: "Buy-watch" }), R("Q4FY26", { conviction: "Hold-watch" })).note), "note: mentions the downgrade");

// ── parseLeadingNumber ──
ok(parseLeadingNumber("18-20%") === 18 && parseLeadingNumber("Rs 500 cr") === 500 && parseLeadingNumber("~25%") === 25 && parseLeadingNumber("-5%") === -5, "parseLeadingNumber: pulls the leading number");
ok(parseLeadingNumber(null) === null && parseLeadingNumber("no digits") === null && parseLeadingNumber(42) === 42, "parseLeadingNumber: null / non-numeric / bare number");

// ── malformed inputs never throw ──
noThrow(() => compareReports({}, {}), "malformed: {} vs {} → no throw");
noThrow(() => compareReports("x", "y"), "malformed: strings → no throw");
noThrow(() => compareReports({ meta: { quarter: "Q3FY26" }, concall: "nope", next_steps: 5 }, { meta: { quarter: "Q4FY26" }, concall: { guidance: "x", themes: 7 } }), "malformed: bad concall/next_steps → no throw");
noThrow(() => compareReports(null, null), "malformed: null/null → no throw");

console.log(fails === 0 ? "\nCALL-OVER-CALL (compareReports) OFFLINE TESTS OK" : `\n${fails} FAILURE(S)`);
process.exit(fails ? 1 : 0);
