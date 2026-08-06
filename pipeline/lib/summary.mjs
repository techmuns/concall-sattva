// summary.mjs — the Concall → Family-Office summary feed's read-model.
//
// buildConcallSummary(rep) is a PURE, derived projection of a finished report into the compact
// per-company card the central Family-Office dashboard pulls from GET /api/summary. It is NOT part
// of the report contract (public/data/report.schema.json is unchanged) — it is a v1 view over the
// report, attached to each library card at publish time (pipeline/kv-put.mjs) and served on the
// wire by the Worker (worker/index.js).
//
// It must tolerate a partial/empty report (even `{}`) without ever throwing: every field null-fills
// when its source path is missing, and `tags` degrades to []. No I/O.

const MAX_NOTE = 280; // verdict_note hard cap (chars) — a sentence or two, safe for a feed card.
const QUARTER_DAYS = 91; // ~one quarter — the step used to ESTIMATE the next result date.

/** Coerce anything to an array (a missing/malformed field degrades to []) so `.map`/`[0]` are safe. */
const arr = (v) => (Array.isArray(v) ? v : []);

/**
 * Best-effort ESTIMATED next result date: base date + ~91 days, formatted YYYY-MM-DD; null when there is
 * no valid base date. Deterministic — a pure function of the report's own dates (no clock read), so the
 * projection stays reproducible. Clearly an estimate: it just shifts the last result/concall date a quarter.
 */
export function estimateNextResultDate(baseIso) {
  if (!baseIso) return null;
  const t = Date.parse(baseIso);
  if (!Number.isFinite(t)) return null;
  return new Date(t + QUARTER_DAYS * 86400000).toISOString().slice(0, 10);
}

/** Null-safe hard length cap (no ellipsis): null passes through, non-strings are stringified. */
function capChars(v, n) {
  return v == null ? null : String(v).slice(0, n);
}

/** concall.classification[].tag, first 6 — tolerant of a missing array or null/odd entries. */
function tagsOf(concall) {
  return arr(concall.classification).map((c) => (c == null ? null : c.tag ?? null)).slice(0, 6);
}

/** First tag naming a beat/miss/in-line result, normalised to a fixed label; else null. */
function resultOf(concall) {
  for (const t of tagsOf(concall)) {
    if (typeof t !== "string" || !/beat|miss|in[- ]?line/i.test(t)) continue;
    if (/beat/i.test(t)) return "Beat";
    if (/miss/i.test(t)) return "Miss";
    return "In-line";
  }
  return null;
}

/** The headline guidance line: prefer the first HARD item carrying a value, else the first item. */
function guidanceHeadlineOf(concall) {
  const g = arr(concall.guidance);
  if (!g.length) return null;
  const pick = g.find((x) => x && x.type === "hard" && x.value != null) || g[0];
  if (!pick) return null;
  return {
    metric: pick.metric ?? null,
    horizon: pick.horizon ?? null,
    value: pick.value ?? pick.statement ?? null,
    type: pick.type ?? null,
  };
}

const CONFIDENCE_RANK = { High: 0, Medium: 1, Low: 2 };

/** A sortable rank for a catalyst timing (smaller = earlier). Reads a fiscal year + optional H/Q;
 *  anything without an FY (e.g. "Next 2-3 years" / null) sorts last. Pure. */
function timingRank(timing) {
  const s = String(timing || "");
  const fy = /FY\s?(\d{2})/i.exec(s);
  if (!fy) return Number.POSITIVE_INFINITY;
  let rank = Number(fy[1]) * 4; // FY year × 4 quarters
  const q = /Q([1-4])/i.exec(s);
  const h = /H([12])/i.exec(s);
  if (q) rank += Number(q[1]) - 1;
  else if (h) rank += (Number(h[1]) - 1) * 2; // H1 → +0, H2 → +2
  return rank; // a bare FY sorts at the start of that year
}

/** The best extracted catalyst: highest confidence (High>Medium>Low), then earliest timing. */
function bestCatalyst(concall) {
  const list = arr(concall.catalysts).filter((x) => x && typeof x.catalyst === "string" && x.catalyst.trim());
  if (!list.length) return null;
  const x = list.slice().sort((a, b) => {
    const cr = (CONFIDENCE_RANK[a.confidence] ?? 3) - (CONFIDENCE_RANK[b.confidence] ?? 3);
    return cr !== 0 ? cr : timingRank(a.timing) - timingRank(b.timing);
  })[0];
  return { catalyst: x.catalyst, stage: x.stage ?? null, confidence: x.confidence ?? null, timing: x.timing ?? null };
}

/**
 * The single strongest catalyst. PREFER the extracted concall.catalysts (best by confidence, then
 * earliest timing) → { catalyst, stage, confidence, timing }; fall back to a fired thesis trigger,
 * else the first expansion flag, so reports without catalysts (older, or none surfaced) keep working.
 */
function topCatalystOf(concall) {
  const best = bestCatalyst(concall);
  if (best) return best;
  const fired = arr(concall.thesis_triggers).find((t) => t && t.flag === "Yes");
  if (fired) return { trigger: fired.trigger ?? null };
  const flag = arr(concall.expansion_flags)[0];
  if (flag) return { metric: flag.metric ?? null, yoy_delta: flag.yoy_delta ?? null };
  return null;
}

/**
 * Project a finished report into the v1 Family-Office summary card. Pure; never throws, even on `{}`.
 * `partial` is threaded in from the publish step (true when some best-effort fields were blanked).
 */
export function buildConcallSummary(rep, { partial = false } = {}) {
  const r = rep || {};
  const meta = r.meta || {};
  const concall = r.concall || {};
  const earnings = r.earnings || {}; // the Earnings Hub block (absent on reports generated before it)
  const coc = r.call_over_call || {}; // deterministic call-over-call diff (has_prior:false / absent → all zero)
  const cocCount = (list, k, prop) => arr(list).filter((x) => x && x[prop] === k).length;
  const slug = meta.slug ?? null;

  return {
    slug,
    company: meta.company ?? null,
    ticker: meta.ticker ?? null,
    sector: r.about?.sector ?? null,
    quarter: meta.quarter ?? null,
    quarter_confirmed: meta.quarter_confirmed ?? null,
    generated_at: meta.generated_at ?? null,
    transcript_available: meta.transcript_available ?? null,
    verdict: r.next_steps?.conviction ?? null,
    verdict_note: capChars(r.next_steps?.conviction_note ?? null, MAX_NOTE),
    headline: arr(r.key_takeaways)[0] ?? null,
    tags: tagsOf(concall),
    // Prefer the earnings block's beat/miss read; fall back to the classification-tag heuristic so the
    // field keeps working on reports generated before the Earnings Hub existed.
    result: (earnings.beat_miss?.overall ?? null) ?? resultOf(concall),
    guidance_headline: guidanceHeadlineOf(concall),
    top_catalyst: topCatalystOf(concall),
    keywords_present: arr(concall.keyword_hits).filter((k) => k && k.present).length, // Sattva keyword scan hit count
    qa_count: arr(concall.qa).length, // analyst Q&A "who said what" exchanges (0 on PPT-only / older reports)
    top_risk: arr(concall.risks)[0]?.risk ?? null,
    // Earnings-derived headline numbers (additive, v1-compatible; null on reports without `earnings`).
    reported: { revenue: earnings.reported?.revenue ?? null, pat: earnings.reported?.pat ?? null },
    yoy: { revenue_pct: earnings.yoy?.revenue_pct ?? null, pat_pct: earnings.yoy?.pat_pct ?? null },
    surprise: { pat_pct: earnings.consensus?.pat_surprise_pct ?? null }, // consensus PAT surprise, %
    post_result_return_pct: earnings.post_result_return_pct ?? null,     // share-price move since results, %
    // ESTIMATED next result date (best-effort): last result_date (or the concall date) + ~91 days. null on
    // reports with no base date. Clearly an estimate — the OS labels it as such. Completes F1.06's CIO fields.
    upcoming_result: estimateNextResultDate(earnings.result_date ?? meta.sources?.concall_date ?? null),
    // Call-over-call signals (additive; null/0 on the first analysis or reports without the diff).
    verdict_change: coc.verdict_change ?? null,                          // { from, to, direction } | null
    guidance_raised: cocCount(coc.guidance_changes, "raised", "change"),
    guidance_cut: cocCount(coc.guidance_changes, "cut", "change"),
    guidance_delivered: cocCount(coc.guidance_delivery, "delivered", "status"),
    guidance_missed: cocCount(coc.guidance_delivery, "missed", "status"),
    partial: !!partial,
    report_path: slug ? `#/report/${slug}` : null,
  };
}
