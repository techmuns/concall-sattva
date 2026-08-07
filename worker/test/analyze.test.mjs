// analyze.test.mjs — offline unit tests for the frontend's pure Analyze helpers (no DOM, no deps).
// Run: node worker/test/analyze.test.mjs

import {
  slugify, resolveTarget, parseReportHash, parseLoadingHash, pollDecision, STAGES, CHECKLIST_STAGES, stageInfo,
  sortReports, relativeTime, serializeInflight, parseInflight,
  normaliseRun, serializeRuns, parseRuns, upsertRun, removeRun, activeRuns, pruneRuns, loadRuns, saveRuns,
  RUN_MAX_AGE_MS, MAX_PARALLEL_RUNS,
} from "../../public/js/analyze.js";

let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS" : "FAIL") + " — " + m); if (!c) fails++; };

// ── slugify (must match Worker + pipeline) ──
ok(slugify("Navin Fluorine International Ltd") === "navin-fluorine-international-ltd", "slugify: name → slug");
ok(slugify("Tata Consultancy Services (TCS)") === "tata-consultancy-services-tcs", "slugify: strips punctuation");
ok(slugify("  ") === "company", "slugify: blank → 'company' sentinel");

// ── resolveTarget: slug is derived from the TICKER when present (matches the Worker's key) ──
const picked = resolveTarget({ name: "Reliance Industries Ltd", ticker: "RELIANCE" }, "ignored");
ok(picked.slug === "reliance" && picked.ticker === "RELIANCE", "resolveTarget: slug from ticker (unique key)");
const free = resolveTarget(null, "Deepak Nitrite");
ok(free.slug === "deepak-nitrite" && free.name === "Deepak Nitrite" && free.ticker === "", "resolveTarget: free text → slugified name");
ok(resolveTarget(null, "   ") === null, "resolveTarget: empty input → null");

// ── parseReportHash: deep-link routing (open a saved report straight from #/report/<slug>) ──
ok(parseReportHash("#/report/reliance") === "reliance", "parseReportHash: #/report/<slug> → slug");
ok(parseReportHash("#/report/navin-fluorine-international-ltd/") === "navin-fluorine-international-ltd", "parseReportHash: trailing slash / extra segment ignored");
ok(parseReportHash("#/report/tcs%20ltd") === "tcs ltd", "parseReportHash: percent-decodes the slug segment");
ok(parseReportHash("#/") === null, "parseReportHash: landing hash → null (no deep-link)");
ok(parseReportHash("#/loading/reliance") === null, "parseReportHash: loading hash → null (not a report link)");
ok(parseReportHash("#/report/") === null, "parseReportHash: report path with no slug → null");
ok(parseReportHash("") === null && parseReportHash(null) === null && parseReportHash(undefined) === null, "parseReportHash: empty / nullish → null");

// ── parseLoadingHash: which run the progress screen is watching (several can be live at once) ──
ok(parseLoadingHash("#/loading/reliance") === "reliance", "parseLoadingHash: #/loading/<slug> → slug");
ok(parseLoadingHash("#/report/reliance") === null, "parseLoadingHash: report hash → null (not a progress link)");
ok(parseLoadingHash("#/") === null && parseLoadingHash("") === null, "parseLoadingHash: landing / empty → null");

// ── STAGES / progress mapping ──
ok(STAGES[0].key === "queued" && STAGES[STAGES.length - 1].key === "done", "STAGES: bookended queued → done");
ok(!CHECKLIST_STAGES.some((s) => s.key === "queued" || s.key === "done"), "CHECKLIST_STAGES: excludes the synthetic bookends");
ok(stageInfo("extract").pct === 50 && /commentary/i.test(stageInfo("extract").label), "stageInfo: extract → 50% + client label");
ok(stageInfo("nonsense").index === 0, "stageInfo: unknown stage → queued start");
ok(stageInfo("verify").index > stageInfo("extract").index, "stageInfo: index increases along the pipeline (monotonic progress)");

// ── sortReports (client mirror) ──
ok(sortReports([{ generated_at: "2026-01-01" }, { generated_at: "2026-06-01" }])[0].generated_at === "2026-06-01", "sortReports: newest first");

// ── relativeTime ──
const now = Date.parse("2026-07-09T12:00:00Z");
ok(relativeTime("2026-07-09T11:59:40Z", now) === "just now", "relativeTime: <45s → just now");
ok(relativeTime("2026-07-09T11:30:00Z", now) === "30 mins ago", "relativeTime: 30 min");
ok(relativeTime("2026-07-09T09:00:00Z", now) === "3 hours ago", "relativeTime: 3 hours");
ok(relativeTime("2026-07-06T12:00:00Z", now) === "3 days ago", "relativeTime: 3 days");
ok(relativeTime(null, now) === "recently", "relativeTime: missing → recently");

// ── resume (legacy single in-flight record — kept only so an old tab's key can be migrated) ──
const s = serializeInflight({ slug: "reliance", company: "Reliance", ticker: "RELIANCE", startedAt: 123 });
ok(parseInflight(s).slug === "reliance" && parseInflight(s).ticker === "RELIANCE", "inflight: serialize → parse round-trips");
ok(serializeInflight(null) === "" && serializeInflight({}) === "", "inflight: no slug → empty (clears)");
ok(parseInflight("") === null && parseInflight("{bad json") === null, "inflight: junk → null");

// ══════════════════════════════════════════════════════════════════════════════
// RUN REGISTRY — many companies analysed in parallel, persisted across reloads
// ══════════════════════════════════════════════════════════════════════════════
ok(MAX_PARALLEL_RUNS >= 2, "registry: more than one analysis may be in flight at once");

// normaliseRun: coerce + default, and reject anything without a slug
const n = normaliseRun({ slug: "tcs", company: "TCS Ltd", ticker: "TCS", startedAt: 5, status: "running", stage: "extract" });
ok(n.slug === "tcs" && n.status === "running" && n.stage === "extract" && n.startedAt === 5, "normaliseRun: keeps a full record");
ok(normaliseRun({ slug: "tcs" }).status === "queued" && normaliseRun({ slug: "tcs" }).stage === "queued", "normaliseRun: defaults status/stage → queued");
ok(normaliseRun({ slug: "tcs", status: "hacked" }).status === "queued", "normaliseRun: unknown status → queued");
ok(normaliseRun(null) === null && normaliseRun({ company: "no slug" }) === null, "normaliseRun: no slug → null");
ok(normaliseRun({ slug: "tcs", startedAt: "yesterday" }).startedAt === null, "normaliseRun: non-numeric startedAt → null");

// serialize → parse round-trip, with junk tolerance
const two = [{ slug: "tcs", company: "TCS", status: "running" }, { slug: "reliance", company: "Reliance", status: "queued" }];
ok(parseRuns(serializeRuns(two)).length === 2, "registry: serialize → parse round-trips every run");
ok(serializeRuns([]) === "" && serializeRuns(null) === "", "registry: empty list → '' (clears the key)");
ok(serializeRuns([{ company: "no slug" }]) === "", "registry: slug-less entries are dropped");
ok(parseRuns("{bad json").length === 0 && parseRuns("").length === 0 && parseRuns(null).length === 0, "registry: junk → [] (never throws)");
ok(parseRuns(JSON.stringify({ slug: "tcs" })).length === 1, "registry: tolerates a legacy single-object record");
ok(parseRuns(JSON.stringify([{ slug: "tcs" }, { slug: "tcs" }])).length === 1, "registry: de-dupes by slug");

// upsert / remove are pure and keyed by slug — one run per company, never a duplicate row
const one = upsertRun([], { slug: "tcs", company: "TCS", status: "queued" });
const bumped = upsertRun(one, { slug: "tcs", company: "TCS", status: "running", stage: "verify" });
ok(bumped.length === 1 && bumped[0].status === "running" && bumped[0].stage === "verify", "upsertRun: replaces by slug (no duplicate row)");
ok(upsertRun(one, { slug: "reliance" }).length === 2, "upsertRun: a different company is added alongside");
ok(one.length === 1 && one[0].status === "queued", "upsertRun: pure — the input list is untouched");
ok(removeRun(bumped, "tcs").length === 0 && removeRun(bumped, "nope").length === 1, "removeRun: drops just that slug");

// activeRuns / pruneRuns: what's still worth watching after a reload
const mixed = [
  { slug: "a", status: "running", startedAt: 1_000 },
  { slug: "b", status: "queued", startedAt: 1_000 },
  { slug: "c", status: "done", startedAt: 1_000 },
  { slug: "d", status: "error", startedAt: 1_000 },
];
ok(activeRuns(mixed).map((r) => r.slug).join(",") === "a,b", "activeRuns: queued + running only");
ok(pruneRuns(mixed, 1_000 + RUN_MAX_AGE_MS - 1).length === 2, "pruneRuns: keeps in-flight runs inside the age budget");
ok(pruneRuns(mixed, 1_000 + RUN_MAX_AGE_MS + 1).length === 0, "pruneRuns: drops runs too old to still be alive");
ok(pruneRuns([{ slug: "a", status: "running" }], 9e12).length === 1, "pruneRuns: a record with no startedAt is kept (can't age it out)");

// storage wrappers, incl. the one-way migration off the legacy `munshot:inflight` key
function memStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, v), removeItem: (k) => map.delete(k), has: (k) => map.has(k) };
}
const st = memStorage();
saveRuns([{ slug: "tcs", company: "TCS", status: "running" }, { slug: "reliance", status: "queued" }], st);
ok(loadRuns(st).length === 2, "saveRuns/loadRuns: the whole registry round-trips through storage");
saveRuns([], st);
ok(loadRuns(st).length === 0 && !st.has("munshot:runs"), "saveRuns: an empty registry removes the key");
const legacyStore = memStorage({ "munshot:inflight": serializeInflight({ slug: "swandef", company: "Swan Defence", startedAt: 7 }) });
const migrated = loadRuns(legacyStore);
ok(migrated.length === 1 && migrated[0].slug === "swandef" && migrated[0].status === "running", "loadRuns: migrates a legacy in-flight record into the registry");
ok(!legacyStore.has("munshot:inflight"), "loadRuns: the legacy key is cleared after migration (one-way)");
const bothStore = memStorage({
  "munshot:runs": serializeRuns([{ slug: "swandef", company: "Swan Defence", status: "running", stage: "model" }]),
  "munshot:inflight": serializeInflight({ slug: "swandef", company: "Swan Defence", startedAt: 7 }),
});
ok(loadRuns(bothStore)[0].stage === "model", "loadRuns: the registry wins over a stale legacy record for the same slug");
ok(loadRuns({ getItem() { throw new Error("private mode"); } }).length === 0, "loadRuns: a throwing storage → [] (never breaks boot)");

// ── pollDecision: the poll-loop state machine ──
ok(pollDecision({ status: "done", report: { meta: {} } }).action === "done", "pollDecision: done+report → done");
ok(pollDecision({ status: "done", report: { meta: {} }, partial: true }).partial === true, "pollDecision: carries partial:true through");
ok(pollDecision({ status: "done", report: { meta: {} } }).partial === false, "pollDecision: partial defaults false");
ok(pollDecision({ status: "done" }).action !== "done", "pollDecision: done WITHOUT report is not 'done'");
ok(pollDecision({ status: "queued" }).action === "wait", "pollDecision: queued → wait");
ok(pollDecision({ status: "running" }).action === "wait", "pollDecision: running → wait");
ok(pollDecision({ status: "unknown" }).action === "wait", "pollDecision: unknown → wait (tolerate KV lag)");
const err = pollDecision({ status: "error", error: "not resolvable on Screener" });
ok(err.action === "error" && /not resolvable/.test(err.message), "pollDecision: error → error + message");
ok(pollDecision({}).action === "error", "pollDecision: garbage → error (never silently waits forever)");

console.log(fails === 0 ? "\nANALYZE HELPERS (Step 10) OFFLINE TESTS OK" : `\n${fails} FAILURE(S)`);
process.exit(fails ? 1 : 0);
