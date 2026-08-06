// earnings.mjs — assemble the report's `earnings` block (the Earnings Hub read-model).
//
// assembleEarnings(bundle, report) is a PURE function (no I/O) that projects the fetch step's
// bundle.quarterly (reported quarter + year-ago quarter, from Screener's #quarters table) and the
// call's classification tags into report.earnings. It NEVER throws: a bundle with no quarterly data
// yields an all-null block (the report still validates; the renderer shows "—"). Consensus surprise
// and post-result return are intentionally out of scope here (a later step adds them).

/** YoY % change to 1dp: (now − prior) / |prior| × 100. null if either side is missing/non-finite or
 *  prior is 0 (division would be undefined/±Infinity). */
function pctChange(now, prior) {
  if (typeof now !== "number" || !isFinite(now)) return null;
  if (typeof prior !== "number" || !isFinite(prior) || prior === 0) return null;
  return Math.round(((now - prior) / Math.abs(prior)) * 1000) / 10;
}

/** The same fiscal quarter one year earlier: "Q4FY26" → "Q4FY25". null if unparseable. */
function priorYearQuarter(quarter) {
  const m = /^Q([1-4])FY(\d{2})$/i.exec(String(quarter || "").trim());
  if (!m) return null;
  const yy = Number(m[2]) - 1;
  if (yy < 0) return null;
  return `Q${m[1]}FY${String(yy).padStart(2, "0")}`;
}

/** Qualitative beat/miss from the concall classification tags. First tag naming a result wins;
 *  normalised to Beat / Miss / In-line. null when no tag carries a beat/miss/in-line signal. */
function beatMissFromClassification(classification) {
  const tags = Array.isArray(classification) ? classification : [];
  for (const c of tags) {
    const t = c && typeof c.tag === "string" ? c.tag : "";
    if (!/beat|miss|in[- ]?line/i.test(t)) continue;
    if (/beat/i.test(t)) return "Beat";
    if (/miss/i.test(t)) return "Miss";
    return "In-line";
  }
  return null;
}

// The shared `source` vocabulary (mirrors report.schema.json #/definitions/source) — a consensus
// source outside this set is treated as unsourced (null) so the block always stays schema-valid.
const SOURCE_ENUM = ["Transcript", "PPT", "Web", "Est."];

/** Surprise % vs an estimate to 1dp: (actual − est)/|est|×100. null if actual/est is
 *  missing/non-finite or the estimate is ≤ 0 (a non-positive estimate can't anchor a surprise). */
function surprisePct(actual, est) {
  if (typeof actual !== "number" || !isFinite(actual)) return null;
  if (typeof est !== "number" || !isFinite(est) || est <= 0) return null;
  return Math.round(((actual - est) / Math.abs(est)) * 1000) / 10;
}

/**
 * Build the `earnings` object from the fetch bundle + the (in-progress) report. Pure; never throws.
 * reported passes bundle.quarterly.reported through (null-filled); yoy is computed vs the year-ago
 * column; consensus surprise reads report._consensus (best-effort web estimates, staged upstream);
 * beat_miss prefers the consensus PAT surprise, else the call classification; post_result_return_pct
 * passes through from the fetch step. Any missing input degrades to null — never a throw.
 */
export function assembleEarnings(bundle, report) {
  const b = bundle || {};
  const r = report || {};
  const q = b.quarterly || {};
  const rep = q.reported || {};
  const ya = q.year_ago || {};
  const quarter = r.meta?.quarter ?? b.meta?.quarter ?? null;

  // Consensus surprise (best-effort): report._consensus is staged by research-concall.mjs and
  // stripped at finalize. Surprise = reported vs estimate; null when the estimate is missing or ≤ 0.
  const cons = r._consensus || {};
  const revenue_est = cons.revenue_est ?? null;
  const pat_est = cons.pat_est ?? null;
  const pat_surprise_pct = surprisePct(rep.pat ?? null, pat_est);
  const consensus = {
    revenue_est,
    pat_est,
    revenue_surprise_pct: surprisePct(rep.revenue ?? null, revenue_est),
    pat_surprise_pct,
    source: SOURCE_ENUM.includes(cons.source) ? cons.source : null,
  };

  // beat/miss: the consensus PAT surprise wins when computable (>2 Beat, <−2 Miss, else In-line);
  // otherwise fall back to the concall classification tags.
  const beat_miss = pat_surprise_pct != null
    ? { overall: pat_surprise_pct > 2 ? "Beat" : pat_surprise_pct < -2 ? "Miss" : "In-line", basis: "consensus" }
    : { overall: beatMissFromClassification(r.concall?.classification), basis: "call classification" };

  return {
    result_date: b.sources?.concall_date ?? null,
    quarter,
    reported: {
      revenue: rep.revenue ?? null,
      ebitda: rep.ebitda ?? null,
      ebitda_margin_pct: rep.ebitda_margin_pct ?? null,
      pat: rep.pat ?? null,
      net_margin_pct: rep.net_margin_pct ?? null,
    },
    yoy: {
      revenue_pct: pctChange(rep.revenue, ya.revenue),
      ebitda_pct: pctChange(rep.ebitda, ya.ebitda),
      pat_pct: pctChange(rep.pat, ya.pat),
      prior_quarter: priorYearQuarter(quarter),
    },
    beat_miss,
    consensus,
    post_result_return_pct: b.post_result_return_pct ?? null,
  };
}
