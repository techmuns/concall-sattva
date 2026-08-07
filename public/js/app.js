// app.js — Concall Deep Dive · Sattva Family Office (STEP 11 — three-screen product)
// Landing (search + saved-runs library) → Loading (honest staged progress, resume-proof) →
// Report (institutional presentation). The user never lands on a report directly: pick a stock,
// watch progress, arrive at the report. Runs are server-side and survive reload / tab switch.
//
// STEP 13 — runs are BACKGROUND jobs. An analysis is owned by the run registry below, never by the
// screen showing it: you can leave the progress screen, browse the library, open another company's
// saved report, and start further analyses — every run keeps going, and each one surfaces in the run
// dock (or the landing "In progress" strip) until you open it. Leaving NEVER cancels.

import { qs, qsa, debounce, escapeHtml, highlightMatch, renderIcons, show, clamp } from "./ui.js";
import { renderReport, hydrateModel, hydrateProvenance, reportSections, buildReportSearchIndex, searchReportIndex } from "./report.js";
import {
  resolveTarget, parseReportHash, parseLoadingHash, pollDecision, STAGES, CHECKLIST_STAGES, stageInfo,
  sortReports, relativeTime, loadRuns, saveRuns, pruneRuns, MAX_PARALLEL_RUNS,
} from "./analyze.js";
import { exportPdf, exportExcel } from "./export.js";

// ── config ──
const MAX_RESULTS = 8;
const SEARCH_DEBOUNCE_MS = 200;
const POLL_INTERVAL_MS = 2500;
const CREEP_INTERVAL_MS = 700;
// The client keeps polling until the run finishes, errors, or genuinely stalls — guarded by two budgets:
//  • POLL_STALL_MS — max time with NO forward progress before we surface the soft "taking longer"
//    notice. It RESETS every time the pipeline advances a stage, so a healthy multi-stage run of any
//    length never trips it; only a run that stops making progress does. Sized to absorb the largest
//    expected gap between progress pings — the initial wait (GitHub Actions queue + runner cold-start +
//    dep/Chromium install can be a few minutes before the first "resolve" ping) or the slowest LLM stage.
//  • POLL_MAX_MS — hard ceiling regardless of progress, aligned with the Worker's STALE_STATUS_MS
//    (25 min): past that the server itself treats the run as stale, so "Try again" starts a fresh run
//    rather than re-attaching to a dead one.
// (The old flat 5-min cap was shorter than a normal run — cold-start + npm/Chromium install + five LLM
//  stages take ~5 min, plus KV propagation — so healthy runs tripped a false "Couldn't complete" error.)
const POLL_STALL_MS = 10 * 60 * 1000; // 10 min without forward progress → soft "taking longer" notice
const POLL_MAX_MS = 25 * 60 * 1000;   // 25 min absolute — matches the Worker's STALE_STATUS_MS
const TIMEOUT_MESSAGE = "This is taking longer than expected — the run may still finish. Try again in a minute.";

// ── API client ──
const api = {
  async search(q) {
    try {
      const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
      const body = await res.json().catch(() => ({}));
      if (body && body.ok && Array.isArray(body.results)) return body.results;
    } catch { /* fall through to universe */ }
    return null; // signal: use the local fallback
  },
  async universe() { const res = await fetch("/api/universe"); return res.ok ? res.json() : []; },
  async reports() {
    try { const res = await fetch("/api/reports"); const b = await res.json(); return sortReports(b && b.reports); }
    catch { return []; }
  },
  async analyze(target, force = false) {
    const res = await fetch("/api/analyze", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ company: target.name, ticker: target.ticker, force: force === true }),
    });
    let body = {}; try { body = await res.json(); } catch { /* empty */ }
    if (!res.ok && body.status !== "queued" && body.status !== "done") throw new Error(body.error || `/api/analyze → ${res.status}`);
    return body;
  },
  async reportTick(slug) {
    const res = await fetch(`/api/report?slug=${encodeURIComponent(slug)}`);
    let body = {}; try { body = await res.json(); } catch { /* empty */ }
    if (!res.ok && !body.status) throw new Error(body.error || `report fetch failed (HTTP ${res.status})`);
    return pollDecision(body);
  },
};

// ── state ──
const state = { universe: [], selected: null };

const screens = {};
function cacheScreens() {
  screens.landing = qs("#screen-landing");
  screens.loading = qs("#screen-loading");
  screens.report = qs("#screen-report");
}

// ── router ──
function showScreen(name) {
  ["landing", "loading", "report"].forEach((n) => screens[n].classList.toggle("active", n === name));
  window.scrollTo({ top: 0, behavior: "instant" in window ? "instant" : "auto" });
}
// Leaving a screen is pure navigation — it never touches the run registry, so nothing is cancelled.
function goLanding(push = true) {
  viewing = null;
  showScreen("landing");
  if (push && location.hash !== "#/") history.pushState({ screen: "landing" }, "", "#/");
  loadLibrary();
  paintRuns(true);
}
/** Back/forward → derive the screen from the hash. A run in flight is never disturbed. */
function route() {
  const loadingSlug = parseLoadingHash(location.hash);
  if (loadingSlug && runs.has(loadingSlug)) { openRun(loadingSlug, false); return; }
  const reportSlug = parseReportHash(location.hash);
  if (reportSlug) { openReportFromHash(reportSlug); return; }
  goLanding(false);
}
window.addEventListener("popstate", route);

// ══════════════════════════════════════════════════════════════════════════════
// SCREEN 1 · LANDING
// ══════════════════════════════════════════════════════════════════════════════
function renderLanding() {
  screens.landing.innerHTML = `
    <div class="fade-in pt-12 sm:pt-16 pb-8 text-center max-w-3xl mx-auto">
      <div class="inline-flex items-center gap-2 rounded-full bg-white ring-1 ring-slate-100 px-3 py-1 text-xs text-slate-500 shadow-sm mb-6">
        <i data-lucide="sparkles" class="w-3.5 h-3.5 text-fuchsia-500"></i> Powered by the full Munshot pipeline
      </div>
      <h1 class="font-display text-4xl sm:text-5xl font-bold tracking-tight leading-[1.05]">
        <span class="brand-gradient">Concall Deep Dive</span>
      </h1>
      <p class="mt-4 text-base sm:text-lg text-slate-500">Institutional-grade earnings-call analysis, one company at a time.</p>
    </div>

    <div class="fade-in max-w-2xl mx-auto relative z-20">
      <div class="card p-2 sm:p-2.5">
        <div class="relative">
          <div class="flex items-center gap-3 rounded-2xl px-4 py-3.5">
            <i data-lucide="search" class="w-5 h-5 text-slate-400 shrink-0"></i>
            <input id="company-search" type="text" autocomplete="off" role="combobox" aria-expanded="false"
              aria-controls="search-results" aria-autocomplete="list"
              placeholder="Search any listed company"
              class="w-full bg-transparent outline-none text-base sm:text-lg placeholder:text-slate-400 font-display" />
            <button id="clear-btn" type="button" aria-label="Clear" class="hidden text-slate-400 hover:text-slate-600"><i data-lucide="x" class="w-5 h-5"></i></button>
          </div>
          <ul id="search-results" role="listbox" class="hidden absolute z-40 mt-2 w-full max-h-80 overflow-auto rounded-2xl bg-white p-2 shadow-2xl ring-1 ring-slate-200/70"></ul>
        </div>
      </div>
      <div class="mt-4 flex items-center justify-between gap-4 px-1">
        <p id="selected-line" class="text-sm text-slate-400 min-h-[1.25rem]">Pick a stock to begin.</p>
        <button id="run-btn" type="button" disabled class="btn-primary font-semibold px-6 py-3 inline-flex items-center gap-2 shrink-0">
          <i data-lucide="play" class="w-4 h-4"></i> Run Analyze
        </button>
      </div>
    </div>

    <div id="running-strip" class="hidden fade-in max-w-2xl mx-auto mt-8 relative z-10"></div>

    <div id="library" class="fade-in max-w-5xl mx-auto mt-14 mb-6 relative z-0"></div>`;
  wireSearch();
  wireRunList(qs("#running-strip"));
  loadLibrary();
  renderIcons();
}

// ── search combobox (Muns via /api/search, universe.json fallback) ──
const search = { open: false, items: [], active: -1, seq: 0 };
let sEls = {};
function wireSearch() {
  sEls = { input: qs("#company-search"), results: qs("#search-results"), clear: qs("#clear-btn"), run: qs("#run-btn"), line: qs("#selected-line") };
  sEls.input.addEventListener("input", () => { onSearchInput(); runSearch(sEls.input.value); });
  sEls.input.addEventListener("focus", () => { if (sEls.input.value.trim()) runSearch(sEls.input.value); });
  sEls.input.addEventListener("keydown", onSearchKey);
  sEls.results.addEventListener("click", (e) => { const it = e.target.closest(".typeahead-item"); if (it) selectItem(Number(it.dataset.index)); });
  sEls.results.addEventListener("mouseover", (e) => { const it = e.target.closest(".typeahead-item"); if (it) { search.active = Number(it.dataset.index); paintActive(); } });
  sEls.clear.addEventListener("click", clearSearch);
  sEls.run.addEventListener("click", () => { if (state.selected) startAnalyze(state.selected, false); });
  document.addEventListener("click", (e) => { if (sEls.results && !sEls.results.contains(e.target) && e.target !== sEls.input) closeList(); });
}
function onSearchInput() {
  search.seq++; // synchronously invalidate any in-flight /api/search response for a prior query
  show(sEls.clear, sEls.input.value.length > 0);
  if (state.selected && sEls.input.value !== state.selected.name) { state.selected = null; sEls.line.textContent = "Pick a stock to begin."; sEls.run.disabled = true; }
}
const runSearch = debounce(async (raw) => {
  const q = raw.trim();
  if (q.length < 2) { closeList(); return; }
  const seq = ++search.seq;
  let results = await api.search(q);
  if (seq !== search.seq) return; // superseded
  if (results === null) results = universeFallback(q); // Muns unavailable → local
  search.items = results.slice(0, MAX_RESULTS);
  search.active = search.items.length ? 0 : -1;
  renderList(q);
}, SEARCH_DEBOUNCE_MS);

function universeFallback(q) {
  const s = q.toLowerCase();
  return state.universe
    .filter((c) => c.name.toLowerCase().includes(s) || c.ticker.toLowerCase().includes(s))
    .map((c) => ({ ticker: c.ticker, name: c.name, sector: c.sector || null, country: "India" }));
}

function renderList(q) {
  search.open = true;
  sEls.input.setAttribute("aria-expanded", "true");
  if (!search.items.length) {
    sEls.results.innerHTML = `<li class="px-3 py-3 text-sm text-slate-500 flex items-center gap-2"><i data-lucide="search-x" class="w-4 h-4 text-slate-400"></i>No listed companies match “${escapeHtml(q)}”.</li>`;
  } else {
    sEls.results.innerHTML = search.items.map((c, i) => `
      <li role="option" data-index="${i}" aria-selected="false" class="typeahead-item cursor-pointer rounded-xl px-3 py-2.5 flex items-center justify-between gap-3">
        <span class="min-w-0">
          <span class="block truncate font-medium text-slate-800">${highlightMatch(c.name, q)}</span>
          <span class="font-mono text-xs text-slate-400">${highlightMatch(c.ticker, q)}</span>
        </span>
        <span class="text-xs text-slate-400 shrink-0 text-right max-w-[9rem] truncate">${escapeHtml(c.sector || "")}</span>
      </li>`).join("");
  }
  sEls.results.classList.remove("hidden");
  paintActive(); renderIcons();
}
function paintActive() { qsa(".typeahead-item", sEls.results).forEach((r) => { const on = Number(r.dataset.index) === search.active; r.setAttribute("aria-selected", on ? "true" : "false"); if (on) r.scrollIntoView({ block: "nearest" }); }); }
function closeList() { search.open = false; search.active = -1; sEls.results.classList.add("hidden"); sEls.results.innerHTML = ""; sEls.input.setAttribute("aria-expanded", "false"); }
function onSearchKey(e) {
  if (!search.open && e.key === "ArrowDown") { runSearch(sEls.input.value); e.preventDefault(); return; }
  if (e.key === "ArrowDown") { e.preventDefault(); if (search.items.length) { search.active = clamp(search.active + 1, 0, search.items.length - 1); paintActive(); } }
  else if (e.key === "ArrowUp") { e.preventDefault(); if (search.items.length) { search.active = clamp(search.active - 1, 0, search.items.length - 1); paintActive(); } }
  else if (e.key === "Enter") { e.preventDefault(); if (search.open && search.active >= 0 && search.items[search.active]) selectItem(search.active); else if (state.selected) startAnalyze(state.selected, false); }
  else if (e.key === "Escape") closeList();
}
function selectItem(i) {
  const c = search.items[i]; if (!c) return;
  state.selected = { name: c.name, ticker: c.ticker, sector: c.sector };
  sEls.input.value = c.name;
  sEls.line.innerHTML = `Selected <span class="font-medium text-slate-700">${escapeHtml(c.name)}</span> <span class="font-mono text-slate-400">${escapeHtml(c.ticker)}</span>`;
  sEls.run.disabled = false;
  closeList(); renderIcons();
}
function clearSearch() { search.seq++; state.selected = null; sEls.input.value = ""; show(sEls.clear, false); sEls.run.disabled = true; sEls.line.textContent = "Pick a stock to begin."; sEls.input.focus(); closeList(); }

// ── saved-runs library ──
const CONVICTION_CHIP = {
  "Buy-watch": "bg-emerald-50 text-emerald-700 ring-emerald-200",
  "Hold-watch": "bg-amber-50 text-amber-700 ring-amber-200",
  "Avoid-watch": "bg-rose-50 text-rose-700 ring-rose-200",
};
async function loadLibrary() {
  const root = qs("#library"); if (!root) return;
  root.innerHTML = `<div class="flex items-center justify-between mb-4"><h2 class="font-display text-lg font-bold text-slate-800">Saved analyses</h2></div>
    <div class="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">${Array.from({ length: 3 }).map(() => `<div class="card p-5"><div class="h-3 w-2/3 skel mb-3"></div><div class="h-3 w-1/3 skel"></div></div>`).join("")}</div>`;
  const reports = await api.reports();
  if (!qs("#library")) return; // navigated away
  if (!reports.length) {
    root.innerHTML = `
      <h2 class="font-display text-lg font-bold text-slate-800 mb-3">Saved analyses</h2>
      <div class="card p-8 text-center text-slate-500">
        <i data-lucide="folder-open" class="w-8 h-8 mx-auto text-slate-300 mb-2"></i>
        <p class="text-sm">No analyses yet — search a company above and run your first deep dive.</p>
      </div>`;
    renderIcons(); return;
  }
  const cards = reports.map((r) => {
    const chip = CONVICTION_CHIP[r.conviction] || "bg-slate-100 text-slate-500 ring-slate-200";
    // A company whose refresh is still running gets a live chip instead of the Re-run button — clicking
    // the card jumps to that run's progress rather than firing a second, duplicate analysis.
    const running = isActive(r.slug);
    const action = running
      ? `<span class="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#7d5f16]"><span class="spinner spinner-sm"></span>Analyzing…</span>`
      : `<button type="button" data-rerun="${escapeHtml(r.slug)}" class="inline-flex items-center gap-1 rounded-full px-2 py-1 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50" aria-label="Re-run"><i data-lucide="refresh-cw" class="w-3.5 h-3.5"></i>Re-run</button>`;
    return `
      <div class="card card-hover p-5 flex flex-col gap-3 cursor-pointer" data-open="${escapeHtml(r.slug)}" data-name="${escapeHtml(r.company || "")}" data-ticker="${escapeHtml(r.ticker || "")}">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <p class="font-semibold text-slate-800 truncate">${escapeHtml(r.company || r.slug)}</p>
            <p class="font-mono text-xs text-slate-400">${escapeHtml(r.ticker || "")}${r.sector ? ` · ${escapeHtml(r.sector)}` : ""}</p>
          </div>
          ${r.conviction ? `<span class="inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${chip} shrink-0">${escapeHtml(r.conviction)}</span>` : ""}
        </div>
        <div class="mt-auto flex items-center justify-between text-xs text-slate-400">
          <span>Analyzed ${escapeHtml(relativeTime(r.generated_at))}</span>
          ${action}
        </div>
      </div>`;
  }).join("");
  root.innerHTML = `
    <div class="flex items-center justify-between mb-4">
      <h2 class="font-display text-lg font-bold text-slate-800">Saved analyses</h2>
      <span class="text-xs text-slate-400">${reports.length} ${reports.length === 1 ? "company" : "companies"} analyzed</span>
    </div>
    <div class="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">${cards}</div>`;
  root.querySelectorAll("[data-open]").forEach((el) => el.addEventListener("click", (e) => {
    if (e.target.closest("[data-rerun]")) return; // handled below
    openSavedReport(el.dataset.open, { name: el.dataset.name, ticker: el.dataset.ticker });
  }));
  root.querySelectorAll("[data-rerun]").forEach((el) => el.addEventListener("click", (e) => {
    e.stopPropagation();
    const card = el.closest("[data-open]");
    startAnalyze({ name: card.dataset.name, ticker: card.dataset.ticker }, true);
  }));
  renderIcons();
}

async function openSavedReport(slug, meta) {
  if (isActive(slug)) { openRun(slug); return; } // a refresh is in flight → show its progress, don't re-dispatch
  showScreen("report");
  viewing = null;
  screens.report.innerHTML = loadingCardHtml(`Opening ${escapeHtml(meta.name || slug)}…`);
  renderIcons(); paintRuns(true);
  try {
    const decision = await api.reportTick(slug);
    if (decision.action === "done") mountReport(decision.report, meta, decision.partial);
    else if (decision.action === "wait") startAnalyze(meta, false); // cache gone / mid-run → analyze
    else throw new Error(decision.message || "Couldn't open that report.");
  } catch (err) { screens.report.innerHTML = errorCardHtml(meta.name || slug, err.message, () => goLanding()); renderIcons(); }
}

// Deep-link opener: render a saved report straight from #/report/<slug> (so a central family-office
// dashboard can link into one company). Same path as openSavedReport — themed loading card → GET
// /api/report?slug=… → mountReport — but a deep-link must NEVER kick off a fresh run, so anything
// that isn't a ready report (unknown slug, a run still in flight, or a failed fetch) falls back to
// the landing screen; a genuine error status reuses the themed error card.
async function openReportFromHash(slug) {
  showScreen("report");
  viewing = null;
  screens.report.innerHTML = loadingCardHtml(`Opening ${escapeHtml(slug)}…`);
  renderIcons(); paintRuns(true);
  try {
    const decision = await api.reportTick(slug);
    if (decision.action === "done") { mountReport(decision.report, { name: slug, ticker: "" }, decision.partial); return; }
    if (decision.action === "error") { screens.report.innerHTML = errorCardHtml(slug, decision.message, () => goLanding(), () => goLanding()); renderIcons(); return; }
    goLanding(); // unknown slug / still-running → nothing to render directly → land on the library
  } catch { goLanding(); } // fetch failed → land on the library
}

// ══════════════════════════════════════════════════════════════════════════════
// RUN MANAGER — several companies analysed at once, in the background
// ══════════════════════════════════════════════════════════════════════════════
// Each analysis is an independent server-side job (the Action's concurrency group is keyed by slug,
// so different companies never collide). The client's only job is to remember which runs it started
// and keep watching them — which is what this registry does. ONE poll loop ticks every live run and
// ONE creep timer animates their bars, both independent of whatever screen is on top. Consequences:
//   • Leaving the progress screen is pure navigation — the run is untouched.
//   • You can queue up to MAX_PARALLEL_RUNS companies and read older reports while they cook.
//   • A run that finishes while you're elsewhere raises a toast and appears in the dock as "ready".
const runs = new Map();  // slug → live run record { slug, name, ticker, startedAt, status, stageKey, displayPct, … }
let viewing = null;      // the slug whose progress screen is currently on top (null on landing/report)
let pollTimer = null, creepTimer = null, polling = false;

function liveRuns() { return Array.from(runs.values()).sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0)); }
function activeList() { return liveRuns().filter((r) => r.status === "queued" || r.status === "running"); }
function isActive(slug) { const r = runs.get(slug); return !!r && (r.status === "queued" || r.status === "running"); }

function persistRuns() {
  saveRuns(liveRuns().map((r) => ({ slug: r.slug, company: r.name, ticker: r.ticker, startedAt: r.startedAt, status: r.status, stage: r.stageKey })));
}

/** Begin (or restart) tracking a run for `t`. Returns the fresh record. */
function trackRun(t, { startedAt = Date.now(), status = "queued", stage = "queued" } = {}) {
  const info = stageInfo(stage);
  const run = {
    slug: t.slug, name: t.name || t.slug, ticker: t.ticker || "",
    startedAt, status, stageKey: info.key, displayPct: info.pct,
    message: "", report: null, partial: false, timedOut: false,
    lastStageIdx: info.index,
    stallAt: Date.now() + POLL_STALL_MS,   // no progress seen YET in this session → budget from now
    hardAt: startedAt + POLL_MAX_MS,       // absolute ceiling, measured from when the run started
  };
  runs.set(run.slug, run);
  persistRuns(); syncTimers();
  return run;
}

/** Stop tracking a run locally. The server-side job is not affected — nothing here can cancel it. */
function forgetRun(slug) {
  runs.delete(slug);
  persistRuns(); syncTimers();
  if (viewing === slug) { goLanding(); return; }
  paintRuns(true);
}

/** The poll + creep timers exist only while something is actually running. */
function syncTimers() {
  const live = activeList().length > 0;
  if (live && !pollTimer) pollTimer = setInterval(pollRuns, POLL_INTERVAL_MS);
  if (!live && pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  if (live && !creepTimer) creepTimer = setInterval(creepRuns, CREEP_INTERVAL_MS);
  if (!live && creepTimer) { clearInterval(creepTimer); creepTimer = null; }
}

async function pollRuns() {
  if (polling) return; // never overlap ticks — a slow response must not stack duplicate requests
  polling = true;
  try { await Promise.all(activeList().map(tickRun)); }
  finally { polling = false; syncTimers(); paintRuns(); }
}

async function tickRun(run) {
  let decision = null;
  try { decision = await api.reportTick(run.slug); } catch { /* transient network blip — the deadlines below decide */ }
  const now = Date.now();
  if (decision) {
    if (decision.action === "done") return completeRun(run, decision.report, decision.partial);
    if (decision.action === "error") return failRun(run, decision.message);
    if (decision.status === "queued" || decision.status === "running") run.status = decision.status;
    if (decision.stage) {
      const idx = stageInfo(decision.stage).index;
      run.stageKey = decision.stage;
      run.displayPct = Math.max(run.displayPct, stageInfo(decision.stage).pct); // monotonic; jump to the stage floor
      // A later stage than we've seen proves the run is alive and moving → refresh the stall budget so
      // a legitimately long pipeline is never mistaken for a stuck one and false-flagged as failed.
      if (idx > run.lastStageIdx) { run.lastStageIdx = idx; run.stallAt = now + POLL_STALL_MS; }
    }
  }
  if (now > run.hardAt || now > run.stallAt) failRun(run, TIMEOUT_MESSAGE, true);
}

function creepRuns() {
  for (const run of activeList()) {
    const i = stageInfo(run.stageKey).index;
    const ceil = (STAGES[i + 1] || STAGES[STAGES.length - 1]).pct - 1;
    if (run.displayPct < ceil) run.displayPct = Math.min(ceil, run.displayPct + 0.4);
  }
  paintRuns();
}

function completeRun(run, report, partial) {
  if (!runs.has(run.slug)) return; // dismissed while this tick was in flight → don't resurrect it
  run.status = "done"; run.report = report; run.partial = partial === true;
  run.stageKey = "done"; run.displayPct = 100; run.message = "";
  persistRuns(); syncTimers();
  if (viewing === run.slug) { openRun(run.slug); return; } // watching it → walk straight into the report
  toast(`${run.name} — report ready.`, false, { label: "Open", onClick: () => openRun(run.slug) });
  if (screens.landing.classList.contains("active")) loadLibrary();
  paintRuns(true);
}

function failRun(run, message, timedOut = false) {
  if (!runs.has(run.slug)) return; // dismissed while this tick was in flight → stay quiet
  run.status = "error"; run.message = message || "Analysis failed."; run.timedOut = timedOut;
  persistRuns(); syncTimers();
  if (viewing === run.slug) { renderRunScreen(run.slug); return; }
  toast(`${run.name} — couldn't complete the analysis.`, true, { label: "Details", onClick: () => openRun(run.slug) });
  paintRuns(true);
}

/**
 * Kick off an analysis. Several may be in flight at once; re-asking for a company that's already
 * running just re-opens its progress instead of dispatching a duplicate.
 */
async function startAnalyze(target, force) {
  const t = resolveTarget(target, target && target.name);
  if (!t) return;
  if (isActive(t.slug) && !force) { openRun(t.slug); return; }
  if (!isActive(t.slug) && activeList().length >= MAX_PARALLEL_RUNS) {
    toast(`${MAX_PARALLEL_RUNS} analyses are already running — wait for one to finish before starting another.`, true);
    return;
  }
  const run = trackRun(t);
  openRun(t.slug);
  try {
    const dispatch = await api.analyze(t, force);
    if (runs.get(t.slug) !== run) return; // superseded (dismissed, or re-run again) → drop this reply
    if (dispatch.status === "error") return failRun(run, dispatch.error || "Could not start the analysis.");
    if (dispatch.status === "running" || dispatch.status === "queued") run.status = dispatch.status;
    if (dispatch.stage) { run.stageKey = dispatch.stage; run.displayPct = Math.max(run.displayPct, stageInfo(dispatch.stage).pct); }
    persistRuns(); paintRuns(true);
    if (dispatch.status === "done") await tickRun(run); // server already had it cached → resolve now
  } catch (err) {
    if (runs.get(t.slug) === run) failRun(run, err.message || String(err));
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// SCREEN 2 · PROGRESS (one run, full screen — leaving it keeps the run alive)
// ══════════════════════════════════════════════════════════════════════════════
/** Show whatever this run currently is: a finished report, an error card, or live progress. */
function openRun(slug, push = true) {
  const run = runs.get(slug);
  if (!run) { goLanding(); return; }
  if (run.status === "done" && run.report) { mountReport(run.report, run, run.partial); return; }
  renderRunScreen(slug, push);
}

function renderRunScreen(slug, push = false) {
  const run = runs.get(slug);
  if (!run) { goLanding(); return; }
  viewing = slug;
  showScreen("loading");
  if (push && location.hash !== `#/loading/${slug}`) history.pushState({ screen: "loading", slug }, "", `#/loading/${slug}`);
  if (run.status === "error") {
    // Retry is NON-forced: it reattaches to a still-running job (timeout) or re-dispatches a failed one,
    // and never cancels a near-complete run (force would, via the workflow's cancel-in-progress group).
    screens.loading.innerHTML = errorCardHtml(run.name, run.message, () => startAnalyze(run, false), () => goLanding());
    renderIcons(); paintRuns(true);
    return;
  }
  const others = activeList().filter((r) => r.slug !== slug).length;
  screens.loading.innerHTML = `
    <div id="run-progress" data-run="${escapeHtml(slug)}" class="fade-in max-w-2xl mx-auto pt-14 pb-10">
      <div class="text-center mb-8">
        <div class="inline-flex items-center gap-2 text-xs text-slate-400 mb-3"><span class="spinner"></span> Analyzing — this usually takes a few minutes</div>
        <h2 class="font-display text-3xl font-bold text-slate-800">${escapeHtml(run.name)}</h2>
        <p class="font-mono text-sm text-slate-400 mt-1">${escapeHtml(run.ticker || "")}</p>
      </div>
      <div class="card p-6 sm:p-8">
        <div class="flex items-center justify-between text-sm mb-2">
          <span id="load-label" class="text-slate-600 font-medium">Starting the analysis…</span>
          <span id="load-pct" class="font-mono text-slate-400">0%</span>
        </div>
        <div class="progress-track"><div id="load-bar" class="progress-fill" style="width:0%"></div></div>
        <ul id="load-steps" class="mt-6 space-y-3">${CHECKLIST_STAGES.map((s) => stepRow(s)).join("")}</ul>
        <div class="mt-7 pt-5 border-t border-slate-100 flex flex-wrap items-center justify-center gap-x-5 gap-y-2">
          <button id="load-back" type="button" class="btn-primary font-semibold px-5 py-2.5 text-sm inline-flex items-center gap-2">
            <i data-lucide="arrow-left" class="w-4 h-4"></i> Back to library
          </button>
          <button id="load-new" type="button" class="text-xs font-semibold text-[#7d5f16] hover:underline">Analyze another company</button>
          <button id="load-stop" type="button" class="text-xs text-slate-400 hover:text-slate-600">Stop watching</button>
        </div>
        <p class="mt-4 text-center text-xs text-slate-400">
          This run keeps going in the background${others ? ` — ${others} other ${others === 1 ? "analysis is" : "analyses are"} running too` : ""}. You'll be told the moment it's ready.
        </p>
      </div>
      <p class="text-center text-xs text-slate-400 mt-4">You can switch tabs, reload, or open another company — the analysis keeps running and this page will catch up.</p>
    </div>`;
  qs("#load-back").addEventListener("click", () => goLanding());
  qs("#load-new").addEventListener("click", () => { goLanding(); const el = qs("#company-search"); if (el) { el.focus(); el.select(); } });
  qs("#load-stop").addEventListener("click", () => forgetRun(slug));
  paintRunScreen(); renderIcons(); paintRuns(true);
}

function stepRow(s) {
  return `<li data-stage="${s.key}" class="flex items-center gap-3 text-sm text-slate-400">
    <span class="stage-dot inline-flex items-center justify-center w-5 h-5 rounded-full ring-1 ring-slate-200 text-slate-300 shrink-0"><i data-lucide="circle" class="w-2.5 h-2.5"></i></span>
    <span class="stage-text">${escapeHtml(s.label)}</span>
  </li>`;
}

/** Repaint the full-screen progress card from its run record (bar + label + stage checklist). */
function paintRunScreen() {
  const root = qs("#run-progress");
  if (!root) return;
  const run = runs.get(root.dataset.run);
  if (!run) return;
  const info = stageInfo(run.stageKey);
  const p = Math.round(run.displayPct);
  const bar = qs("#load-bar"), pct = qs("#load-pct"), label = qs("#load-label");
  if (bar) bar.style.width = `${p}%`;
  if (pct) pct.textContent = `${p}%`;
  if (label) label.textContent = info.label;
  if (root.dataset.stageIdx === String(info.index)) return; // the checklist only changes on a stage change
  root.dataset.stageIdx = String(info.index);
  qsa("#load-steps [data-stage]").forEach((li) => {
    const idx = STAGES.findIndex((s) => s.key === li.dataset.stage);
    const dot = li.querySelector(".stage-dot");
    if (idx < info.index) { li.className = "flex items-center gap-3 text-sm text-slate-600"; dot.className = "stage-dot inline-flex items-center justify-center w-5 h-5 rounded-full bg-emerald-500 text-white shrink-0"; dot.innerHTML = `<i data-lucide="check" class="w-3 h-3"></i>`; }
    else if (idx === info.index) { li.className = "flex items-center gap-3 text-sm text-slate-800 font-medium stage-active"; dot.className = "stage-dot inline-flex items-center justify-center w-5 h-5 rounded-full brand-bg text-white shrink-0"; dot.innerHTML = `<i data-lucide="loader" class="w-3 h-3"></i>`; }
    else { li.className = "flex items-center gap-3 text-sm text-slate-400"; dot.className = "stage-dot inline-flex items-center justify-center w-5 h-5 rounded-full ring-1 ring-slate-200 text-slate-300 shrink-0"; dot.innerHTML = `<i data-lucide="circle" class="w-2.5 h-2.5"></i>`; }
  });
  renderIcons();
}

// ── the run dock + the landing "In progress" strip ─────────────────────────────
// Two views of the same registry: a floating dock (on the progress + report screens) and an inline
// strip on the landing screen, so a background run is always one click away wherever you are.
// Structure is rebuilt only when the SET of runs or their statuses change; the 700 ms creep just
// nudges the bars — so the dock never flickers and never steals a click mid-animation.
let dockCollapsed = false;
let dockSig = null, stripSig = null;

function rowsSignature(list) { return list.map((r) => `${r.slug}:${r.status}`).join("|"); }

function paintRuns(structural = false) {
  paintDock(structural);
  paintStrip(structural);
  paintRunScreen();
}

function paintDock(structural) {
  const dock = qs("#run-dock");
  if (!dock) return;
  // On the landing screen the inline strip already lists everything — don't double up.
  const onLanding = screens.landing && screens.landing.classList.contains("active");
  const list = onLanding ? [] : liveRuns().filter((r) => r.slug !== viewing);
  if (!list.length) { dock.classList.add("hidden"); dock.innerHTML = ""; dockSig = null; return; }
  const sig = `${rowsSignature(list)}#${dockCollapsed ? "c" : "o"}`;
  if (structural || sig !== dockSig) {
    dockSig = sig;
    dock.classList.remove("hidden");
    dock.innerHTML = dockHtml(list);
    renderIcons();
  }
  updateRunProgress(dock, list);
}

function paintStrip(structural) {
  const strip = qs("#running-strip");
  if (!strip) return;
  const list = liveRuns();
  if (!list.length) { strip.classList.add("hidden"); strip.innerHTML = ""; stripSig = null; return; }
  const sig = rowsSignature(list);
  if (structural || sig !== stripSig) {
    stripSig = sig;
    strip.classList.remove("hidden");
    const active = list.filter((r) => r.status === "queued" || r.status === "running").length;
    strip.innerHTML = `
      <div class="card overflow-hidden">
        <div class="flex items-center justify-between gap-3 px-4 py-2.5">
          <h2 class="font-display text-sm font-bold text-slate-800 flex items-center gap-2">
            ${active ? `<span class="spinner spinner-sm"></span>` : `<i data-lucide="check-circle-2" class="w-4 h-4 text-emerald-500"></i>`}
            ${active ? `${active} ${active === 1 ? "analysis" : "analyses"} running` : "Finished analyses"}
          </h2>
          <span class="text-[11px] text-slate-400">Keeps running while you browse</span>
        </div>
        <ul class="border-t border-slate-100">${list.map(runRowHtml).join("")}</ul>
      </div>`;
    renderIcons();
  }
  updateRunProgress(strip, list);
}

function dockHtml(list) {
  const active = list.filter((r) => r.status === "queued" || r.status === "running").length;
  return `
    <div class="card shadow-lg overflow-hidden">
      <div class="flex items-center justify-between gap-2 px-3.5 py-2.5">
        <span class="flex items-center gap-2 min-w-0 text-sm font-semibold text-slate-700">
          ${active ? `<span class="spinner spinner-sm shrink-0"></span>` : `<i data-lucide="check-circle-2" class="w-4 h-4 text-emerald-500 shrink-0"></i>`}
          <span class="truncate">${active ? `${active} ${active === 1 ? "analysis" : "analyses"} running` : "Ready to open"}</span>
        </span>
        <button id="dock-toggle" type="button" aria-label="${dockCollapsed ? "Expand" : "Collapse"}" class="text-slate-400 hover:text-slate-600 shrink-0">
          <i data-lucide="${dockCollapsed ? "chevron-up" : "chevron-down"}" class="w-4 h-4"></i>
        </button>
      </div>
      ${dockCollapsed ? "" : `<ul class="border-t border-slate-100 max-h-[45vh] overflow-auto">${list.map(runRowHtml).join("")}</ul>`}
    </div>`;
}

function runRowHtml(run) {
  const slug = escapeHtml(run.slug);
  const live = run.status === "queued" || run.status === "running";
  const meta = run.status === "done" ? `<span class="text-emerald-600 font-medium">Report ready</span>`
    : run.status === "error" ? `<span class="text-rose-600 font-medium">Couldn't complete</span>`
    : escapeHtml(stageInfo(run.stageKey).label);
  return `
    <li class="px-3.5 py-2.5 border-t border-slate-100 first:border-t-0">
      <div class="flex items-start gap-2">
        <button type="button" data-run-open="${slug}" class="min-w-0 flex-1 text-left group">
          <span class="block truncate text-sm font-medium text-slate-800 group-hover:text-slate-900">${escapeHtml(run.name)}</span>
          <span class="block truncate text-xs text-slate-400 mt-0.5" data-run-label="${slug}">${meta}</span>
        </button>
        ${live ? `<span class="font-mono text-[11px] text-slate-400 mt-0.5 shrink-0" data-run-pct="${slug}">${Math.round(run.displayPct)}%</span>` : ""}
        <button type="button" data-run-dismiss="${slug}" aria-label="Stop watching ${escapeHtml(run.name)}" class="text-slate-300 hover:text-slate-500 shrink-0 mt-0.5"><i data-lucide="x" class="w-3.5 h-3.5"></i></button>
      </div>
      ${live
        ? `<div class="progress-track thin mt-2"><div class="progress-fill" data-run-bar="${slug}" style="width:${Math.round(run.displayPct)}%"></div></div>`
        : `<div class="mt-1.5"><button type="button" data-run-open="${slug}" class="text-xs font-semibold ${run.status === "done" ? "text-[#7d5f16]" : "text-rose-600"} hover:underline">${run.status === "done" ? "Open report" : "See what happened"}</button></div>`}
    </li>`;
}

function updateRunProgress(root, list) {
  for (const run of list) {
    if (run.status !== "queued" && run.status !== "running") continue;
    const p = Math.round(run.displayPct);
    const bar = root.querySelector(`[data-run-bar="${run.slug}"]`); if (bar) bar.style.width = `${p}%`;
    const pct = root.querySelector(`[data-run-pct="${run.slug}"]`); if (pct) pct.textContent = `${p}%`;
    const label = root.querySelector(`[data-run-label="${run.slug}"]`); if (label) label.textContent = stageInfo(run.stageKey).label;
  }
}

/** One delegated click handler per container — survives every innerHTML rebuild inside it. */
function wireRunList(root) {
  if (!root) return;
  root.addEventListener("click", (e) => {
    const toggle = e.target.closest("#dock-toggle");
    if (toggle) { dockCollapsed = !dockCollapsed; paintRuns(true); return; }
    const open = e.target.closest("[data-run-open]");
    if (open) { openRun(open.dataset.runOpen); return; }
    const dismiss = e.target.closest("[data-run-dismiss]");
    if (dismiss) forgetRun(dismiss.dataset.runDismiss);
  });
}

// ══════════════════════════════════════════════════════════════════════════════
// SCREEN 3 · REPORT
// ══════════════════════════════════════════════════════════════════════════════
function mountReport(report, meta, partial = false) {
  viewing = null;
  showScreen("report");
  history.replaceState({ screen: "report", slug: report?.meta?.slug }, "", `#/report/${report?.meta?.slug || meta.ticker || ""}`);
  const gen = report?.meta?.generated_at ? `Generated ${relativeTime(report.meta.generated_at)}` : "Live report";
  const sections = reportSections(report); // includes "Earnings" only when the report has that block
  const nav = sections.map((s) => `<a href="#${s.id}" data-nav="${s.id}" class="whitespace-nowrap text-sm font-medium pb-2 px-1">${escapeHtml(s.label)}</a>`).join("");
  // Best-effort partial: some fields were unavailable for this company and were left blank. Say so
  // honestly rather than passing off gaps as data — the report itself shows "—" / "n.m." inline.
  const partialNote = partial
    ? `<div class="fade-in mb-6 rounded-2xl bg-amber-50 ring-1 ring-inset ring-amber-200 px-4 py-3 flex items-start gap-2.5 text-sm text-amber-800">
         <i data-lucide="info" class="w-4 h-4 mt-0.5 shrink-0"></i>
         <span>Some data wasn't available for this company and has been left blank (shown as &ldquo;—&rdquo; or &ldquo;n.m.&rdquo;). The rest of the analysis is complete.</span>
       </div>`
    : "";
  screens.report.innerHTML = `
    <div class="fade-in py-8">
      <div class="flex flex-wrap items-center justify-between gap-3 mb-4">
        <button id="back-btn" type="button" class="inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-800"><i data-lucide="arrow-left" class="w-4 h-4"></i>Library</button>
        <div class="flex flex-wrap items-center justify-end gap-2">
          <span class="text-xs text-slate-400 mr-1">${gen}</span>
          <button id="export-pdf" type="button" class="inline-flex items-center gap-1.5 rounded-full ring-1 ring-inset ring-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50"><i data-lucide="file-text" class="w-3.5 h-3.5"></i>Export PDF</button>
          <button id="export-xlsx" type="button" class="inline-flex items-center gap-1.5 rounded-full ring-1 ring-inset ring-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50"><i data-lucide="table" class="w-3.5 h-3.5"></i>Export Excel</button>
          <button id="regen-btn" type="button" class="inline-flex items-center gap-1.5 rounded-full ring-1 ring-inset ring-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-500 hover:bg-slate-50"><i data-lucide="refresh-cw" class="w-3.5 h-3.5"></i>Regenerate</button>
        </div>
      </div>
      <div class="sticky top-14 z-20 -mx-6 px-6 py-1.5 bg-[#f4f2ec]/85 backdrop-blur border-b border-slate-200 mb-6">
        <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
          <nav class="report-nav flex flex-wrap items-center gap-x-4 gap-y-1 flex-1 min-w-0 py-0.5">${nav}</nav>
          <div id="rsearch-wrap" class="relative shrink-0 ml-auto">
            <i data-lucide="search" class="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400"></i>
            <input id="rsearch-input" type="text" autocomplete="off" role="combobox" aria-expanded="false" aria-controls="rsearch-results" aria-autocomplete="list"
              placeholder="Search this report"
              class="w-44 sm:w-52 rounded-full bg-white ring-1 ring-slate-200 focus:ring-2 focus:ring-champagne-500/50 outline-none pl-8 pr-7 py-1.5 text-xs text-slate-700 placeholder:text-slate-400" />
            <button id="rsearch-clear" type="button" aria-label="Clear search" class="hidden absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"><i data-lucide="x" class="w-3.5 h-3.5"></i></button>
            <ul id="rsearch-results" role="listbox" class="hidden absolute right-0 z-50 mt-2 w-[22rem] max-w-[82vw] max-h-[70vh] overflow-auto rounded-2xl bg-white p-1.5 shadow-2xl ring-1 ring-slate-200/70"></ul>
          </div>
        </div>
      </div>
      ${partialNote}
      <div id="report-body">${renderReport(report)}</div>
    </div>`;
  hydrateModel(report, qs("#report-body"));
  hydrateProvenance(qs("#report-body"));
  qs("#back-btn").addEventListener("click", () => goLanding());
  qs("#regen-btn").addEventListener("click", () => startAnalyze({ name: report?.meta?.company || meta.name, ticker: report?.meta?.ticker || meta.ticker }, true));
  wireExport("#export-pdf", "Preparing PDF…", () => exportPdf(report), "Couldn't build the PDF — check your connection and try again.");
  wireExport("#export-xlsx", "Preparing Excel…", () => exportExcel(report), "Couldn't build the workbook — check your connection and try again.");
  qsa(".report-nav a").forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); const el = qs(`#${a.dataset.nav}`); if (el) el.scrollIntoView({ behavior: "smooth", block: "start" }); }));
  wireScrollSpy(sections);
  wireReportSearch(report);
  renderIcons();
  paintRuns(true); // the dock follows you into the report — other runs stay one click away
}

function wireScrollSpy(sections) {
  const links = new Map(qsa(".report-nav a").map((a) => [a.dataset.nav, a]));
  const setActive = (id) => links.forEach((a, key) => a.classList.toggle("active", key === id));
  const targets = sections.map((s) => qs(`#${s.id}`)).filter(Boolean);
  if (!("IntersectionObserver" in window) || !targets.length) return;
  const obs = new IntersectionObserver((entries) => {
    const visible = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
    if (visible[0]) setActive(visible[0].target.id);
  }, { rootMargin: "-45% 0px -50% 0px", threshold: 0 });
  targets.forEach((el) => obs.observe(el));
}

// ── in-report keyword search ─────────────────────────────────────────────────
// A "search this report" combobox in the sticky section nav: type a keyword → a live dropdown of
// matching lines (from the pure buildReportSearchIndex/searchReportIndex in report.js) → click / Enter
// to jump to that section and flash-highlight the match. Fully guarded; degrades to a no-op if a
// report has no searchable text. Mirrors the landing type-ahead's keyboard model.
const rsearch = { open: false, items: [], active: -1 };
let rEls = {};
let reportIndex = [];
let rOutside = null; // the current outside-click handler (removed on each re-mount to avoid leaks)

function wireReportSearch(report) {
  reportIndex = buildReportSearchIndex(report);
  rEls = { wrap: qs("#rsearch-wrap"), input: qs("#rsearch-input"), results: qs("#rsearch-results"), clear: qs("#rsearch-clear") };
  if (!rEls.input) return;
  rsearch.open = false; rsearch.items = []; rsearch.active = -1;
  clearReportHit();
  rEls.input.addEventListener("input", () => { show(rEls.clear, rEls.input.value.length > 0); runReportSearch(rEls.input.value); });
  rEls.input.addEventListener("focus", () => { if (rEls.input.value.trim()) runReportSearch(rEls.input.value); });
  rEls.input.addEventListener("keydown", onReportSearchKey);
  rEls.results.addEventListener("click", (e) => { const it = e.target.closest(".typeahead-item"); if (it) jumpToReportHit(Number(it.dataset.index)); });
  rEls.results.addEventListener("mouseover", (e) => { const it = e.target.closest(".typeahead-item"); if (it) { rsearch.active = Number(it.dataset.index); paintReportActive(); } });
  rEls.clear.addEventListener("click", clearReportSearch);
  if (rOutside) document.removeEventListener("click", rOutside);
  rOutside = (e) => { if (rEls.results && !rEls.results.contains(e.target) && e.target !== rEls.input) closeReportList(); };
  document.addEventListener("click", rOutside);
}

const runReportSearch = debounce((raw) => {
  const q = raw.trim();
  if (q.length < 2) { closeReportList(); return; }
  rsearch.items = searchReportIndex(reportIndex, q, 10);
  rsearch.active = rsearch.items.length ? 0 : -1;
  renderReportResults(q);
}, 120);

function renderReportResults(q) {
  rsearch.open = true;
  rEls.input.setAttribute("aria-expanded", "true");
  if (!rsearch.items.length) {
    rEls.results.innerHTML = `<li class="px-3 py-3 text-sm text-slate-500 flex items-center gap-2"><i data-lucide="search-x" class="w-4 h-4 text-slate-400"></i>No matches in this report for “${escapeHtml(q)}”.</li>`;
  } else {
    rEls.results.innerHTML = rsearch.items.map((it, i) => `
      <li role="option" data-index="${i}" aria-selected="false" class="typeahead-item cursor-pointer rounded-xl px-3 py-2 flex items-start justify-between gap-3">
        <span class="min-w-0 text-sm text-slate-700 leading-snug">${highlightMatch(it.snippet, q)}</span>
        <span class="shrink-0 text-[10px] uppercase tracking-wide text-slate-400 whitespace-nowrap mt-0.5">${escapeHtml(it.section)} · ${escapeHtml(it.kind)}</span>
      </li>`).join("");
  }
  rEls.results.classList.remove("hidden");
  paintReportActive(); renderIcons();
}
function paintReportActive() { qsa(".typeahead-item", rEls.results).forEach((r) => { const on = Number(r.dataset.index) === rsearch.active; r.setAttribute("aria-selected", on ? "true" : "false"); if (on) r.scrollIntoView({ block: "nearest" }); }); }
function closeReportList() { rsearch.open = false; rsearch.active = -1; if (rEls.results) { rEls.results.classList.add("hidden"); rEls.results.innerHTML = ""; } if (rEls.input) rEls.input.setAttribute("aria-expanded", "false"); }
function clearReportSearch() { if (!rEls.input) return; rEls.input.value = ""; show(rEls.clear, false); rEls.input.focus(); closeReportList(); clearReportHit(); }
function onReportSearchKey(e) {
  if (!rsearch.open && e.key === "ArrowDown") { runReportSearch(rEls.input.value); e.preventDefault(); return; }
  if (e.key === "ArrowDown") { e.preventDefault(); if (rsearch.items.length) { rsearch.active = clamp(rsearch.active + 1, 0, rsearch.items.length - 1); paintReportActive(); } }
  else if (e.key === "ArrowUp") { e.preventDefault(); if (rsearch.items.length) { rsearch.active = clamp(rsearch.active - 1, 0, rsearch.items.length - 1); paintReportActive(); } }
  else if (e.key === "Enter") { e.preventDefault(); if (rsearch.open && rsearch.active >= 0) jumpToReportHit(rsearch.active); }
  else if (e.key === "Escape") { closeReportList(); rEls.input.blur(); }
}

function jumpToReportHit(i) {
  const it = rsearch.items[i]; if (!it) return;
  const val = rEls.input.value;
  closeReportList();
  const sec = qs(`#${it.id}`);
  if (!sec) return;
  const mark = highlightInSection(sec, val);
  (mark || sec).scrollIntoView({ behavior: "smooth", block: mark ? "center" : "start" });
}

// ── flash-highlight the matched text inside a section (a champagne <mark>, auto-cleared) ──
let reportHit = null; // the current <mark>, so it can be unwrapped before the next search / clear
let reportHitTimer = null;
function clearReportHit() {
  clearTimeout(reportHitTimer);
  if (reportHit && reportHit.parentNode) {
    const parent = reportHit.parentNode;
    parent.replaceChild(document.createTextNode(reportHit.textContent), reportHit);
    parent.normalize();
  }
  reportHit = null;
}
function highlightInSection(sec, query) {
  clearReportHit();
  const q = (query || "").trim().toLowerCase();
  if (!q || !sec) return null;
  const walker = document.createTreeWalker(sec, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue || !node.nodeValue.toLowerCase().includes(q)) return NodeFilter.FILTER_REJECT;
      const p = node.parentNode;
      if (!p) return NodeFilter.FILTER_REJECT;
      // don't highlight inside the editable model inputs, scripts, or an existing mark
      if (/^(INPUT|TEXTAREA|SCRIPT|STYLE|MARK)$/.test(p.nodeName)) return NodeFilter.FILTER_REJECT;
      if (p.closest && p.closest("input,textarea,select")) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const node = walker.nextNode();
  if (!node) return null;
  const idx = node.nodeValue.toLowerCase().indexOf(q);
  const range = document.createRange();
  range.setStart(node, idx);
  range.setEnd(node, idx + q.length);
  const mark = document.createElement("mark");
  mark.className = "report-hit";
  try { range.surroundContents(mark); } catch { return null; }
  reportHit = mark;
  reportHitTimer = setTimeout(clearReportHit, 4500); // fades the highlight after a few seconds
  return mark;
}

// ── export buttons (client-side PDF / Excel from the open report) ──
// Loads the CDN lib on first click, shows a busy label, and surfaces a clean toast on failure
// (Excel silently falls back to CSV inside exportExcel; PDF has no fallback, so we catch + toast).
function wireExport(sel, busyLabel, run, errMsg) {
  const btn = qs(sel);
  if (!btn) return;
  const original = btn.innerHTML;
  btn.addEventListener("click", async () => {
    if (btn.disabled) return;
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner" style="width:.9rem;height:.9rem"></span>${escapeHtml(busyLabel)}`;
    try {
      const res = await run();
      if (res && res.fallback) toast("ExcelJS unavailable — exported a CSV instead.", false);
      else toast("Download ready.", false);
    } catch (err) {
      toast(errMsg, true);
    } finally {
      btn.disabled = false;
      btn.innerHTML = original;
      renderIcons();
    }
  });
}

let toastTimer = null;
/** A toast, optionally with one action (used to open a run that finished while you were elsewhere). */
function toast(message, isError, action = null) {
  let el = qs("#toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "toast";
    document.body.appendChild(el);
  }
  el.className = `fixed left-1/2 bottom-6 -translate-x-1/2 z-50 flex items-center gap-3 rounded-full px-4 py-2 text-sm font-medium shadow-lg ring-1 transition-opacity duration-300 max-w-[calc(100vw-2rem)] ${isError ? "bg-rose-50 text-rose-700 ring-rose-200" : "bg-white text-slate-700 ring-slate-200"}`;
  el.innerHTML = `<span class="truncate">${escapeHtml(message)}</span>${action ? `<button type="button" id="toast-action" class="shrink-0 font-semibold text-[#7d5f16] hover:underline">${escapeHtml(action.label)}</button>` : ""}`;
  if (action) qs("#toast-action").addEventListener("click", () => { el.style.opacity = "0"; action.onClick(); });
  el.style.opacity = "1";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.style.opacity = "0"; }, action ? 8000 : 3200);
}

// ── shared UI bits ──
function loadingCardHtml(label) {
  return `<div class="fade-in max-w-2xl mx-auto py-16"><div class="card p-8 flex items-center gap-3"><span class="spinner"></span><span class="text-slate-600 font-medium">${label}</span></div></div>`;
}
function errorCardHtml(name, message, onRetry, onBack) {
  const id = `err-${Math.abs((name || "").length + (message || "").length)}`;
  queueMicrotask(() => {
    const r = qs("#retry-btn"); if (r && onRetry) r.addEventListener("click", () => onRetry());
    const b = qs("#error-back"); if (b && onBack) b.addEventListener("click", () => onBack());
  });
  return `
    <div class="fade-in max-w-2xl mx-auto py-14" id="${id}">
      <div class="card p-8 text-center border border-rose-100">
        <i data-lucide="alert-triangle" class="w-8 h-8 mx-auto text-rose-400 mb-3"></i>
        <h3 class="font-display font-bold text-lg text-slate-800 mb-1">Couldn't complete the analysis</h3>
        <p class="text-sm text-slate-500 mb-1">${escapeHtml(name || "")}</p>
        <p class="text-sm text-slate-500 max-w-md mx-auto">${escapeHtml(message || "Something went wrong.")}</p>
        <div class="mt-6 flex items-center justify-center gap-3">
          <button id="retry-btn" type="button" class="btn-primary font-semibold px-5 py-2.5 inline-flex items-center gap-2"><i data-lucide="rotate-ccw" class="w-4 h-4"></i>Try again</button>
          <button id="error-back" type="button" class="rounded-full ring-1 ring-inset ring-slate-200 text-slate-600 px-5 py-2.5 text-sm font-semibold hover:bg-slate-50">Back to library</button>
        </div>
      </div>
    </div>`;
}

// ══════════════════════════════════════════════════════════════════════════════
// BOOT
// ══════════════════════════════════════════════════════════════════════════════
/** Re-adopt every run that was still in flight when the page was last closed, then tick them once. */
async function resumeRuns() {
  const stored = pruneRuns(loadRuns());
  saveRuns(stored); // write the pruned registry straight back — resolved/stale records are gone for good
  for (const rec of stored) {
    trackRun({ slug: rec.slug, name: rec.company || rec.slug, ticker: rec.ticker },
      { startedAt: rec.startedAt || Date.now(), status: rec.status, stage: rec.stage });
  }
  if (stored.length) await pollRuns(); // one immediate tick: a run that finished while away resolves now
}

async function init() {
  cacheScreens();
  renderLanding();
  wireRunList(qs("#run-dock"));
  qs("#brand-home").addEventListener("click", () => goLanding());
  api.universe().then((u) => { state.universe = Array.isArray(u) ? u : []; }).catch(() => {});
  // Re-poll every live run when the tab comes back to the foreground, so a backgrounded tab
  // (where timers are throttled) catches up immediately instead of on its next slow tick.
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") pollRuns(); });
  // Parse any deep-link (#/report/<slug> or #/loading/<slug>) up front, before resuming runs.
  const deepLinkSlug = parseReportHash(location.hash);
  const watchingSlug = parseLoadingHash(location.hash);
  await resumeRuns();
  // The URL wins: a progress link re-opens that run (if we still track it), a report link opens the
  // report. Otherwise land on the library — every live run is visible in the "In progress" strip.
  if (watchingSlug && runs.has(watchingSlug)) { openRun(watchingSlug, false); return; }
  if (deepLinkSlug) { openReportFromHash(deepLinkSlug); return; }
  showScreen("landing");
  paintRuns(true);
}
document.addEventListener("DOMContentLoaded", init);
