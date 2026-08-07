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
ok(!("prior_auto" in compareReports(R("Q3FY26"), R("Q4FY26"))), "real prior (no _prior_auto) → prior_auto absent");
{ const p = R("Q3FY26"); p._prior_auto = true; ok(compareReports(p, R("Q4FY26")).prior_auto === true, "auto-baseline prior (_prior_auto) → prior_auto:true surfaced"); }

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

// ── UNIFIED GUIDANCE TRACKER — track by (metric, period): revision + delivery in one row ──
{
  const c = compareReports(
    R("Q3FY26", { guidance: [
      { metric: "Revenue growth", horizon: "FY27", value: "15%" },
      { metric: "Revenue growth", horizon: "FY28", value: "18%" },
      { metric: "EBITDA margin", horizon: "FY26", value: "25%" },
    ] }),
    R("Q4FY26", { guidance: [
      { metric: "Revenue growth", horizon: "FY27", value: "18%" }, // raised
      { metric: "Revenue growth", horizon: "FY28", value: "18%" }, // maintained
      { metric: "Capex", horizon: "FY27", value: "Rs 500 cr" },    // new
    ], earnings: { yoy: { revenue_pct: 22 }, reported: { ebitda_margin_pct: 20 } } }),
  );
  const gt = c.guidance_tracker;
  const row = (metric, period) => gt.find((t) => t.metric === metric && t.period === period);
  ok(Array.isArray(gt) && gt.length === 4, "tracker: one row per (metric, period) across both calls");
  // a metric guided for TWO periods stays TWO rows (NOT collapsed to one) — the core requirement
  ok(!!row("Revenue growth", "FY27") && !!row("Revenue growth", "FY28"), "tracker: a metric with two periods → two rows (by metric + period)");
  ok(row("Revenue growth", "FY27").revision === "raised" && row("Revenue growth", "FY28").revision === "maintained", "tracker: independent revision per period (FY27 raised, FY28 maintained)");
  // a dropped metric is still delivery-checked against its last-call promise
  const em = row("EBITDA margin", "FY26");
  ok(em.revision === "dropped" && em.delivery === "missed" && em.guided_value === 25 && em.actual_value === 20, "tracker: dropped metric still delivery-checked (FY26 due, 20 < 25×0.97 → missed)");
  // a brand-new guidance this call → new + pending (nothing was promised last call to have delivered)
  const cap = row("Capex", "FY27");
  ok(cap.revision === "new" && cap.delivery === "pending" && cap.prior_value === null, "tracker: a new-this-call metric → new + pending");
  ok(gt.every((t) => t.metric && "period" in t && t.revision && t.delivery && "prior_value" in t && "current_value" in t), "tracker: every row carries metric, period, prior/current, revision, delivery");
  // the two derived views stay consistent with the tracker
  ok(c.guidance_changes.length === gt.length && c.guidance_changes.every((g) => "period" in g), "tracker: guidance_changes derived per (metric, period), carrying the period");
  ok(c.guidance_delivery.length === gt.filter((t) => t.prior_value != null).length, "tracker: guidance_delivery derived from the prior-promised rows");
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
