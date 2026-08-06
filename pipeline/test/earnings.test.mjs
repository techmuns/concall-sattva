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

console.log(fails === 0 ? "\nEARNINGS (assembleEarnings) OFFLINE TESTS OK" : `\n${fails} FAILURE(S)`);
process.exit(fails ? 1 : 0);
