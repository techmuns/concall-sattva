// salvage.mjs — best-effort partial reports (Step 12 follow-up).
//
// The finalize gate used to DISCARD a whole report if any single field violated report.schema.json —
// so one unavailable/odd field (an undisclosed margin, an n.m. multiple, a dropped section) meant the
// client saw a generic error instead of a 95%-complete analysis. salvageReport() fixes that WITHOUT
// silently shipping wrong data: it blanks/drops ONLY best-effort fields (clearly recorded in
// `degraded`), and still hard-fails when a LOAD-BEARING part (identity, price inputs, the financial
// model, the verdict, the takeaways) is broken — because a confidently-wrong number in an investment
// note is worse than a visible gap.

import { validate } from "./validate.mjs";

// ── dotted-path get/set on the report, and the matching node in the schema ──
const get = (o, path) => path.split(".").reduce((a, k) => (a == null ? undefined : a[k]), o);
function setPath(o, path, val) {
  const ks = path.split("."); const last = ks.pop();
  let cur = o;
  for (const k of ks) { if (cur[k] == null || typeof cur[k] !== "object") cur[k] = {}; cur = cur[k]; }
  cur[last] = val;
}
function schemaAt(root, path) {
  let node = root;
  for (const k of path.split(".")) { node = node && node.properties && node.properties[k]; if (!node) return null; }
  return node;
}

// Best-effort ARRAYS: coerce to [] if not an array; drop items that fail their item schema.
const BEST_EFFORT_ARRAYS = [
  "about.products", "about.segments", "about.revenue_mix", "about.margin_by_segment",
  "concall.guidance", "concall.themes", "concall.expansion_flags", "concall.thesis_triggers",
  "concall.classification", "concall.risks", "concall.management_tone", "concall.analyst_tone.hot_themes",
  "concall.keyword_hits", "concall.catalysts", "concall.qa",
  "thesis", "anti_thesis", "next_steps.monitorables", "next_steps.rerating_triggers",
];
// Best-effort SCALARS/enums: replace with a safe default when invalid.
const BEST_EFFORT_SCALARS = [
  ["about.sector", "Unspecified"], ["about.sub_sector", "Unspecified"], ["about.segment_reported", false],
  ["concall.tone_shift_vs_last_quarter", "unknown"], ["concall.analyst_tone.qa_tenor", "perfunctory"],
  ["valuation.sanity_check", ""],
];
const NM = () => ({ fy27e: null, fy28e: null }); // a multiple that can't be computed → "n.m."
// Coarse fallback: if a best-effort SECTION is still structurally invalid, drop to a schema-valid empty.
const SECTION_SKELETONS = {
  about: () => ({ sector: "Unspecified", sub_sector: "Unspecified", products: [], segments: [], segment_reported: false, revenue_mix: [], margin_by_segment: [] }),
  concall: () => ({ guidance: [], themes: [], tone_shift_vs_last_quarter: "unknown", expansion_flags: [], thesis_triggers: [], classification: [], risks: [], management_tone: [], analyst_tone: { hot_themes: [], qa_tenor: "perfunctory" }, keyword_hits: [], catalysts: [], qa: [] }),
  valuation: () => ({ pe: NM(), ev_ebitda: NM(), price_sales: NM(), sanity_check: "" }),
  thesis: () => [],
  anti_thesis: () => [],
  // earnings is a DERIVED, best-effort projection (added later than the core sections): a company
  // with no quarterly data, or a malformed/absent block, degrades to this all-null skeleton (partial)
  // rather than hard-failing. It is deliberately NOT in LOAD_BEARING below.
  earnings: () => ({
    result_date: null, quarter: null,
    reported: { revenue: null, ebitda: null, ebitda_margin_pct: null, pat: null, net_margin_pct: null },
    yoy: { revenue_pct: null, ebitda_pct: null, pat_pct: null, prior_quarter: null },
    beat_miss: { overall: null, basis: null },
    consensus: { revenue_est: null, pat_est: null, revenue_surprise_pct: null, pat_surprise_pct: null, source: null },
    post_result_return_pct: null,
  }),
  // call_over_call is a DETERMINISTIC diff vs the prior quarter (optional, added late): a malformed or
  // absent block degrades to has_prior:false rather than hard-failing. NOT in LOAD_BEARING below.
  call_over_call: () => ({ has_prior: false }),
};
// LOAD-BEARING: if a violation remains under one of these after salvage, we hard-fail (never fake it).
const LOAD_BEARING = ["$.meta", "$.financials", "$.key_takeaways", "$.next_steps"];

// Post-template OPTIONAL sections/arrays (added after the original schema). Their ABSENCE on a legacy /
// first-run / PPT-only report is EXPECTED, not a data gap — materialize a valid empty to keep the report
// schema-clean but do NOT flag the report `partial`. A PRESENT-but-malformed one still degrades (a
// wrongly-captured value THIS quarter is a real problem). keyword_hits/catalysts/qa are absent-OK arrays
// (step 1); earnings is an absent-OK required section backfilled in step 4; call_over_call's absence is
// already handled by the step-4 "absent optional" skip. Without this, a complete-for-its-era legacy
// report would show a false "some data was unavailable" note.
const ABSENT_OK_OPTIONAL = new Set(["earnings", "concall.keyword_hits", "concall.catalysts", "concall.qa"]);

/**
 * Try to make `report` schema-valid by degrading only best-effort fields. Returns:
 *   { report, ok, degraded, fatal, errors }
 * `ok` is true when nothing load-bearing is broken (publish it, partial if `degraded` is non-empty);
 * `fatal` lists the load-bearing violations that could not be salvaged (hard-fail).
 */
export function salvageReport(report, schema) {
  const r = JSON.parse(JSON.stringify(report));
  const degraded = [];

  // 0 · strip stray top-level keys (root is additionalProperties:false; stripInternal only drops
  // `_`-prefixed ones) so a genuinely-valid salvage is achievable and `ok` can mean "schema-valid".
  for (const k of Object.keys(r)) if (!(schema.properties && schema.properties[k])) { delete r[k]; degraded.push(`${k}: unexpected top-level key removed`); }

  // 1 · best-effort arrays — materialize a MISSING or non-array field to [] (a missing best-effort
  // array must not hard-fail — e.g. next_steps.monitorables lives in the load-bearing verdict object,
  // so it has no section skeleton), then drop items that fail their item schema.
  for (const path of BEST_EFFORT_ARRAYS) {
    const node = schemaAt(schema, path);
    if (!node || !node.items) continue;
    const list = get(r, path);
    // A missing (undefined) or wrong-typed best-effort array is materialized to []. A REQUIRED-era array's
    // absence means data was unavailable, so the report reads as partial; an ABSENT-OK post-template array
    // (keyword_hits/catalysts/qa) is backfilled SILENTLY — its absence on a legacy report is not a gap.
    if (!Array.isArray(list)) { setPath(r, path, []); if (!ABSENT_OK_OPTIONAL.has(path)) degraded.push(`${path}: unavailable`); continue; }
    const kept = list.filter((it) => validate(node.items, it, schema).length === 0);
    if (kept.length !== list.length) { setPath(r, path, kept); degraded.push(`${path}: dropped ${list.length - kept.length} malformed item(s)`); }
  }

  // 2 · best-effort scalars/enums — safe default when invalid
  for (const [path, def] of BEST_EFFORT_SCALARS) {
    const node = schemaAt(schema, path);
    if (node && validate(node, get(r, path), schema).length) { setPath(r, path, def); degraded.push(`${path}: unavailable`); }
  }

  // 3 · valuation multiples — a malformed multiple becomes "n.m." (null)
  for (const m of ["pe", "ev_ebitda", "price_sales"]) {
    const node = schemaAt(schema, `valuation.${m}`);
    if (node && validate(node, get(r, `valuation.${m}`), schema).length) {
      if (!r.valuation || typeof r.valuation !== "object") r.valuation = SECTION_SKELETONS.valuation();
      setPath(r, `valuation.${m}`, NM()); degraded.push(`valuation.${m}: n.m.`);
    }
  }

  // 4 · coarse fallback — any best-effort SECTION still invalid → schema-valid empty skeleton.
  // An OPTIONAL section (not in root `required`, e.g. call_over_call) that is simply absent is valid
  // as-is — don't materialize a skeleton for it, or every legacy/first-run report reads as "partial".
  for (const sec of Object.keys(SECTION_SKELETONS)) {
    const node = schema.properties && schema.properties[sec];
    if (!node) continue;
    const required = Array.isArray(schema.required) && schema.required.includes(sec);
    const absent = !(sec in r);
    if (absent && !required) continue; // absent optional section (e.g. call_over_call) is fine — leave it out
    if (validate(node, r[sec], schema).length) {
      r[sec] = SECTION_SKELETONS[sec]();
      // A PRESENT-but-malformed section degrades (a real problem this quarter); an ABSENT post-template
      // section (legacy report, e.g. earnings) is backfilled SILENTLY — its absence is not a data gap.
      if (!(absent && ABSENT_OK_OPTIONAL.has(sec))) degraded.push(`${sec}: replaced with empty (unavailable)`);
    }
  }

  // 5 · publish ONLY if the salvaged report is genuinely schema-valid (not merely free of load-bearing
  // errors) — otherwise we'd emit invalid JSON as a "partial" report and break the contract. `fatal`
  // is kept for diagnostics: load-bearing violations are the expected reason a report can't be salvaged.
  const errors = validate(schema, r, schema);
  const fatal = errors.filter((e) => LOAD_BEARING.some((p) => e.startsWith(p)));
  return { report: r, ok: errors.length === 0, degraded, fatal, errors };
}
