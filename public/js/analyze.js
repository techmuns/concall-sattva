// analyze.js — pure, testable helpers for the Analyze → poll → library flow (Steps 10–11).
// No DOM here; app.js imports these. slugify is kept identical to the Worker (worker/index.js) and
// pipeline (pipeline/lib/util.mjs) so one stock maps to ONE KV key everywhere.

/** URL-safe slug from a ticker/name. Must match the Worker + pipeline exactly. */
export function slugify(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "company";
}

/**
 * Resolve the analysis target from a search selection OR free text. The slug is derived from the
 * TICKER when present (unique → one KV key per stock, regardless of name spelling) — the same rule
 * the Worker applies server-side. Returns { name, ticker, slug } or null when empty.
 */
export function resolveTarget(selected, inputText) {
  if (selected && (selected.ticker || selected.name)) {
    const ticker = selected.ticker || "";
    return { name: selected.name || ticker, ticker, slug: slugify(ticker || selected.name) };
  }
  const name = String(inputText || "").trim();
  return name ? { name, ticker: "", slug: slugify(name) } : null;
}

/** Shared hash-route reader: `#/<prefix>/<slug>` → slug, or null for anything else. */
function parseHashSlug(hash, prefix) {
  const m = new RegExp(`^#/${prefix}/([^/?#]+)`).exec(String(hash || ""));
  if (!m) return null;
  let slug = m[1];
  try { slug = decodeURIComponent(slug); } catch { /* malformed %-escape → keep raw */ }
  slug = slug.trim();
  return slug || null;
}

/**
 * Deep-link router: extract the report <slug> from a URL hash of the form `#/report/<slug>`
 * (so a central dashboard can link straight into one company). Returns the slug, or null for any
 * other hash — `#/`, `#/loading/…`, an empty hash, or `#/report/` with no slug. Only the first path
 * segment after `#/report/` is taken; the Worker canonicalises it server-side. Pure — no DOM.
 */
export function parseReportHash(hash) {
  return parseHashSlug(hash, "report");
}

/**
 * The mirror of parseReportHash for the progress screen: `#/loading/<slug>` → slug. Back/forward
 * navigation has to know WHICH run the user was watching, because several can be running at once.
 */
export function parseLoadingHash(hash) {
  return parseHashSlug(hash, "loading");
}

/**
 * Decide what the poll loop should do given a GET /api/report body:
 *   done → render; error → stop + show message; wait → keep polling.
 */
export function pollDecision(body) {
  const st = body && body.status;
  if (st === "done" && body.report) return { action: "done", report: body.report, partial: body.partial === true };
  if (st === "error") return { action: "error", message: body.error || body.message || "Analysis failed." };
  if (st === "queued" || st === "running" || st === "unknown") return { action: "wait", status: st, stage: body.stage };
  return { action: "error", message: "Unexpected response from the server." };
}

/**
 * The pipeline stages, in order, with the target % and the CLIENT-FACING label (never expose
 * internals). The Action writes `status.stage` per stage; the client derives the bar % + label here.
 */
export const STAGES = [
  { key: "queued", pct: 5, label: "Starting the analysis…" },
  { key: "resolve", pct: 15, label: "Gathering price, financials & balance sheet…" },
  { key: "transcript", pct: 30, label: "Pulling the latest earnings call & deck…" },
  { key: "extract", pct: 50, label: "Reading management's commentary…" },
  { key: "research", pct: 68, label: "Researching risks & the bull/bear case…" },
  { key: "verify", pct: 80, label: "Fact-checking every claim against the transcript…" },
  { key: "model", pct: 90, label: "Building the financial model & valuation…" },
  { key: "finalize", pct: 97, label: "Assembling your report…" },
  { key: "done", pct: 100, label: "Report ready." },
];
/** The stages shown as the vertical checklist (skip the synthetic queued/done bookends). */
export const CHECKLIST_STAGES = STAGES.filter((s) => s.key !== "queued" && s.key !== "done");

/** Resolve a stage key → { key, pct, label, index }. Unknown/blank → the "queued" start. */
export function stageInfo(stage) {
  const i = Math.max(0, STAGES.findIndex((s) => s.key === stage));
  return { ...STAGES[i], index: i };
}

/** Sort a reports-library array newest-first (tolerant of missing dates). */
export function sortReports(list) {
  return (Array.isArray(list) ? list.slice() : []).sort((a, b) => String(b && b.generated_at || "").localeCompare(String(a && a.generated_at || "")));
}

/** Human "… ago" from an ISO timestamp. `now` is injectable for testing. */
export function relativeTime(iso, now = Date.now()) {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return "recently";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min${m === 1 ? "" : "s"} ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d} day${d === 1 ? "" : "s"} ago`;
  const mo = Math.round(d / 30);
  return `${mo} month${mo === 1 ? "" : "s"} ago`;
}

// ══════════════════════════════════════════════════════════════════════════════
// RUN REGISTRY — several companies analysed AT ONCE, persisted across reloads
// ══════════════════════════════════════════════════════════════════════════════
// One analysis per company (slug) may be in flight, but MANY companies can run in parallel: each run
// is an independent server-side job (the Action's concurrency group is keyed by slug), so the client
// only has to keep track of them. The registry is that record — the single source of truth for
// "what's still running", read by the run dock and by the boot-time resume. Leaving the progress
// screen never touches it, so going back to the library can't cancel anything.
const RUNS_KEY = "munshot:runs";
const INFLIGHT_KEY = "munshot:inflight"; // legacy single-run key — migrated into RUNS_KEY on first read

/** How many analyses a user may have in flight at once (a courtesy cap on the shared CI runners). */
export const MAX_PARALLEL_RUNS = 4;
/** A stored run older than this is abandoned rather than resumed (the server gives up well before). */
export const RUN_MAX_AGE_MS = 30 * 60 * 1000;

const RUN_STATES = ["queued", "running", "done", "error"];

/** Coerce one record into the stored run shape, or null when it has no slug. Pure. */
export function normaliseRun(run) {
  if (!run || !run.slug) return null;
  return {
    slug: String(run.slug),
    company: run.company ? String(run.company) : "",
    ticker: run.ticker ? String(run.ticker) : "",
    startedAt: Number.isFinite(run.startedAt) ? run.startedAt : null,
    status: RUN_STATES.includes(run.status) ? run.status : "queued",
    stage: run.stage ? String(run.stage) : "queued",
  };
}

/** Serialize the registry → string (or "" to clear the key entirely). Pure, for testing. */
export function serializeRuns(list) {
  const out = (Array.isArray(list) ? list : []).map(normaliseRun).filter(Boolean);
  return out.length ? JSON.stringify(out) : "";
}

/** Parse a stored registry → array (never null). Tolerates junk, dupes, and the legacy single object. */
export function parseRuns(str) {
  if (!str) return [];
  let raw;
  try { raw = JSON.parse(str); } catch { return []; }
  if (!Array.isArray(raw)) raw = [raw]; // a legacy single-run record parses as one entry
  const seen = new Set();
  const out = [];
  for (const r of raw) {
    const n = normaliseRun(r);
    if (n && !seen.has(n.slug)) { seen.add(n.slug); out.push(n); }
  }
  return out;
}

/** Insert-or-replace by slug (pure — returns a new array; order is preserved). */
export function upsertRun(list, run) {
  const out = (Array.isArray(list) ? list : []).map(normaliseRun).filter(Boolean);
  const n = normaliseRun(run);
  if (!n) return out;
  const i = out.findIndex((r) => r.slug === n.slug);
  if (i === -1) out.push(n); else out[i] = n;
  return out;
}

/** Drop one slug from the registry (pure). */
export function removeRun(list, slug) {
  const s = String(slug || "");
  return (Array.isArray(list) ? list : []).map(normaliseRun).filter(Boolean).filter((r) => r.slug !== s);
}

/** The runs still worth watching: queued/running only. Pure. */
export function activeRuns(list) {
  return (Array.isArray(list) ? list : []).map(normaliseRun).filter(Boolean).filter((r) => r.status === "queued" || r.status === "running");
}

/**
 * What survives a reload: only runs that were still in flight AND started recently enough that the
 * server could plausibly still be working on them. Resolved (done/error) runs are dropped — they've
 * already been shown, and a finished report lives in the library. Pure.
 */
export function pruneRuns(list, now = Date.now(), maxAgeMs = RUN_MAX_AGE_MS) {
  return activeRuns(list).filter((r) => !r.startedAt || now - r.startedAt <= maxAgeMs);
}

/** localStorage wrappers (guarded so imports don't touch storage). */
export function saveRuns(list, storage = globalThis.localStorage) {
  try { const s = serializeRuns(list); if (s) storage.setItem(RUNS_KEY, s); else storage.removeItem(RUNS_KEY); } catch { /* private mode */ }
}
/** Read the registry, one-way-migrating any legacy `munshot:inflight` record into it. */
export function loadRuns(storage = globalThis.localStorage) {
  try {
    let list = parseRuns(storage.getItem(RUNS_KEY));
    const legacy = parseInflight(storage.getItem(INFLIGHT_KEY));
    if (legacy) {
      storage.removeItem(INFLIGHT_KEY);
      if (!list.some((r) => r.slug === legacy.slug)) list = upsertRun(list, { ...legacy, status: "running" });
    }
    return list;
  } catch { return []; }
}

// ── legacy single-run record (kept only so an older tab's `munshot:inflight` can be migrated) ──
/** Serialize a legacy in-flight record → string (or "" to clear). Pure, for testing. */
export function serializeInflight(run) {
  if (!run || !run.slug) return "";
  const { slug, company, ticker, startedAt } = run;
  return JSON.stringify({ slug, company: company || "", ticker: ticker || "", startedAt: startedAt || null });
}
/** Parse a stored legacy in-flight record → object|null. Tolerates junk. Pure, for testing. */
export function parseInflight(str) {
  if (!str) return null;
  try { const o = JSON.parse(str); return o && o.slug ? o : null; } catch { return null; }
}
