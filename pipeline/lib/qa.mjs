// qa.mjs — best-effort analyst-Q&A / "who said what" extraction (isolated, transcript-only).
//
// A self-contained LLM extraction kept SEPARATE from the main extract call (assembleReport) so it can
// never regress it — its own strict schema, its own prompt, and a pure assembleQa() that drops
// malformed exchanges and normalises the tone enum. extract-concall.mjs runs it AFTER assembleReport,
// grounded ONLY in the concall TRANSCRIPT (there is no analyst Q&A in a PPT, so it is skipped on a
// PPT-only run → qa stays []). On any failure → [] and the run continues. This closes the document's
// R2 (speaker attribution, management questions, source quotations) and F2.04 ("who said what").

/** How the management responder came across on that exchange. */
export const QA_TONES = ["Confident", "Neutral", "Defensive", "Evasive"];

const strObj = (props, required) => ({ type: "object", additionalProperties: false, required, properties: props });
const arr = (items) => ({ type: "array", items });

/** Strict JSON schema for the extraction (OpenAI json_schema strict; Bedrock prompt-driven). Every
 *  field is required; the soft ones are nullable via a type array. `tone` allows the enum values or null. */
export const QA_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["qa"],
  properties: {
    qa: arr(strObj(
      {
        analyst: { type: ["string", "null"] },
        firm: { type: ["string", "null"] },
        question: { type: "string" },
        topic: { type: ["string", "null"] },
        responder: { type: ["string", "null"] },
        response: { type: "string" },
        tone: { type: ["string", "null"], enum: [...QA_TONES, null] },
        quote: { type: ["string", "null"] },
      },
      ["analyst", "firm", "question", "topic", "responder", "response", "tone", "quote"]
    )),
  },
};

/** Prompt for the Q&A extraction — grounded ONLY in the provided concall transcript. */
export function buildQaMessages(bundle, transcriptText) {
  const m = bundle.meta || {};
  const system = [
    `You extract the ANALYST Q&A ("who said what") for ${m.company || "the company"} (${m.ticker || "?"}), quarter ${m.quarter || "?"}, from the concall TRANSCRIPT ONLY. Return ONLY JSON matching the schema.`,
    ``,
    `RULES`,
    `- One entry per distinct analyst QUESTION → management ANSWER exchange in the Q&A portion of the call. Cover the substantive exchanges; skip pure pleasantries and the operator's logistics.`,
    `- Ground EVERY field in the transcript. Do NOT invent. If there is no analyst Q&A, return an EMPTY array.`,
    `- analyst: the questioner's name if stated, else null. firm: their brokerage/institution if stated, else null.`,
    `- question: a concise paraphrase of what the analyst asked. topic: a 2-4 word tag (e.g. "Margins", "Capex", "Demand outlook"), or null.`,
    `- responder: the management member or role who answered (e.g. "CFO", "MD & CEO", a named person), or null if unclear.`,
    `- response: a concise PARAPHRASE of the answer in your own words.`,
    `- tone: how the responder came across on THIS exchange — one of ${QA_TONES.join(", ")} — or null if you cannot tell.`,
    `- quote: the EXACT verbatim sentence from the exchange backing it (copied word-for-word so it is Ctrl+F-able), or null. (The quote is machine-checked against the transcript; a paraphrase will be dropped.)`,
  ].join("\n");
  const user = [
    `COMPANY: ${m.company || "?"} (${m.ticker || "?"})   QUARTER: ${m.quarter || "?"}`,
    ``,
    `=== CONCALL TRANSCRIPT (your ONLY source) ===`,
    transcriptText && transcriptText.trim() ? transcriptText : "(none — return an empty qa array)",
  ].join("\n");
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

/**
 * Normalise the LLM output into schema-valid Q&A exchange objects. Pure; never throws. Drops any item
 * without BOTH a non-empty question AND a non-empty response (a half-captured exchange is useless);
 * keeps `tone` only when it is a known QA_TONES value (else null); coerces the soft attribution fields
 * (analyst / firm / topic / responder) and a missing/blank quote to null. `[]` on empty input.
 */
export function assembleQa(llm) {
  const items = llm && Array.isArray(llm.qa) ? llm.qa : [];
  const out = [];
  const clean = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
  for (const it of items) {
    if (!it || typeof it !== "object") continue;
    const question = clean(it.question);
    const response = clean(it.response);
    if (!question || !response) continue; // must have both a question and an answer
    out.push({
      analyst: clean(it.analyst),
      firm: clean(it.firm),
      question,
      topic: clean(it.topic),
      responder: clean(it.responder),
      response,
      tone: QA_TONES.includes(it.tone) ? it.tone : null, // unknown/absent enum → null (never guess)
      quote: clean(it.quote),
    });
  }
  return out;
}
