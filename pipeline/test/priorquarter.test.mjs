// priorquarter.test.mjs — offline unit tests for the AUTO previous-quarter baseline helpers.
// Run: node pipeline/test/priorquarter.test.mjs  (pure, no network, no LLM)

import { entryQuarter, pickPriorEntry, buildPriorReport, choosePrior } from "../lib/priorquarter.mjs";
import { compareReports } from "../lib/callovercall.mjs";

let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS" : "FAIL") + " — " + m); if (!c) fails++; };
const noThrow = (fn, m) => { try { fn(); ok(true, m); } catch (e) { ok(false, `${m} (threw: ${e.message})`); } };

// ── entryQuarter: title first, then date ──
ok(entryQuarter({ title: "Q4FY26 Concall Transcript" }) === "Q4FY26", "entryQuarter: from an explicit title");
ok(entryQuarter({ title: "Earnings call", y: 2026, m: 5 }) === "Q4FY26", "entryQuarter: falls back to the date (May 2026 → Q4FY26)");
ok(entryQuarter({ title: "no quarter here" }) === null, "entryQuarter: unparseable → null");
ok(entryQuarter(null) === null, "entryQuarter: null → null");

// ── pickPriorEntry: newest strictly-older concall with a document ──
{
  const entries = [
    { title: "Q1FY27 Concall Transcript", date: "2026-07-25", y: 2026, m: 7, transcript: "u1", ppt: "p1" },
    { title: "Q4FY26 Concall Transcript", date: "2026-05-05", y: 2026, m: 5, transcript: "u2", ppt: "p2" },
    { title: "Q3FY26 Concall Transcript", date: "2026-02-05", y: 2026, m: 2, transcript: "u3", ppt: "p3" },
  ];
  const pick = pickPriorEntry(entries, "Q1FY27");
  ok(pick && pick.quarter === "Q4FY26" && pick.entry.transcript === "u2", "pickPriorEntry: picks the newest strictly-older quarter (Q4FY26, not Q3FY26)");
}
// duplicate same-quarter listings (transcript + PPT rows for the current quarter) are skipped
{
  const dup = [
    { title: "Q1FY27 Earnings Call", date: "2026-07-25", y: 2026, m: 7, transcript: "a" },
    { title: "Q1 FY27 Investor PPT", date: "2026-07-24", y: 2026, m: 7, ppt: "b" },
    { title: "Q4FY26 Concall", date: "2026-05-05", y: 2026, m: 5, transcript: "c" },
  ];
  const pick = pickPriorEntry(dup, "Q1FY27");
  ok(pick && pick.quarter === "Q4FY26" && pick.entry.transcript === "c", "pickPriorEntry: skips duplicate same-quarter rows → Q4FY26");
}
// an entry with NO document (neither transcript nor ppt) is skipped
{
  const noDocs = [
    { title: "Q1FY27 Call", y: 2026, m: 7, transcript: "cur" },
    { title: "Q4FY26 Results PDF", y: 2026, m: 5 },            // no transcript/ppt → skip
    { title: "Q3FY26 Call", y: 2026, m: 2, ppt: "p3" },
  ];
  const pick = pickPriorEntry(noDocs, "Q1FY27");
  ok(pick && pick.quarter === "Q3FY26" && pick.entry.ppt === "p3", "pickPriorEntry: skips a doc-less entry → next older with a doc");
}
// only the current quarter present → null (nothing older to baseline against)
ok(pickPriorEntry([{ title: "Q1FY27 Call", y: 2026, m: 7, transcript: "x" }], "Q1FY27") === null, "pickPriorEntry: no older concall → null");
// a date-only prior (no quarter in the title) is still usable
{
  const pick = pickPriorEntry([{ title: "Quarterly earnings call", date: "2026-05-05", y: 2026, m: 5, transcript: "x" }], "Q1FY27");
  ok(pick && pick.quarter === "Q4FY26", "pickPriorEntry: derives the prior quarter from a date-only entry");
}
// malformed input never throws
noThrow(() => pickPriorEntry(null, "Q1FY27"), "pickPriorEntry: null entries → no throw");
noThrow(() => pickPriorEntry([null, {}, { title: 5 }], "Q1FY27"), "pickPriorEntry: junk entries → no throw");
ok(pickPriorEntry([null, {}], "Q1FY27") === null, "pickPriorEntry: junk entries → null");

// ── buildPriorReport: lean prior shaped for compareReports ──
{
  const pr = buildPriorReport({
    meta: { slug: "co", company: "Co Ltd", ticker: "CO" },
    quarter: "Q4FY26",
    sources: { transcript_url: "u", ppt_url: "p", concall_date: "2026-05-05" },
    transcript_available: true,
    concall: {
      guidance: [{ metric: "Revenue growth", horizon: "FY27", value: "15%", statement: "guiding 15%", type: "hard" }, { value: "orphan" /* no metric → dropped */ }],
      themes: [{ theme: "CDMO ramp", stance: "Positive", evidence: "ramping" }, { stance: "Neutral" /* no theme → dropped */ }],
    },
    generated_at: "2026-08-07T00:00:00Z",
  });
  ok(pr.meta.quarter === "Q4FY26" && pr.meta.slug === "co", "buildPriorReport: carries quarter + slug");
  ok(pr._prior_auto === true, "buildPriorReport: marks itself the auto baseline (_prior_auto)");
  ok(JSON.stringify(pr.next_steps) === "{}", "buildPriorReport: no conviction (verdict-change will be null)");
  ok(pr.concall.guidance.length === 1 && pr.concall.guidance[0].metric === "Revenue growth" && pr.concall.guidance[0].source === "Transcript", "buildPriorReport: keeps only well-formed guidance, tags source=Transcript");
  ok(pr.concall.themes.length === 1 && pr.concall.themes[0].theme === "CDMO ramp", "buildPriorReport: keeps only well-formed themes");
  ok(pr.meta.sources.concall_date === "2026-05-05", "buildPriorReport: carries the prior concall date");
}
ok(buildPriorReport({ quarter: "Q4FY26", transcript_available: false, concall: { guidance: [{ metric: "X" }] } }).concall.guidance[0].source === "PPT", "buildPriorReport: PPT-only baseline tags source=PPT");
noThrow(() => buildPriorReport(), "buildPriorReport: no args → no throw");
ok(buildPriorReport({ quarter: "Q4FY26" }).concall.guidance.length === 0, "buildPriorReport: missing concall → empty guidance");

// ── choosePrior: a real KV prior of a different quarter beats the local auto baseline ──
{
  const R = (q) => ({ meta: { quarter: q } });
  const kvCurrent = R("Q4FY26"), kvPrev = R("Q3FY26"), local = R("Q4FY26");
  ok(choosePrior({ kvCurrent, kvPrev, local, curQ: "Q1FY27" }) === kvCurrent, "choosePrior: a different-quarter report:<slug> wins (richest)");
  const kvSame = R("Q1FY27");
  ok(choosePrior({ kvCurrent: kvSame, kvPrev, local, curQ: "Q1FY27" }) === kvPrev, "choosePrior: same-quarter current → falls to the retained report-prev");
  ok(choosePrior({ kvCurrent: null, kvPrev: null, local, curQ: "Q1FY27" }) === local, "choosePrior: no KV prior → the local auto baseline is used (FIRST-run comparison)");
  ok(choosePrior({ local: R("Q1FY27"), curQ: "Q1FY27" }) === null, "choosePrior: a same-quarter local baseline is not a prior → null");
  ok(choosePrior({ curQ: "Q1FY27" }) === null, "choosePrior: nothing on record → null");
  noThrow(() => choosePrior({ kvCurrent: "x", local: {}, curQ: "Q1FY27" }), "choosePrior: malformed candidates → no throw");
  ok(choosePrior({ kvCurrent: "x", local: {}, curQ: "Q1FY27" }) === null, "choosePrior: malformed candidates → null");
}

// ── integration: an auto baseline built from an extraction result yields a working call-over-call diff ──
{
  const prior = buildPriorReport({
    meta: { slug: "co" }, quarter: "Q4FY26", transcript_available: true,
    concall: { guidance: [{ metric: "Revenue growth", horizon: "FY27", value: "15%" }], themes: [{ theme: "CDMO ramp", stance: "Positive" }] },
  });
  const current = {
    meta: { slug: "co", quarter: "Q1FY27" }, next_steps: { conviction: "Buy-watch" },
    concall: { guidance: [{ metric: "Revenue growth", horizon: "FY27", value: "18%" }], themes: [{ theme: "CDMO ramp", stance: "Positive" }] },
    earnings: { yoy: { revenue_pct: 20 } },
  };
  const c = compareReports(prior, current);
  ok(c.has_prior === true && c.prior_quarter === "Q4FY26", "integration: auto baseline → has_prior:true vs Q4FY26 (comparison shows on the FIRST analysis)");
  ok(c.prior_auto === true, "integration: compareReports surfaces prior_auto:true for an auto baseline (UI explains the missing prior verdict)");
  ok(c.verdict_change && c.verdict_change.from === null && c.verdict_change.to === "Buy-watch", "integration: auto baseline has no prior conviction → verdict_change reads from '—' (from:null → current)");
  const row = (c.guidance_tracker || []).find((t) => t.metric === "Revenue growth" && t.period === "FY27");
  ok(row && row.revision === "raised", "integration: guidance tracker sees 15% → 18% as raised, straight off the auto baseline");
}

console.log(fails === 0 ? "\nPRIOR-QUARTER (auto baseline) OFFLINE TESTS OK" : `\n${fails} FAILURE(S)`);
process.exit(fails ? 1 : 0);
