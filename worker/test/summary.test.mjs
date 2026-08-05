// summary.test.mjs — offline unit tests for the Family-Office feed (no network, no deps).
// Run: node worker/test/summary.test.mjs
//
// Two layers: (1) the pure summariesFromCards(cards) selector (drop summary-less cards, newest-first,
// unwrap); (2) the GET /api/summary endpoint over a Map-backed REPORTS KV — all vs one-by-slug, the
// documented response shape, 404 for an unknown slug, CORS "*" for the cross-origin OS.

import worker, { __test } from "../index.js";

let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS" : "FAIL") + " — " + m); if (!c) fails++; };

const { summariesFromCards } = __test;

// Cards as pipeline/kv-put.mjs writes them: top-level library fields + a derived `summary`.
const cardA = { slug: "alpha", generated_at: "2026-01-01T00:00:00Z", summary: { slug: "alpha", generated_at: "2026-01-01T00:00:00Z", company: "Alpha Ltd" } };
const cardB = { slug: "bravo", generated_at: "2026-06-01T00:00:00Z", summary: { slug: "bravo", generated_at: "2026-06-01T00:00:00Z", company: "Bravo Ltd" } };
const cardLegacy = { slug: "charlie", generated_at: "2026-09-01T00:00:00Z" }; // pre-summary card — no `.summary`

// ── summariesFromCards: select + sort newest-first + unwrap ──
const out = summariesFromCards([cardA, cardB, cardLegacy]);
ok(out.length === 2, "summariesFromCards: a card with no .summary is skipped");
ok(out[0].slug === "bravo" && out[1].slug === "alpha", "summariesFromCards: newest-first by generated_at");
ok(!("summary" in out[0]) && out[0].company === "Bravo Ltd", "summariesFromCards: returns the bare summary objects (unwrapped)");
ok(summariesFromCards([]).length === 0 && summariesFromCards(null).length === 0 && summariesFromCards("nope").length === 0, "summariesFromCards: tolerant of empty / null / non-array");
ok(summariesFromCards([null, undefined, {}, { summary: null }]).length === 0, "summariesFromCards: skips null / summary-less entries");

// ── GET /api/summary over a mocked KV ──
function envWith(cards) {
  const store = new Map(cards.map((c) => [`report-meta:${c.slug}`, JSON.stringify(c)]));
  return {
    REPORTS: {
      get: async (k, opt) => { const v = store.get(k); return v == null ? null : (opt && opt.type === "json" ? JSON.parse(v) : v); },
      list: async ({ prefix = "" } = {}) => ({ keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }),
    },
  };
}
const env = envWith([cardA, cardB, cardLegacy]);
const get = (path) => worker.fetch(new Request(`https://x.dev${path}`, { method: "GET" }), env);

// all companies
{
  const res = await get("/api/summary");
  const body = await res.json();
  ok(res.status === 200 && body.ok === true && body.version === 1, "GET /api/summary: 200, ok, version 1");
  ok(body.count === 2 && Array.isArray(body.summaries) && body.summaries.length === 2, "GET /api/summary: count excludes the summary-less card");
  ok(body.summaries[0].slug === "bravo" && body.summaries[1].slug === "alpha", "GET /api/summary: summaries newest-first");
  ok(res.headers.get("Access-Control-Allow-Origin") === "*", "GET /api/summary: CORS '*' preserved for the cross-origin OS");
}

// one by slug
{
  const res = await get("/api/summary?slug=alpha");
  const body = await res.json();
  ok(res.status === 200 && body.ok === true && body.version === 1, "GET /api/summary?slug=alpha: 200, ok, version 1");
  ok(body.summary && body.summary.slug === "alpha" && !("summaries" in body) && !("count" in body), "GET /api/summary?slug=alpha: single-summary shape");
}

// unknown slug → 404
{
  const res = await get("/api/summary?slug=zulu");
  const body = await res.json();
  ok(res.status === 404 && body.ok === false && body.error === "not found", "GET /api/summary?slug=zulu: 404 not found");
}

// a card that exists but has no summary is not addressable via the feed
{
  const res = await get("/api/summary?slug=charlie");
  ok(res.status === 404, "GET /api/summary?slug=charlie: a summary-less card 404s (excluded from the feed)");
}

// no KV bound → empty feed, still the documented shape (never throws)
{
  const res = await worker.fetch(new Request("https://x.dev/api/summary", { method: "GET" }), {});
  const body = await res.json();
  ok(res.status === 200 && body.ok === true && body.version === 1 && body.count === 0 && body.summaries.length === 0, "GET /api/summary: no KV → empty feed, documented shape");
}

console.log(fails === 0 ? "\nSUMMARY FEED (/api/summary) OFFLINE TESTS OK" : `\n${fails} FAILURE(S)`);
process.exit(fails ? 1 : 0);
