#!/usr/bin/env node
// extract-prior.mjs — AUTO previous-quarter baseline for call-over-call (runs right after Step 7).
//
// The client should NOT have to analyse the previous quarter by hand for the "Call vs Last Call"
// comparison to appear. fetch-company already downloaded the previous quarter's concall (it is listed
// on the same Screener page) to pipeline/out/<slug>/prev-{transcript,ppt}.txt and recorded bundle.prior.
// This step runs ONE lean extraction on those documents to capture the prior quarter's guidance +
// themes, and writes pipeline/out/<slug>/prior-report.json — the lean "prior report" finalize diffs
// the current quarter against. It is intentionally cheap: just the Section-C extraction, no catalysts,
// Q&A, research, model or key_takeaways.
//
// BEST-EFFORT BY DESIGN: any problem (no prior concall, gated out, LLM failure) → no prior-report.json
// and exit 0. The main analysis never depends on this; the comparison just won't show on this run.
//
// GATED: if a genuine full prior report for a DIFFERENT quarter is already on record in KV (2nd
// analysis onward), we skip the LLM call — finalize prefers that richer prior anyway.
//
//   node pipeline/extract-prior.mjs "Navin Fluorine"   (needs the LLM key; CF_* only for the gate)

import { readFile, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { callLLMStructured, llmApiKey, llmModel, LLM_LABEL } from "./lib/llm.mjs";
import { EXTRACTION_JSON_SCHEMA } from "./lib/extract-schema.mjs";
import { buildMessages } from "./lib/extract-assemble.mjs";
import { buildPriorReport, choosePrior } from "./lib/priorquarter.mjs";
import { kvGet, kvConfigured } from "./lib/kv.mjs";
import { findOutDir } from "./lib/out.mjs";
import { log } from "./lib/util.mjs";

const OUT_ROOT = fileURLToPath(new URL("./out/", import.meta.url));
const LLM_MODEL = llmModel();
const MIN_DOC_CHARS = 500; // below this the "document" is almost certainly a fetch failure

/** Read + parse a KV report key; null on absent/error (never throws). */
async function readKvReport(key) {
  try { const raw = await kvGet(key); return raw ? JSON.parse(raw) : null; } catch { return null; }
}

/** True when a genuine full prior for a DIFFERENT quarter is already on record → skip the auto baseline. */
async function realPriorOnRecord(slug, curQ) {
  if (!kvConfigured()) return false;
  const [kvCurrent, kvPrev] = await Promise.all([readKvReport(`report:${slug}`), readKvReport(`report-prev:${slug}`)]);
  return !!choosePrior({ kvCurrent, kvPrev, local: null, curQ });
}

async function main() {
  const arg = (process.argv[2] || process.env.COMPANY || "").trim();
  log.step(`Munshot extract-prior (auto call-over-call baseline) — model ${LLM_MODEL}`);

  const found = await findOutDir(OUT_ROOT, arg);
  if (!found) { log.info(`no bundle in pipeline/out/${arg ? ` for "${arg}"` : ""} — nothing to baseline`); return; }
  const { dir, slug, bundle } = found;

  const prior = bundle.prior;
  if (!prior || !prior.quarter) { log.info("no previous-quarter concall on record for this company — skipping baseline (comparison will populate from the next quarter)."); return; }
  const curQ = bundle.meta?.quarter || null;

  // ── gate: a genuine prior full-report already on record → finalize will prefer it; don't spend an LLM call ──
  if (await realPriorOnRecord(slug, curQ)) { log.ok(`a full prior report is already on record for ${slug} — skipping the auto baseline (the richer prior will be used).`); return; }

  const apiKey = llmApiKey();
  if (!apiKey) { log.warn("LLM key missing — cannot build the auto prior baseline (skipping, non-fatal)."); return; }

  // ── read the previously-fetched prior-quarter documents ──
  const transcript = (await readFile(join(dir, "prev-transcript.txt"), "utf8").catch(() => "")).trim();
  const pptText = (await readFile(join(dir, "prev-ppt.txt"), "utf8").catch(() => "")).trim();
  const hasTranscript = !!prior.transcript_available && transcript.length > MIN_DOC_CHARS;
  const pptOnly = !hasTranscript;
  if (pptOnly && pptText.length <= MIN_DOC_CHARS) { log.warn(`prior-quarter documents unreadable (transcript ${transcript.length}c / ppt ${pptText.length}c) — skipping baseline.`); return; }
  log.ok(`prior quarter ${prior.quarter}: transcript ${transcript.length}c · ppt ${pptText.length}c (${pptOnly ? "PPT-only" : "transcript"})`);

  // ── one lean extraction, scoped to the PRIOR quarter (reuses the exact Step-7 prompt for consistency) ──
  const priorBundle = {
    meta: {
      company: bundle.meta?.company, ticker: bundle.meta?.ticker, slug,
      quarter: prior.quarter, sector: bundle.meta?.sector, sub_sector: bundle.meta?.sub_sector,
      transcript_available: !pptOnly,
    },
    sources: prior.sources || {},
    inputs: {},
  };
  let llm;
  try {
    log.step(`Calling ${LLM_LABEL} (structured outputs) for the prior-quarter guidance + themes…`);
    ({ data: llm } = await callLLMStructured({ apiKey, model: LLM_MODEL, messages: buildMessages(priorBundle, pptOnly ? "" : transcript, pptText, { pptOnly }), schema: EXTRACTION_JSON_SCHEMA, schemaName: "concall_extract" }));
  } catch (e) {
    log.warn(`prior-quarter extraction failed (non-fatal): ${e.message} — no baseline this run.`);
    return;
  }

  const priorReport = buildPriorReport({
    meta: priorBundle.meta,
    quarter: prior.quarter,
    sources: prior.sources || {},
    transcript_available: !pptOnly,
    concall: llm.concall || {},
    generated_at: new Date().toISOString(),
  });

  await writeFile(join(dir, "prior-report.json"), JSON.stringify(priorReport, null, 2));
  log.step(`Wrote ${join("pipeline/out", slug, "prior-report.json")} — ${priorReport.concall.guidance.length} guidance · ${priorReport.concall.themes.length} themes (baseline for call-over-call)`);
}

if (process.argv[1]) {
  try {
    if (realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
      // Best-effort by design: an unhandled error here must NEVER fail the main analysis.
      main().catch((e) => { log.warn(`extract-prior skipped (non-fatal): ${e.stack || e.message}`); });
    }
  } catch { /* not the entry module */ }
}
