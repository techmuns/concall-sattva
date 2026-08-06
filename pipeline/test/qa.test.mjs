// qa.test.mjs — offline unit tests for the pure analyst-Q&A helpers (no network, no deps, no LLM).
// Run: node pipeline/test/qa.test.mjs
// The web/LLM call lives in extract-concall.mjs; here we test assembleQa (normalisation), the schema
// shape, and the prompt builder — all pure.

import { assembleQa, buildQaMessages, QA_JSON_SCHEMA, QA_TONES } from "../lib/qa.mjs";

let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS" : "FAIL") + " — " + m); if (!c) fails++; };
const noThrow = (fn, m) => { try { fn(); ok(true, m); } catch (e) { ok(false, `${m} (threw: ${e.message})`); } };

// ── schema + vocab shape ──
ok(QA_JSON_SCHEMA.additionalProperties === false && QA_JSON_SCHEMA.required[0] === "qa", "schema strict; top-level requires qa");
ok(QA_TONES.length === 4 && QA_TONES.includes("Confident") && QA_TONES.includes("Evasive"), "4 tone values incl. Confident + Evasive");
{
  const item = QA_JSON_SCHEMA.properties.qa.items;
  ok(item.additionalProperties === false && item.required.length === 8, "item strict; 8 required fields");
  ok(JSON.stringify(item.properties.tone.enum) === JSON.stringify([...QA_TONES, null]), "tone enum allows the 4 values or null");
  ok(JSON.stringify(item.properties.question.type) === JSON.stringify("string") && JSON.stringify(item.properties.analyst.type) === JSON.stringify(["string", "null"]), "question is a required string; analyst is nullable");
}

// ── a valid exchange normalises through ──
{
  const out = assembleQa({ qa: [
    { analyst: "Rohit Nagraj", firm: "Centrum", question: "Ramp timeline?", topic: "cGMP-4", responder: "MD & CEO", response: "H2FY27 start.", tone: "Confident", quote: "Commercial supply from H2FY27." },
  ] });
  ok(out.length === 1, "valid exchange kept");
  ok(out[0].analyst === "Rohit Nagraj" && out[0].firm === "Centrum" && out[0].responder === "MD & CEO", "attribution carried");
  ok(out[0].question === "Ramp timeline?" && out[0].response === "H2FY27 start." && out[0].topic === "cGMP-4", "question/response/topic carried");
  ok(out[0].tone === "Confident" && out[0].quote === "Commercial supply from H2FY27.", "tone + quote carried");
  ok(Object.keys(out[0]).length === 8, "exactly the 8 fields (no stray keys)");
}

// ── drops items missing a question OR a response (a half-captured exchange is useless) ──
{
  const out = assembleQa({ qa: [
    { analyst: "A", firm: "F", question: "", topic: null, responder: "CFO", response: "Answer.", tone: null, quote: null },       // no question
    { analyst: "A", firm: "F", question: "   ", topic: null, responder: "CFO", response: "Answer.", tone: null, quote: null },    // blank question
    { analyst: "A", firm: "F", question: "Q?", topic: null, responder: "CFO", response: "", tone: null, quote: null },            // no response
    { analyst: "A", firm: "F", question: "Q?", topic: null, responder: "CFO", response: "   ", tone: null, quote: null },         // blank response
    { question: "Q only", response: "" },
    null, 42, "nope",
  ] });
  ok(out.length === 0, "drops exchanges missing question/response and non-object items");
}

// ── a valid pair with everything soft missing still survives (only question+response are mandatory) ──
{
  const out = assembleQa({ qa: [{ question: "Q?", response: "A." }] });
  ok(out.length === 1, "question+response alone is enough");
  ok(out[0].analyst === null && out[0].firm === null && out[0].topic === null && out[0].responder === null, "missing soft attribution → null");
  ok(out[0].tone === null && out[0].quote === null, "missing tone/quote → null");
}

// ── tone enum is filtered: unknown / non-string tone → null; each valid tone survives ──
{
  ok(assembleQa({ qa: [{ question: "Q?", response: "A.", tone: "Angry" }] })[0].tone === null, "unknown tone → null");
  ok(assembleQa({ qa: [{ question: "Q?", response: "A.", tone: 7 }] })[0].tone === null, "non-string tone → null");
  for (const t of QA_TONES) ok(assembleQa({ qa: [{ question: "Q?", response: "A.", tone: t }] })[0].tone === t, `valid tone "${t}" survives`);
}

// ── soft-field normalisation: blank strings → null, non-strings → null ──
{
  const out = assembleQa({ qa: [{ analyst: "  ", firm: 5, question: "Q?", topic: "", responder: null, response: "A.", tone: "Neutral", quote: "   " }] });
  ok(out[0].analyst === null && out[0].firm === null && out[0].topic === null && out[0].responder === null, "blank/non-string attribution → null");
  ok(out[0].quote === null, "blank quote → null");
  ok(out[0].question === "Q?" && out[0].response === "A." && out[0].tone === "Neutral", "trimmed question/response + valid tone kept");
}

// ── trims surrounding whitespace on the mandatory fields ──
ok(assembleQa({ qa: [{ question: "  Padded question?  ", response: "  Padded answer.  " }] })[0].question === "Padded question?", "question is trimmed");

// ── empty / malformed input → [], never throws ──
noThrow(() => assembleQa(null), "null → no throw");
noThrow(() => assembleQa(undefined), "undefined → no throw");
noThrow(() => assembleQa({ qa: "nope" }), "non-array qa → no throw");
noThrow(() => assembleQa({}), "no qa key → no throw");
ok(assembleQa(null).length === 0 && assembleQa({}).length === 0 && assembleQa({ qa: "x" }).length === 0, "no usable input → []");

// ── prompt builder ──
{
  const msgs = buildQaMessages({ meta: { company: "Acme", ticker: "ACME", quarter: "Q1FY27" } }, "transcript text here");
  ok(msgs.length === 2 && /Q&A|who said what/i.test(msgs[0].content), "messages: system asks for the analyst Q&A");
  ok(msgs[0].content.includes("TRANSCRIPT ONLY"), "messages: system grounds strictly in the transcript");
  ok(QA_TONES.every((t) => msgs[0].content.includes(t)), "messages: system lists the tone vocabulary");
  ok(msgs[1].content.includes("Acme") && msgs[1].content.includes("transcript text here"), "messages: user carries identity + source text");
}
ok(buildQaMessages({ meta: {} }, "")[1].content.includes("empty qa array"), "messages: empty transcript prompts an empty array");
noThrow(() => buildQaMessages({}, null), "messages: bare report + null text → no throw");

console.log(fails === 0 ? "\nQ&A (assembleQa) OFFLINE TESTS OK" : `\n${fails} FAILURE(S)`);
process.exit(fails ? 1 : 0);
