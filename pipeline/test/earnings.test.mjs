// earnings.test.mjs — offline unit tests for assembleEarnings (the report.earnings read-model).
// Pure, no network, no deps. Run: node pipeline/test/earnings.test.mjs
//
// Covers: (1) a full bundle (reported + year-ago quarter) with a "Beat" classification — reported
// passthrough, YoY math, prior_quarter label, beat_miss; (2) YoY guards (year_ago 0 / missing side /
// a decline); (3) beat/miss variants; (4) no quarterly data → all-null block, never throws.

import { assembleEarnings } from "../lib/earnings.mjs";

let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS" : "FAIL") + " — " + m); if (!c) fails++; };
const noThrow = (fn, m) => { try { fn(); ok(true, m); } catch (e) { ok(false, `${m} (threw: ${e.message})`); } };

// ══ 1 · a full bundle: reported + year-ago quarter, "Beat" classification ══
const bundle = {
  sources: { concall_date: "2026-05-06" },
  meta: { quarter: "Q4FY26" },
  quarterly: {
    reported: { revenue: 700, ebitda: 161, ebitda_margin_pct: 23.0, pat: 95, net_margin_pct: 13.6, column_label: "Mar 2026" },
    year_ago: { revenue: 574, ebitda: 128, ebitda_margin_pct: 22.3, pat: 78, net_margin_pct: 13.6, column_label: "Mar 2025" },
  },
};
const report = { meta: { quarter: "Q4FY26" }, concall: { classification: [{ tag: "Guidance reiterated" }, { tag: "Beat on revenue and margin" }] } };
const e = assembleEarnings(bundle, report);

ok(e.result_date === "2026-05-06", "result_date from bundle.sources.concall_date");
ok(e.quarter === "Q4FY26", "quarter from report.meta.quarter");
ok(e.reported.revenue === 700 && e.reported.ebitda === 161 && e.reported.ebitda_margin_pct === 23.0 && e.reported.pat === 95 && e.reported.net_margin_pct === 13.6, "reported passthrough from bundle.quarterly.reported");
ok(e.yoy.revenue_pct === 22.0, "YoY revenue: (700−574)/574×100 = 22.0");
ok(e.yoy.ebitda_pct === 25.8, "YoY ebitda: (161−128)/128×100 = 25.8");
ok(e.yoy.pat_pct === 21.8, "YoY pat: (95−78)/78×100 = 21.8");
ok(e.yoy.prior_quarter === "Q4FY25", "prior_quarter = same Qn, FY−1");
ok(e.beat_miss.overall === "Beat" && e.beat_miss.basis === "call classification", "beat_miss: /beat/i tag → Beat + basis 'call classification'");

// quarter falls back to bundle.meta.quarter when the report carries none
ok(assembleEarnings(bundle, {}).quarter === "Q4FY26", "quarter falls back to bundle.meta.quarter");

// ══ 2 · YoY guards ══
ok(assembleEarnings({ quarterly: { reported: { revenue: 100 }, year_ago: { revenue: 0 } } }, {}).yoy.revenue_pct === null, "YoY null when year_ago is 0 (no divide-by-zero)");
ok(assembleEarnings({ quarterly: { reported: { revenue: 100 }, year_ago: {} } }, {}).yoy.revenue_pct === null, "YoY null when the year_ago side is missing");
ok(assembleEarnings({ quarterly: { reported: {}, year_ago: { revenue: 100 } } }, {}).yoy.revenue_pct === null, "YoY null when the reported side is missing");
ok(assembleEarnings({ quarterly: { reported: { pat: 80 }, year_ago: { pat: 100 } } }, {}).yoy.pat_pct === -20.0, "YoY negative (a decline): (80−100)/100×100 = -20.0");

// ══ 3 · beat/miss variants ══
ok(assembleEarnings({}, { concall: { classification: [{ tag: "Miss on PAT" }] } }).beat_miss.overall === "Miss", "classification /miss/i → Miss");
ok(assembleEarnings({}, { concall: { classification: [{ tag: "An in-line print" }] } }).beat_miss.overall === "In-line", "classification /in[- ]?line/i → In-line");
ok(assembleEarnings({}, { concall: { classification: [{ tag: "Guidance raised" }] } }).beat_miss.overall === null, "no beat/miss/in-line tag → overall null");

// ══ 4 · no quarterly data → all-null block, never throws ══
noThrow(() => assembleEarnings({}, {}), "empty bundle + report: no throw");
noThrow(() => assembleEarnings(), "no args: no throw");
noThrow(() => assembleEarnings(null, null), "null args: no throw");
noThrow(() => assembleEarnings({ quarterly: "oops" }, { concall: { classification: "nope" } }), "malformed quarterly/classification: no throw");
const z = assembleEarnings({ sources: {}, meta: {} }, { meta: {} });
ok(z.result_date === null && z.quarter === null, "no data → result_date + quarter null");
ok(z.reported.revenue === null && z.reported.ebitda === null && z.reported.ebitda_margin_pct === null && z.reported.pat === null && z.reported.net_margin_pct === null, "no quarterly → reported all null");
ok(z.yoy.revenue_pct === null && z.yoy.ebitda_pct === null && z.yoy.pat_pct === null && z.yoy.prior_quarter === null, "no quarterly → yoy all null");
ok(z.beat_miss.overall === null && z.beat_miss.basis === "call classification", "no classification → overall null, basis constant");
ok(z.consensus.revenue_est === null && z.consensus.pat_est === null && z.consensus.revenue_surprise_pct === null && z.consensus.pat_surprise_pct === null && z.consensus.source === null, "no _consensus → consensus block all null");
ok(z.post_result_return_pct === null, "no return in bundle → post_result_return_pct null");

// ══ 5 · consensus surprise + beat/miss precedence + post-result passthrough ══
const cb = { quarterly: { reported: { revenue: 700, pat: 95 }, year_ago: { revenue: 574, pat: 78 } }, post_result_return_pct: 3.4 };
const cr = { meta: { quarter: "Q4FY26" }, _consensus: { revenue_est: 680, pat_est: 88, source: "Web", source_url: "https://x" }, concall: { classification: [{ tag: "In-line quarter" }] } };
const ce = assembleEarnings(cb, cr);
ok(ce.consensus.revenue_est === 680 && ce.consensus.pat_est === 88 && ce.consensus.source === "Web", "consensus: est + source passthrough from report._consensus");
ok(ce.consensus.revenue_surprise_pct === 2.9, "consensus: revenue surprise (700−680)/680×100 = 2.9");
ok(ce.consensus.pat_surprise_pct === 8.0, "consensus: PAT surprise (95−88)/88×100 = 8.0");
ok(ce.beat_miss.overall === "Beat" && ce.beat_miss.basis === "consensus", "beat_miss: PAT surprise >2 → Beat, basis 'consensus' (wins over the 'In-line' tag)");
ok(ce.post_result_return_pct === 3.4, "post_result_return_pct passes through from the bundle");

// surprise thresholds: <−2 → Miss; |x|<=2 → In-line (consensus still wins the basis)
ok(assembleEarnings({ quarterly: { reported: { pat: 80 } } }, { _consensus: { pat_est: 100, source: "Web" } }).beat_miss.overall === "Miss", "beat_miss: PAT surprise <−2 → Miss (basis consensus)");
{
  const inl = assembleEarnings({ quarterly: { reported: { pat: 101 } } }, { _consensus: { pat_est: 100, source: "Web" }, concall: { classification: [{ tag: "Beat quarter" }] } });
  ok(inl.beat_miss.overall === "In-line" && inl.beat_miss.basis === "consensus", "beat_miss: |PAT surprise|<=2 → In-line (consensus overrides the 'Beat' tag)");
}

// estimate missing or ≤ 0 → surprise null, and beat_miss FALLS BACK to the classification
{
  const fb = assembleEarnings({ quarterly: { reported: { revenue: 700, pat: 95 } } }, { _consensus: { revenue_est: 0, pat_est: -5, source: "Web" }, concall: { classification: [{ tag: "Beat quarter" }] } });
  ok(fb.consensus.revenue_surprise_pct === null && fb.consensus.pat_surprise_pct === null, "consensus: estimate ≤ 0 → surprise null");
  ok(fb.beat_miss.overall === "Beat" && fb.beat_miss.basis === "call classification", "beat_miss: no computable PAT surprise → classification fallback");
}
ok(assembleEarnings({ quarterly: { reported: { pat: 95 } } }, { _consensus: { source: "Web" } }).consensus.pat_surprise_pct === null, "consensus: missing estimate → surprise null");

// a non-enum _consensus.source is sanitised to null (keeps the block schema-valid); a valid one is kept
ok(assembleEarnings({}, { _consensus: { revenue_est: 100, source: "moneycontrol.com" } }).consensus.source === null, "consensus: non-enum source → null (schema-safe)");
ok(assembleEarnings({}, { _consensus: { revenue_est: 100, source: "Web" } }).consensus.source === "Web", "consensus: valid enum source preserved");
noThrow(() => assembleEarnings({ post_result_return_pct: "oops" }, { _consensus: "nope" }), "malformed _consensus / return: no throw");

console.log(fails === 0 ? "\nEARNINGS (assembleEarnings) OFFLINE TESTS OK" : `\n${fails} FAILURE(S)`);
process.exit(fails ? 1 : 0);
