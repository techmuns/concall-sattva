// catalysts.mjs — best-effort catalyst extraction for the Keyword & Catalyst engine (Step 7, isolated).
//
// A self-contained LLM extraction kept SEPARATE from the main extract call (assembleReport) so it can
// never regress it — its own strict schema, its own prompt, and a pure assembleCatalysts() that drops
// malformed items and normalises enums / keywords. extract-concall.mjs runs it AFTER assembleReport,
// grounded ONLY in the concall transcript (or PPT when PPT-only). On any failure → [] and the run
// continues. Scoped to the concall documents already fetched — annual-report catalysts are a future add.

import { CONCALL_KEYWORDS } from "./keywords.mjs";

/** Where a catalyst sits in its lifecycle. */
export const CATALYST_STAGES = ["Announced", "In progress", "Commissioned", "Ramping", "Delivered"];
/** How firmly management committed to it. */
export const CATALYST_CONFIDENCE = ["High", "Medium", "Low"];

const strObj = (props, required) => ({ type: "object", additionalProperties: false, required, properties: props });
const arr = (items) => ({ type: "array", items });

/** Strict JSON schema for the extraction (OpenAI json_schema strict; Bedrock prompt-driven). `source`
 *  is NOT asked of the model — it is injected deterministically (Transcript / PPT) at assembly. */
export const CATALYSTS_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["catalysts"],
  properties: {
    catalysts: arr(strObj(
      {
        catalyst: { type: "string" },
        keywords_matched: arr({ type: "string", enum: CONCALL_KEYWORDS }),
        stage: { type: "string", enum: CATALYST_STAGES },
        confidence: { type: "string", enum: CATALYST_CONFIDENCE },
        timing: { type: ["string", "null"] },
        evidence: { type: "string" },
        quote: { type: ["string", "null"] },
      },
      ["catalyst", "keywords_matched", "stage", "confidence", "timing", "evidence", "quote"]
    )),
  },
};

/** Prompt for the catalyst extraction — grounded ONLY in the provided concall text. */
export function buildCatalystMessages(bundle, sourceText, { pptOnly = false } = {}) {
  const m = bundle.meta || {};
  const doc = pptOnly ? "investor PPT" : "concall transcript";
  const system = [
    `You extract forward-looking CATALYSTS for ${m.company || "the company"} (${m.ticker || "?"}), quarter ${m.quarter || "?"}, from the ${doc} ONLY. Return ONLY JSON matching the schema.`,
    ``,
    `RULES`,
    `- A catalyst is a SPECIFIC forward driver management discussed: a new plant / line, a capacity expansion, a new product or segment, a debt-reduction plan, a large order win, a price hike, a capability build-out, etc. NOT a generic aspiration or a backward-looking result.`,
    `- Ground EVERY catalyst in the provided text. Do NOT invent. If none are clearly discussed, return an EMPTY array.`,
    `- keywords_matched: from THIS fixed set, include ONLY the ones the catalyst genuinely relates to — ${CONCALL_KEYWORDS.join(", ")}. Use [] if none fit.`,
    `- stage: one of ${CATALYST_STAGES.join(", ")} — where it is in its lifecycle.`,
    `- confidence: ${CATALYST_CONFIDENCE.join(", ")} — High = a firm commitment/number/date; Low = vague or aspirational.`,
    `- timing: a short horizon like "H2FY26" / "FY27" / "Next 2-3 years", or null if management gave none.`,
    `- evidence: a PARAPHRASE in your own words. quote: the EXACT verbatim sentence from the text backing it (copied word-for-word so it is Ctrl+F-able), or null. (The quote is machine-checked against the source; a paraphrase will be dropped.)`,
  ].join("\n");
  const user = [
    `COMPANY: ${m.company || "?"} (${m.ticker || "?"})   QUARTER: ${m.quarter || "?"}`,
    ``,
    `=== ${pptOnly ? "INVESTOR PPT" : "CONCALL TRANSCRIPT"} (your ONLY source) ===`,
    sourceText && sourceText.trim() ? sourceText : "(none — return an empty catalysts array)",
  ].join("\n");
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

/**
 * Normalise the LLM output into schema-valid catalyst objects. Pure; never throws. Drops any item
 * without catalyst text or with an unknown stage/confidence enum; filters keywords_matched to the
 * known CONCALL_KEYWORDS; coerces a missing/blank quote to null; injects `source` (Transcript/PPT).
 */
export function assembleCatalysts(llm, { source = "Transcript" } = {}) {
  const items = llm && Array.isArray(llm.catalysts) ? llm.catalysts : [];
  const out = [];
  for (const it of items) {
    if (!it || typeof it !== "object") continue;
    const catalyst = typeof it.catalyst === "string" && it.catalyst.trim() ? it.catalyst.trim() : null;
    if (!catalyst) continue;                              // no catalyst text → useless, drop
    if (!CATALYST_STAGES.includes(it.stage)) continue;    // unknown enum → drop (can't normalise a required enum)
    if (!CATALYST_CONFIDENCE.includes(it.confidence)) continue;
    out.push({
      catalyst,
      keywords_matched: Array.isArray(it.keywords_matched) ? it.keywords_matched.filter((k) => CONCALL_KEYWORDS.includes(k)) : [],
      stage: it.stage,
      confidence: it.confidence,
      timing: typeof it.timing === "string" && it.timing.trim() ? it.timing.trim() : null,
      evidence: typeof it.evidence === "string" ? it.evidence : "",
      quote: typeof it.quote === "string" && it.quote.trim() ? it.quote.trim() : null,
      source,
    });
  }
  return out;
}
