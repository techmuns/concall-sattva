// catalysts.test.mjs — offline unit tests for the pure catalyst helpers (no network, no deps).
// Run: node pipeline/test/catalysts.test.mjs
// The web/LLM call lives in extract-concall.mjs; here we test assembleCatalysts (normalisation),
// the schema shape, and the prompt builder — all pure.

import { assembleCatalysts, buildCatalystMessages, CATALYSTS_JSON_SCHEMA, CATALYST_STAGES, CATALYST_CONFIDENCE } from "../lib/catalysts.mjs";
import { CONCALL_KEYWORDS } from "../lib/keywords.mjs";

let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS" : "FAIL") + " — " + m); if (!c) fails++; };
const noThrow = (fn, m) => { try { fn(); ok(true, m); } catch (e) { ok(false, `${m} (threw: ${e.message})`); } };

// ── schema + vocab shape ──
ok(CATALYSTS_JSON_SCHEMA.additionalProperties === false && CATALYST_STAGES.length === 5 && CATALYST_CONFIDENCE.length === 3, "schema strict; 5 stages + 3 confidence levels");

// ── a valid catalyst normalises + injects source ──
{
  const out = assembleCatalysts({ catalysts: [
    { catalyst: "New Dahej line", keywords_matched: ["new", "expansion"], stage: "Commissioned", confidence: "High", timing: "H2FY27", evidence: "done", quote: "The line is done." },
  ] }, { source: "Transcript" });
  ok(out.length === 1 && out[0].source === "Transcript", "valid catalyst kept; source injected");
  ok(out[0].stage === "Commissioned" && out[0].confidence === "High" && out[0].timing === "H2FY27", "enums + timing preserved");
  ok(JSON.stringify(out[0].keywords_matched) === JSON.stringify(["new", "expansion"]) && out[0].quote === "The line is done." && out[0].evidence === "done", "keywords/quote/evidence carried");
}
ok(assembleCatalysts({ catalysts: [{ catalyst: "x", keywords_matched: [], stage: "Ramping", confidence: "Low", timing: null, evidence: "e", quote: null }] }, { source: "PPT" })[0].source === "PPT", "source can be PPT (PPT-only run)");
ok(assembleCatalysts({ catalysts: [{ catalyst: "x", keywords_matched: [], stage: "Ramping", confidence: "Low", timing: null, evidence: "e", quote: null }] })[0].source === "Transcript", "source defaults to Transcript");

// ── drops malformed items: bad enums, empty/blank catalyst, non-objects ──
{
  const out = assembleCatalysts({ catalysts: [
    { catalyst: "bad stage", keywords_matched: [], stage: "Nope", confidence: "High", timing: null, evidence: "", quote: null },
    { catalyst: "bad conf", keywords_matched: [], stage: "Announced", confidence: "Sky-high", timing: null, evidence: "", quote: null },
    { catalyst: "", keywords_matched: [], stage: "Announced", confidence: "High", timing: null, evidence: "", quote: null },
    { catalyst: "   ", keywords_matched: [], stage: "Announced", confidence: "High", timing: null, evidence: "", quote: null },
    null, 42, "nope",
  ] });
  ok(out.length === 0, "drops unknown stage/confidence, empty/blank catalyst, and non-object items");
}

// ── unknown keywords_matched filtered to the CONCALL_KEYWORDS set ──
{
  const out = assembleCatalysts({ catalysts: [{ catalyst: "c", keywords_matched: ["new", "banana", "operating leverage", 7], stage: "Announced", confidence: "Medium", timing: "FY27", evidence: "e", quote: "q" }] });
  ok(JSON.stringify(out[0].keywords_matched) === JSON.stringify(["new", "operating leverage"]), "keywords_matched filtered to CONCALL_KEYWORDS (unknowns + non-strings dropped)");
  ok(out[0].keywords_matched.every((k) => CONCALL_KEYWORDS.includes(k)), "only known keywords survive");
}

// ── soft-field normalisation ──
{
  const out = assembleCatalysts({ catalysts: [{ catalyst: "c", keywords_matched: "notarray", stage: "Delivered", confidence: "Low", timing: 42, evidence: null, quote: "  " }] });
  ok(out.length === 1 && JSON.stringify(out[0].keywords_matched) === "[]", "non-array keywords_matched → []");
  ok(out[0].timing === null && out[0].evidence === "" && out[0].quote === null, "non-string timing → null; null evidence → ''; blank quote → null");
}

// ── empty / malformed input → [], never throws ──
noThrow(() => assembleCatalysts(null), "null → no throw");
noThrow(() => assembleCatalysts(undefined), "undefined → no throw");
noThrow(() => assembleCatalysts({ catalysts: "nope" }), "non-array catalysts → no throw");
ok(assembleCatalysts(null).length === 0 && assembleCatalysts({}).length === 0 && assembleCatalysts({ catalysts: "x" }).length === 0, "no usable input → []");

// ── prompt builder ──
{
  const msgs = buildCatalystMessages({ meta: { company: "Acme", ticker: "ACME", quarter: "Q1FY27" } }, "transcript text here", { pptOnly: false });
  ok(msgs.length === 2 && /CATALYSTS/i.test(msgs[0].content), "messages: system asks for catalysts");
  ok(msgs[1].content.includes("Acme") && msgs[1].content.includes("transcript text here"), "messages: user carries identity + source text");
  ok(CONCALL_KEYWORDS.every((k) => msgs[0].content.includes(k)), "messages: system lists the fixed keyword set");
}
ok(buildCatalystMessages({ meta: {} }, "", { pptOnly: true })[1].content.includes("INVESTOR PPT"), "messages: PPT-only labels the source as the PPT");
noThrow(() => buildCatalystMessages({}, null, {}), "messages: bare report + null text → no throw");

console.log(fails === 0 ? "\nCATALYSTS (assembleCatalysts) OFFLINE TESTS OK" : `\n${fails} FAILURE(S)`);
process.exit(fails ? 1 : 0);
