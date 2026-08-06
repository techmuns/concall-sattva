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

/** guidance matched by normalised metric → { metric, value, horizon } (first occurrence wins). */
function guidanceByMetric(report) {
  const map = new Map();
  for (const g of arr(report.concall?.guidance)) {
    if (!g || typeof g.metric !== "string") continue;
    const key = normMetric(g.metric);
    if (key && !map.has(key)) map.set(key, { metric: g.metric, value: g.value ?? null, horizon: g.horizon ?? null });
  }
  return map;
}

/** guidance revisions: raised|cut|maintained (both parse) | restated (both present) | new | dropped. */
function guidanceChanges(prior, cur) {
  const p = guidanceByMetric(prior), c = guidanceByMetric(cur);
  const out = [];
  for (const key of new Set([...p.keys(), ...c.keys()])) {
    const pi = p.get(key), ci = c.get(key);
    const prior_value = pi ? pi.value : null;
    const current_value = ci ? ci.value : null;
    let change;
    if (pi && ci) {
      const pn = parseLeadingNumber(prior_value), cn = parseLeadingNumber(current_value);
      change = pn != null && cn != null ? (cn > pn ? "raised" : cn < pn ? "cut" : "maintained") : "restated";
    } else change = ci ? "new" : "dropped";
    out.push({ metric: (ci || pi).metric, prior_value, current_value, change });
  }
  return out;
}

/** delivered-vs-promised for each PRIOR guidance item vs the CURRENT actuals. Conservative. */
function guidanceDelivery(prior, cur) {
  const currentFY = fyOf(cur.meta?.quarter);
  return arr(prior.concall?.guidance).map((g) => {
    const metric = g && typeof g.metric === "string" ? g.metric : "";
    const horizon = g && g.horizon != null ? String(g.horizon) : null;
    const guided_value = parseLeadingNumber(g?.value);
    const { actual, unit } = mapGuidanceActual(normMetric(metric), cur);
    const actual_value = actual;
    if (unit == null) return { metric, horizon, guided_value, actual_value, status: "unclear" }; // no confident mapping
    const due = dueness(horizon, currentFY);
    if (due === "future") return { metric, horizon, guided_value, actual_value, status: "pending" };
    if (due !== "due" || guided_value == null || actual_value == null) return { metric, horizon, guided_value, actual_value, status: "unclear" };
    return { metric, horizon, guided_value, actual_value, status: actual_value >= guided_value * 0.97 ? "delivered" : "missed" };
  });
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

/** A deterministic one-line summary of the material changes. */
function buildNote({ verdict_change, guidance_changes, guidance_delivery }) {
  const parts = [];
  if (verdict_change?.direction === "upgrade") parts.push(`Upgraded to ${verdict_change.to}`);
  else if (verdict_change?.direction === "downgrade") parts.push(`Downgraded to ${verdict_change.to}`);
  else if (verdict_change) parts.push(`Verdict unchanged (${verdict_change.to ?? "—"})`);
  const g = [];
  const n = (list, k) => list.filter((x) => x.change === k || x.status === k).length;
  if (n(guidance_changes, "raised")) g.push(`${n(guidance_changes, "raised")} guidance raised`);
  if (n(guidance_changes, "cut")) g.push(`${n(guidance_changes, "cut")} guidance cut`);
  if (n(guidance_delivery, "delivered")) g.push(`${n(guidance_delivery, "delivered")} delivered`);
  if (n(guidance_delivery, "missed")) g.push(`${n(guidance_delivery, "missed")} missed`);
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
  const guidance_changes = guidanceChanges(pri, cur);
  const guidance_delivery = guidanceDelivery(pri, cur);
  const { added: themes_added, dropped: themes_dropped } = themesDiff(pri, cur);
  const stance_flips = stanceFlips(pri, cur);
  return {
    has_prior: true,
    prior_quarter: priorQ,
    current_quarter: curQ,
    verdict_change,
    guidance_changes,
    guidance_delivery,
    themes_added,
    themes_dropped,
    stance_flips,
    note: buildNote({ verdict_change, guidance_changes, guidance_delivery }),
  };
}
