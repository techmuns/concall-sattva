// consensus.test.mjs — offline unit tests for the pure consensus helpers (no network, no deps).
// Run: node pipeline/test/consensus.test.mjs
// The web fetch + LLM call live in research-concall.mjs; here we only test the query builder, the
// prompt builder, and assembleConsensus (normalisation), which are pure.

import { assembleConsensus, buildConsensusMessages, consensusQueries, CONSENSUS_JSON_SCHEMA } from "../lib/consensus.mjs";

let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS" : "FAIL") + " — " + m); if (!c) fails++; };
const noThrow = (fn, m) => { try { fn(); ok(true, m); } catch (e) { ok(false, `${m} (threw: ${e.message})`); } };

// ── consensusQueries ──
ok(consensusQueries("Navin Fluorine", "Q4FY26").length >= 1, "queries: at least one targeted query");
ok(consensusQueries("Navin Fluorine", "Q4FY26").every((q) => /Navin Fluorine/.test(q) && /Q4FY26/.test(q)), "queries: carry company + quarter");
noThrow(() => consensusQueries(null, null), "queries: null args → no throw");

// ── CONSENSUS_JSON_SCHEMA (strict) ──
ok(CONSENSUS_JSON_SCHEMA.additionalProperties === false && CONSENSUS_JSON_SCHEMA.required.length === 4, "schema: strict + 4 required fields");

// ── buildConsensusMessages ──
{
  const msgs = buildConsensusMessages({ meta: { company: "Acme", ticker: "ACME", quarter: "Q1FY27" } }, { context: "Analysts expected revenue ~700 cr and PAT ~90 cr." });
  ok(msgs.length === 2 && msgs[0].role === "system" && msgs[1].role === "user", "messages: system + user roles");
  ok(msgs[1].content.includes("WEB FINDINGS") && msgs[1].content.includes("Acme") && msgs[1].content.includes("Q1FY27"), "messages: user carries the web findings + identity");
  ok(/INR CRORE/i.test(msgs[0].content) && /ONLY/i.test(msgs[0].content), "messages: system demands INR crore + grounded-only extraction");
}
ok(buildConsensusMessages({ meta: {} }, {})[1].content.includes("no web findings"), "messages: empty web context → explicit 'no findings' cue");
noThrow(() => buildConsensusMessages({}, null), "messages: bare report + null web → no throw");

// ── assembleConsensus ──
ok(JSON.stringify(assembleConsensus({ found: true, revenue_est: 695, pat_est: 94, source_url: "https://moneycontrol.com/x" })) === JSON.stringify({ revenue_est: 695, pat_est: 94, source: "Web", source_url: "https://moneycontrol.com/x" }), "assemble: found + numbers → normalised shape (source 'Web')");
ok(assembleConsensus({ found: false, revenue_est: null, pat_est: null, source_url: null }) === null, "assemble: found=false → null");
ok(assembleConsensus({ found: true, revenue_est: null, pat_est: null, source_url: "https://x" }) === null, "assemble: found but no usable numbers → null");
ok(assembleConsensus({ found: true, revenue_est: 700, pat_est: null, source_url: "not-a-url" }).source_url === null, "assemble: non-http source_url dropped to null");
ok(assembleConsensus({ found: true, revenue_est: null, pat_est: 90, source_url: null }).pat_est === 90, "assemble: a single estimate is enough");
ok(assembleConsensus(null) === null && assembleConsensus(undefined) === null, "assemble: null / undefined → null");
ok(assembleConsensus({ found: true, revenue_est: "oops", pat_est: {}, source_url: 5 }) === null, "assemble: non-numeric estimates → null");
noThrow(() => assembleConsensus({ found: true, revenue_est: "oops", pat_est: {}, source_url: 5 }), "assemble: malformed fields → no throw");

console.log(fails === 0 ? "\nCONSENSUS (helpers) OFFLINE TESTS OK" : `\n${fails} FAILURE(S)`);
process.exit(fails ? 1 : 0);
