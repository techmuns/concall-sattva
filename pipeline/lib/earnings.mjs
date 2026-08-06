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

/**
 * Build the `earnings` object from the fetch bundle + the (in-progress) report. Pure; never throws.
 * reported passes bundle.quarterly.reported through (null-filled); yoy is computed vs the year-ago
 * column; beat_miss reads the call's classification.
 */
export function assembleEarnings(bundle, report) {
  const b = bundle || {};
  const r = report || {};
  const q = b.quarterly || {};
  const rep = q.reported || {};
  const ya = q.year_ago || {};
  const quarter = r.meta?.quarter ?? b.meta?.quarter ?? null;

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
    beat_miss: {
      overall: beatMissFromClassification(r.concall?.classification),
      basis: "call classification",
    },
  };
}
