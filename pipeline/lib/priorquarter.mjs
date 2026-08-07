// priorquarter.mjs — PURE helpers (no network, no LLM) for the AUTO previous-quarter baseline.
//
// The dashboard runs ONE company through the pipeline per click, and the client asked that the
// call-over-call comparison appear WITHOUT them having to analyse the previous quarter by hand first.
// The previous quarter's concall is already listed on the same Screener page (entries[1+]), so we can
// pick it, extract just the comparison-relevant slice (guidance + themes), and hand finalize a lean
// "prior report" to diff against — the comparison then populates on the FIRST analysis of a company.
//
// These three functions are the deterministic core: choose the prior entry, shape the lean prior
// report, and decide which prior wins (a real full prior on record always beats the auto baseline).

import { quarterFromTitle, quarterFromDate, quarterOrder } from "./util.mjs";

/** Derive a "QxFYyy" from a concall list entry (title first, then its date). → string|null. */
export function entryQuarter(e) {
  if (!e) return null;
  return quarterFromTitle(e.title) || quarterFromDate({ y: e.y, m: e.m }).quarter || null;
}

/**
 * Pick the PREVIOUS-quarter concall to use as the comparison baseline, from Screener's newest-first
 * `entries`. We take the newest entry that (a) has a document to read (transcript or PPT), (b) parses
 * to a real quarter, and (c) is strictly OLDER than `currentQuarter` — so a duplicate same-quarter
 * listing is skipped, and we never pick the current call itself. Returns { entry, quarter } | null.
 */
export function pickPriorEntry(entries, currentQuarter) {
  const list = Array.isArray(entries) ? entries : [];
  const curOrder = quarterOrder(currentQuarter);
  for (const e of list) {
    if (!e || (!e.transcript && !e.ppt)) continue; // nothing to extract from
    const q = entryQuarter(e);
    if (!q) continue;
    const ord = quarterOrder(q);
    // Strictly older when both orders parse; else fall back to a plain "different string" check.
    const older = curOrder != null && ord != null ? ord < curOrder : q !== currentQuarter;
    if (older) return { entry: e, quarter: q };
  }
  return null;
}

/**
 * Shape a LEAN prior report from an extraction result — only the fields compareReports() reads from a
 * prior: meta.quarter/slug, concall.guidance and concall.themes. It carries no conviction on purpose
 * (an auto baseline has not been through the model/verdict step), so the verdict-change stays null
 * until a genuine prior full-run is on record. `_prior_auto` marks it as the auto baseline.
 */
export function buildPriorReport({ meta = {}, quarter, sources = {}, transcript_available = false, concall = {}, generated_at = null } = {}) {
  const source = transcript_available ? "Transcript" : "PPT";
  const guidance = (Array.isArray(concall.guidance) ? concall.guidance : [])
    .filter((g) => g && typeof g.metric === "string")
    .map((g) => ({ metric: g.metric, horizon: g.horizon ?? null, statement: g.statement ?? null, type: g.type ?? null, value: g.value ?? null, source }));
  const themes = (Array.isArray(concall.themes) ? concall.themes : [])
    .filter((t) => t && typeof t.theme === "string")
    .map((t) => ({ theme: t.theme, stance: t.stance ?? null, evidence: t.evidence ?? null, source }));
  return {
    meta: {
      slug: meta.slug ?? null,
      company: meta.company ?? null,
      ticker: meta.ticker ?? null,
      quarter: quarter ?? null,
      generated_at,
      transcript_available: !!transcript_available,
      sources: {
        transcript_url: sources.transcript_url ?? null,
        ppt_url: sources.ppt_url ?? null,
        concall_date: sources.concall_date ?? null,
      },
    },
    next_steps: {}, // no conviction → verdict_change stays null for the auto baseline
    concall: { guidance, themes },
    _prior_auto: true,
  };
}

/**
 * Decide which prior report to diff against, by preference: a genuine full report on record of a
 * DIFFERENT quarter (the current-key report, else the retained prev-key report) always beats the auto
 * baseline, because it is richer (conviction, full themes). Falls back to the local auto baseline, and
 * finally null. Pure — the caller does the KV / file IO and passes the parsed candidates in.
 */
export function choosePrior({ kvCurrent = null, kvPrev = null, local = null, curQ = null } = {}) {
  const diff = (r) => (r && r.meta && r.meta.quarter && r.meta.quarter !== curQ ? r : null);
  return diff(kvCurrent) || diff(kvPrev) || diff(local) || null;
}
