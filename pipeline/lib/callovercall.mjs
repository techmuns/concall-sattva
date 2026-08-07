// callovercall.mjs — DETERMINISTIC call-over-call intelligence (no LLM). Pure; never throws.
//
// compareReports(prior, current) diffs the current report against the previous quarter's report for
// the SAME company to produce: a verdict change, guidance revisions, guidance delivered-vs-promised,
// and theme/stance shifts. It populates only from the SECOND analysis onward — for no/invalid prior
// or a same-quarter regenerate it returns { has_prior: false }. The delivered-vs-promised check is
// deliberately CONSERVATIVE: it asserts delivered/missed ONLY when the metric maps cleanly to a
// reported actual and both numbers parse in the same unit; everything else is "unclear".

const arr = (v) => (Array.isArray(v) ? v : []);

/** Conviction order for ranking a verdict change (higher = more bullish). */
const CONVICTION_ORDER = { "Buy-watch": 2, "Hold-watch": 1, "Avoid-watch": 0 };

/** Normalise a metric / theme string for matching across quarters. */
function normMetric(s) {
  return String(s || "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
}

/** Pull the leading number from a value/guidance string ("15%"→15, "18-20%"→18, "Rs 500 cr"→500,
 *  "~25%"→25, "20%+ CAGR"→20, "-5%"→-5). Returns a number or null. Pure. */
export function parseLeadingNumber(s) {
  if (typeof s === "number") return isFinite(s) ? s : null;
  const m = /-?\d+(?:\.\d+)?/.exec(String(s ?? ""));
  return m ? Number(m[0]) : null;
}

/** The two-digit fiscal year in a quarter/horizon string ("Q4FY26"→26, "H2FY27"→27, "FY26-28"→26). */
function fyOf(s) {
  const m = /FY\s?(\d{2})/i.exec(String(s || ""));
  return m ? Number(m[1]) : null;
}

/** conviction change: from/to + direction (upgrade|downgrade|unchanged), or null when neither exists. */
function verdictChange(prior, cur) {
  const from = prior.next_steps?.conviction ?? null;
  const to = cur.next_steps?.conviction ?? null;
  if (from == null && to == null) return null;
  let direction = "unchanged";
  const pf = CONVICTION_ORDER[from], pt = CONVICTION_ORDER[to];
  if (from !== to && typeof pf === "number" && typeof pt === "number") direction = pt > pf ? "upgrade" : "downgrade";
  return { from, to, direction };
}

/** Map guidance metric → the reported CURRENT actual, keyed off the normalised metric. Returns
 *  { actual, unit } — unit is null when there is no confident mapping (→ "unclear"). */
function mapGuidanceActual(metricNorm, cur) {
  const yoy = cur.earnings?.yoy || {};
  const rep = cur.earnings?.reported || {};
  const num = (v) => (typeof v === "number" && isFinite(v) ? v : null);
  const m = metricNorm;
  const isMargin = /\bmargin\b|\bopm\b|\bnpm\b/.test(m);
  const isGrowth = /\bgrowth\b|\bgrew\b|\bcagr\b|\bgrow\b/.test(m);
  const revenue = /\brevenue\b|\bsales\b|\btop\s?line\b|\bturnover\b/.test(m);
  const pat = /\bpat\b|\bnet\s?profit\b|\bprofit\b|\bearnings\b|\bnet\s?income\b/.test(m);
  const ebitda = /\bebitda\b|\boperating\b|\bopm\b/.test(m);

  if (isMargin) {
    if (ebitda) return { actual: num(rep.ebitda_margin_pct), unit: "pct" };
    if (pat) return { actual: num(rep.net_margin_pct), unit: "pct" };
    return { actual: null, unit: null }; // ambiguous margin → no confident mapping
  }
  if (isGrowth) {
    if (revenue) return { actual: num(yoy.revenue_pct), unit: "pct" };
    if (pat) return { actual: num(yoy.pat_pct), unit: "pct" };
    return { actual: null, unit: null };
  }
  if (revenue) return { actual: num(rep.revenue), unit: "cr" }; // absolute revenue
  return { actual: null, unit: null };
}

/** Is a guidance horizon due against the current reported FY? "due" | "future" | "unknown". */
function dueness(horizon, currentFY) {
  const hfy = fyOf(horizon);
  if (hfy == null) return /year|term|medium|long|ahead|next/i.test(String(horizon || "")) ? "future" : "unknown";
  if (currentFY == null) return "unknown";
  return hfy <= currentFY ? "due" : "future";
}

/** Normalise a guidance PERIOD / horizon for matching across calls ("FY27" / "fy 27" → "fy27"). */
function normPeriod(s) {
  return String(s ?? "").toLowerCase().replace(/\s+/g, "").trim();
}

/** guidance matched by (normalised metric + period) → { metric, period, value } (first occurrence wins).
 *  Keying on BOTH metric AND period keeps a metric guided for two horizons (FY27 vs FY28) as two rows. */
function guidanceByMetricPeriod(report) {
  const map = new Map();
  for (const g of arr(report.concall?.guidance)) {
    if (!g || typeof g.metric !== "string") continue;
    const mk = normMetric(g.metric);
    if (!mk) continue;
    const period = g.horizon != null ? String(g.horizon) : null;
    const key = `${mk}::${normPeriod(period)}`;
    if (!map.has(key)) map.set(key, { metric: g.metric, period, value: g.value ?? null });
  }
  return map;
}

/** Conservative delivered-vs-promised for ONE prior guidance value + period vs the current actuals.
 *  Returns { guided_value, actual_value, status } (status = delivered|missed|pending|unclear). */
function deliveryStatus(priorValue, period, metricNorm, cur, currentFY) {
  const { actual, unit } = mapGuidanceActual(metricNorm, cur);
  const actual_value = actual;
  if (priorValue == null) return { guided_value: null, actual_value, status: "pending" }; // new this call — nothing was promised last call
  const guided_value = parseLeadingNumber(priorValue);
  if (unit == null) return { guided_value, actual_value, status: "unclear" };             // metric doesn't map to a reported actual
  const due = dueness(period, currentFY);
  if (due === "future") return { guided_value, actual_value, status: "pending" };
  if (due !== "due" || guided_value == null || actual_value == null) return { guided_value, actual_value, status: "unclear" };
  return { guided_value, actual_value, status: actual_value >= guided_value * 0.97 ? "delivered" : "missed" };
}

/**
 * The unified GUIDANCE TRACKER — one row per (metric, period) across the prior ∪ current call:
 *   { metric, period, prior_value, current_value, revision, guided_value, actual_value, delivery }
 * `revision` is raised|cut|maintained|restated|new|dropped; `delivery` is the conservative
 * delivered|missed|pending|unclear read of LAST call's promise vs THIS call's reported actuals. This
 * is the single "track guidance by metric, period, revision and delivery" view the client asked for.
 */
function guidanceTracker(prior, cur) {
  const p = guidanceByMetricPeriod(prior), c = guidanceByMetricPeriod(cur);
  const currentFY = fyOf(cur.meta?.quarter);
  const rows = [];
  for (const key of new Set([...p.keys(), ...c.keys()])) {
    const pi = p.get(key), ci = c.get(key);
    const item = ci || pi;
    const prior_value = pi ? pi.value : null;
    const current_value = ci ? ci.value : null;
    const period = (ci && ci.period != null ? ci.period : (pi && pi.period != null ? pi.period : null));
    let revision;
    if (pi && ci) {
      const pn = parseLeadingNumber(prior_value), cn = parseLeadingNumber(current_value);
      revision = pn != null && cn != null ? (cn > pn ? "raised" : cn < pn ? "cut" : "maintained") : "restated";
    } else revision = ci ? "new" : "dropped";
    const { guided_value, actual_value, status } = deliveryStatus(prior_value, period, normMetric(item.metric), cur, currentFY);
    rows.push({ metric: item.metric, period, prior_value, current_value, revision, guided_value, actual_value, delivery: status });
  }
  return rows;
}

/** themes present in current-not-prior (added) and prior-not-current (dropped), matched by name. */
function themesDiff(prior, cur) {
  const pk = new Map(arr(prior.concall?.themes).filter((t) => t && typeof t.theme === "string").map((t) => [normMetric(t.theme), t.theme]));
  const ck = new Map(arr(cur.concall?.themes).filter((t) => t && typeof t.theme === "string").map((t) => [normMetric(t.theme), t.theme]));
  return {
    added: [...ck].filter(([k]) => !pk.has(k)).map(([, v]) => v),
    dropped: [...pk].filter(([k]) => !ck.has(k)).map(([, v]) => v),
  };
}

/** themes present in both whose stance flipped → { theme, from, to }. */
function stanceFlips(prior, cur) {
  const pk = new Map(arr(prior.concall?.themes).filter((t) => t && typeof t.theme === "string").map((t) => [normMetric(t.theme), t]));
  const flips = [];
  for (const t of arr(cur.concall?.themes)) {
    if (!t || typeof t.theme !== "string") continue;
    const p = pk.get(normMetric(t.theme));
    if (p && p.stance && t.stance && p.stance !== t.stance) flips.push({ theme: t.theme, from: p.stance, to: t.stance });
  }
  return flips;
}

/** A deterministic one-line summary of the material changes, from the unified guidance tracker. */
function buildNote({ verdict_change, tracker }) {
  const parts = [];
  if (verdict_change?.direction === "upgrade") parts.push(`Upgraded to ${verdict_change.to}`);
  else if (verdict_change?.direction === "downgrade") parts.push(`Downgraded to ${verdict_change.to}`);
  else if (verdict_change) parts.push(`Verdict unchanged (${verdict_change.to ?? "—"})`);
  const g = [];
  const cnt = (val, prop) => tracker.filter((t) => t[prop] === val).length;
  if (cnt("raised", "revision")) g.push(`${cnt("raised", "revision")} guidance raised`);
  if (cnt("cut", "revision")) g.push(`${cnt("cut", "revision")} guidance cut`);
  if (cnt("delivered", "delivery")) g.push(`${cnt("delivered", "delivery")} delivered`);
  if (cnt("missed", "delivery")) g.push(`${cnt("missed", "delivery")} missed`);
  if (g.length) parts.push(g.join(", "));
  return parts.join("; ") || "No material call-over-call changes.";
}

/**
 * Diff `current` against the previous quarter's `prior` report. Pure; never throws. Returns
 * { has_prior:false } for no/invalid prior or a same-quarter regenerate; otherwise the full diff.
 */
export function compareReports(prior, current) {
  const cur = current && typeof current === "object" ? current : {};
  const pri = prior && typeof prior === "object" ? prior : null;
  const curQ = cur.meta?.quarter ?? null;
  const priorQ = pri?.meta?.quarter ?? null;
  if (!pri || !priorQ || !curQ || priorQ === curQ) return { has_prior: false };

  const verdict_change = verdictChange(pri, cur);
  // The unified per-(metric, period) tracker is the source of truth; the two legacy arrays below are
  // derived from it so the /api/summary feed and older consumers keep working unchanged.
  const guidance_tracker = guidanceTracker(pri, cur);
  const guidance_changes = guidance_tracker.map((t) => ({ metric: t.metric, period: t.period, prior_value: t.prior_value, current_value: t.current_value, change: t.revision }));
  const guidance_delivery = guidance_tracker.filter((t) => t.prior_value != null).map((t) => ({ metric: t.metric, horizon: t.period, guided_value: t.guided_value, actual_value: t.actual_value, status: t.delivery }));
  const { added: themes_added, dropped: themes_dropped } = themesDiff(pri, cur);
  const stance_flips = stanceFlips(pri, cur);
  return {
    has_prior: true,
    // The prior side is the AUTO baseline (previous quarter analysed in the same run) rather than a
    // genuine earlier full report → surfaced so the UI can explain the absent verdict change. Omitted
    // (falsy) for a real prior. `_prior_auto` is set by priorquarter.buildPriorReport.
    ...(pri._prior_auto ? { prior_auto: true } : {}),
    prior_quarter: priorQ,
    current_quarter: curQ,
    verdict_change,
    guidance_tracker,
    guidance_changes,
    guidance_delivery,
    themes_added,
    themes_dropped,
    stance_flips,
    note: buildNote({ verdict_change, tracker: guidance_tracker }),
  };
}
