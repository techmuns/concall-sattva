// consensus.mjs — best-effort analyst-consensus estimates for the Earnings Hub (Step 8, isolated).
//
// A small, self-contained web extraction that is deliberately SEPARATE from the risk/thesis path in
// research-concall.mjs so it can never regress it: its own targeted queries, its own tiny schema, its
// own assemble. research-concall runs it AFTER the risk/thesis work and stashes the result on the
// report as `report._consensus` (a `_`-prefixed staging field stripped at finalize). If no web
// provider or no clean numbers, it yields null and the Earnings Hub simply shows "—". Never throws.

/** Strict JSON schema for the estimate extraction (OpenAI json_schema strict; Bedrock prompt-driven).
 *  Estimates are asked for in INR crore; `found` gates whether any usable number was located. */
export const CONSENSUS_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["revenue_est", "pat_est", "found", "source_url"],
  properties: {
    revenue_est: { type: ["number", "null"], description: "Street/consensus REVENUE estimate for the quarter, in INR crore. null if not found." },
    pat_est: { type: ["number", "null"], description: "Street/consensus PAT (net profit) estimate for the quarter, in INR crore. null if not found." },
    found: { type: "boolean", description: "true only if the web findings actually contain a consensus estimate for this quarter." },
    source_url: { type: ["string", "null"], description: "The single most relevant source URL for the estimate, or null." },
  },
};

/** 1–2 targeted queries for the reported quarter's street estimates. */
export function consensusQueries(company, quarter) {
  const c = company || "the company";
  const q = quarter || "latest quarter";
  return [
    `${c} ${q} results vs estimates analysts expected revenue net profit`,
    `${c} ${q} consensus estimate revenue PAT preview brokerage`,
  ];
}

/** Prompt for the estimate extraction — grounded ONLY in the provided web context. */
export function buildConsensusMessages(report, web) {
  const m = report.meta || {};
  const system = [
    `You extract the STREET / ANALYST CONSENSUS estimates for one Indian listed company's LATEST reported quarter, using the provided web findings ONLY. Return ONLY JSON matching the schema.`,
    ``,
    `RULES`,
    `- Use ONLY the WEB FINDINGS below. Do NOT use prior knowledge and do NOT invent numbers.`,
    `- Report the consensus/street ESTIMATE (what analysts EXPECTED for the quarter), NOT the actual reported number.`,
    `- Express BOTH estimates in INR CRORE (₹ crore). Convert if a source quotes other units: 1 bn = 100 cr, 1 mn = 0.1 cr, 100 lakh = 1 cr. Revenue = net sales / total income; PAT = net profit / profit after tax.`,
    `- If the findings do NOT contain a clear consensus estimate for THIS quarter, set found=false and both estimates null. Never guess.`,
    `- source_url: the single most relevant URL the estimate came from (from the findings), or null.`,
  ].join("\n");
  const user = [
    `COMPANY: ${m.company || "?"} (${m.ticker || "?"})   QUARTER: ${m.quarter || "?"}`,
    ``,
    `=== WEB FINDINGS (your ONLY source for the estimates) ===`,
    web && web.context ? web.context : "(no web findings returned — set found=false and both estimates null)",
  ].join("\n");
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

/**
 * Normalise the LLM output into the staging shape { revenue_est, pat_est, source, source_url }, or
 * null when nothing usable was found. Pure; never throws. Estimates are kept only if finite; the
 * whole thing collapses to null if neither estimate survives. source is always "Web" (web-grounded).
 */
export function assembleConsensus(llm) {
  if (!llm || llm.found !== true) return null;
  const fin = (v) => (typeof v === "number" && isFinite(v) ? v : null);
  const revenue_est = fin(llm.revenue_est);
  const pat_est = fin(llm.pat_est);
  if (revenue_est == null && pat_est == null) return null; // no usable numbers → no consensus
  const source_url = typeof llm.source_url === "string" && /^https?:\/\//i.test(llm.source_url) ? llm.source_url : null;
  return { revenue_est, pat_est, source: "Web", source_url };
}
