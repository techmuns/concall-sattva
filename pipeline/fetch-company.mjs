#!/usr/bin/env node
// fetch-company.mjs — STEP 6: real data pipeline, part 1 (NO LLM).
//
// Given a company name or ticker, resolve it on Screener, pull the financial snapshot +
// FY26 actuals, find the latest concall transcript + investor PPT, fetch & extract their text,
// and write a raw data bundle whose numbers map cleanly onto report.schema.json's
// meta.inputs / meta.sources / financials.rows[fy26a]. Every value carries its provenance.
//
// Runs two ways:
//   node pipeline/fetch-company.mjs "Navin Fluorine"
//   via .github/workflows/fetch-company.yml (owner clicks Run workflow with the 4 secrets)
//
// Secrets (env): SCREENER_EMAIL, SCREENER_PASSWORD, FIRECRAWL_API_KEY, SCRAPEDO_API_KEY.
// Degrades gracefully on any missing cred/field — reports what failed and why; never fabricates.

import { mkdir, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import * as cheerio from "cheerio";
import { resolveCompany, parseCompanyPage, parseQuarterly } from "./lib/screener.mjs";
import { fetchDoc, UA, shouldDegradeToPpt } from "./lib/fetchers.mjs";
import { extractPdfText } from "./lib/pdf.mjs";
import { parseYahooChart, postResultReturnPct } from "./lib/returns.mjs";
import { pickPriorEntry } from "./lib/priorquarter.mjs";
import { selfCheck } from "./lib/selfcheck.mjs";
import { kvPut, kvConfigured } from "./lib/kv.mjs";
import { log, slugify, round, quarterFromDate, quarterFromTitle, expectedQuarter, resolveQuarter } from "./lib/util.mjs";

/** Best-effort progress ping to KV (Step 11 loading screen). No-op without SLUG/creds; never throws. */
async function kvProgress(stage) {
  const slug = process.env.SLUG;
  if (!slug || !kvConfigured()) return;
  try { await kvPut(`status:${slug}`, JSON.stringify({ state: "running", stage, updated_at: new Date().toISOString() })); } catch { /* cosmetic */ }
}

const OUT_ROOT = new URL("./out/", import.meta.url).pathname;
const TRANSCRIPT_MIN_CHARS = 2000; // below this a "transcript" is almost certainly a fetch failure

async function main() {
  const query = (process.argv[2] || process.env.COMPANY || "Navin Fluorine").trim();
  const fetched_at = new Date().toISOString();
  const env = {
    email: process.env.SCREENER_EMAIL,
    password: process.env.SCREENER_PASSWORD,
    firecrawlKey: process.env.FIRECRAWL_API_KEY,
    scrapedoKey: process.env.SCRAPEDO_API_KEY,
  };

  log.step(`Munshot fetch-company — "${query}"  (${fetched_at})`);
  for (const [k, v] of Object.entries({ SCREENER_EMAIL: env.email, SCREENER_PASSWORD: env.password, FIRECRAWL_API_KEY: env.firecrawlKey, SCRAPEDO_API_KEY: env.scrapedoKey })) {
    log.info(`${k}: ${v ? "set" : "MISSING"}`);
  }

  const diagnostics = { notes: [], attempts: {} };
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  // ignoreHTTPSErrors: many SME/small-cap company sites host their transcript/deck PDFs behind a
  // broken or incomplete TLS cert chain ("unable to verify the first certificate"). We're only
  // downloading a PUBLIC document (no credentials sent to these hosts), so proceed past cert errors
  // rather than lose the transcript. Screener itself is fetched over a valid cert regardless.
  const context = await browser.newContext({ userAgent: UA, ignoreHTTPSErrors: true });
  const page = await context.newPage();

  // context.request shares cookies with the browser context (login + NSE warm-up carry over).
  const getText = async (url, headers = {}) => {
    const res = await context.request.get(url, { headers: { "User-Agent": UA, ...headers }, timeout: 45000 });
    if (!res.ok()) throw new Error(`HTTP ${res.status()}`);
    return res.text();
  };
  const directGet = async (url, headers = {}) => {
    const res = await context.request.get(url, { headers, timeout: 45000, maxRedirects: 5 });
    return Buffer.from(await res.body());
  };

  let bundle = null;
  try {
    // ── Screener login (best-effort; unlocks nothing critical but reduces rate-limiting) ──
    if (env.email && env.password) {
      try {
        await page.goto("https://www.screener.in/login/", { waitUntil: "domcontentloaded", timeout: 30000 });
        await page.fill('input[name="username"]', env.email);
        await page.fill('input[name="password"]', env.password);
        await Promise.all([page.click('button[type="submit"]'), page.waitForLoadState("networkidle", { timeout: 20000 }).catch(() => {})]);
        log.ok("Screener login submitted");
      } catch (e) {
        log.warn(`Screener login failed (continuing anonymously): ${e.message}`);
        diagnostics.notes.push(`screener login: ${e.message}`);
      }
    } else {
      log.warn("no Screener creds — continuing anonymously (public data only)");
    }

    // ── 1. Resolve ──
    log.step("1. Resolve company on Screener");
    const resolved = await resolveCompany(query, getText);
    if (!resolved.ok) throw new Error(`could not resolve "${query}": ${resolved.note}`);
    log.ok(`${resolved.name} (${resolved.ticker}) → ${resolved.screener_url}`);
    const slug = slugify(resolved.ticker || resolved.name);

    // ── 2–4. Load the company page and parse snapshot / FY26 / concalls ──
    log.step("2–4. Parse company page (snapshot, FY26 actuals, concalls)");
    let html = "";
    try {
      await page.goto(resolved.screener_url, { waitUntil: "domcontentloaded", timeout: 45000 });
      // Screener lazy-loads the peers comparison table when it scrolls into view — nudge THAT section
      // in (not just the page bottom) and wait for the peers table specifically (waiting for any
      // data-table resolves instantly on the P&L table and never actually waits). Best-effort.
      try {
        await page.evaluate(() => document.querySelector("#peers")?.scrollIntoView());
        await page.waitForSelector("#peers table tbody tr", { timeout: 10000 });
      } catch { diagnostics.notes.push("peers table not confirmed loaded (lazy/absent) — valuation context may be partial"); }
      html = await page.content();
    } catch (e) {
      diagnostics.notes.push(`company page load: ${e.message}`);
      log.warn(`page.goto failed (${e.message}); trying request fetch`);
      html = await getText(resolved.screener_url).catch(() => "");
    }
    const parsed = parseCompanyPage(html);
    diagnostics.notes.push(...parsed.notes);
    const inp = parsed.inputs;
    log.info(`CMP ₹${inp.cmp ?? "—"} · mktcap ₹${inp.market_cap_cr ?? "—"}cr · shares ${round(inp.shares_out_cr, 2) ?? "—"}cr · net debt ₹${round(inp.net_debt_cr, 0) ?? "—"}cr`);
    log.info(`FY26A: revenue ₹${parsed.fy26a.revenue ?? "—"}cr · EBITDA ₹${parsed.fy26a.ebitda ?? "—"}cr · PAT ₹${parsed.fy26a.pat ?? "—"}cr`);

    // ── quarter identification (never silently substitute an older quarter / annual report) ──
    const latest = parsed.concalls.entries[0] || null;
    const parsedQ = latest ? quarterFromTitle(latest.title) || quarterFromDate({ y: latest.y, m: latest.m }).quarter || null : null;
    const expQ = expectedQuarter(fetched_at);
    // Always analyse the quarter parsed from the ACTUAL latest concall on Screener; expQ (a date-based
    // guess) is only the fallback when nothing parsed. A concall newer than the date heuristic (company
    // reported early) is still "confirmed" — only a missing parse or a stale (older) quarter is not.
    // meta.quarter is required to match ^Q[1-4]FY[0-9]{2}$ and is never null (resolveQuarter guarantees it).
    const { quarter, confirmed: quarter_confirmed, note: quarterNote } = resolveQuarter(parsedQ, expQ);
    if (latest) log.ok(`latest concall: ${latest.date || "?"} → ${parsedQ || "?"} (expected ${expQ}) · confirmed=${quarter_confirmed}`);
    if (quarterNote) diagnostics.notes.push(quarterNote);
    if (!latest) diagnostics.notes.push("no concall entry found — quarter unconfirmed");

    // ── quarterly earnings numbers (reported quarter + the year-ago quarter) → report.earnings ──
    // Parse Screener's #quarters table for the resolved quarter. Defensive: any miss is null + a note,
    // never fatal (a company with no quarterly data still yields a full report, earnings just blank).
    const quarterly = parseQuarterly(cheerio.load(html || ""), quarter);
    diagnostics.notes.push(...quarterly.notes.map((n) => `quarterly: ${n}`));
    log.info(`Quarterly ${quarterly.reported.column_label || "?"}: revenue ₹${quarterly.reported.revenue ?? "—"}cr · PAT ₹${quarterly.reported.pat ?? "—"}cr  (YoY vs ${quarterly.year_ago.column_label || "—"})`);

    // ── post-result share-price return (best-effort; Yahoo chart) → report.earnings.post_result_return_pct ──
    // From the close on/after the result date to the latest close. This host may be blocked by the
    // environment proxy — on ANY non-200/parse/timeout it returns null and the run continues.
    const post_result_return_pct = await fetchPostResultReturn(resolved.ticker, latest?.date, diagnostics);
    log.info(`Post-result return: ${post_result_return_pct == null ? "—" : `${post_result_return_pct}%`}`);

    const transcript_available = !!latest?.transcript;
    if (latest && !latest.transcript && latest.ppt) diagnostics.notes.push("PPT-only: latest concall has a PPT but no transcript");

    // ── 5. Fetch + extract transcript / PPT text ──
    await kvProgress("transcript"); // loading screen: "Pulling the latest earnings call & deck…"
    log.step("5. Fetch + extract documents");
    let nseWarmed = false;
    const warmNse = async () => {
      if (nseWarmed) return;
      try { await page.goto("https://www.nseindia.com/", { waitUntil: "domcontentloaded", timeout: 20000 }); nseWarmed = true; log.info("NSE cookies warmed"); }
      catch (e) { diagnostics.notes.push(`NSE warm-up failed: ${e.message}`); }
    };

    async function grab(kind, url) {
      if (!url) return null;
      if (/nseindia\.com/i.test(url)) await warmNse();
      const res = await fetchDoc(url, { directGet, firecrawlKey: env.firecrawlKey, scrapedoKey: env.scrapedoKey });
      diagnostics.attempts[kind] = res.attempts;
      let text = res.text || null;
      if (!text && res.bytes) {
        try { text = await extractPdfText(res.bytes); }
        catch (e) { diagnostics.attempts[kind].push(`pdf extract: ${e.message}`); }
      }
      if (text) {
        const file = `${kind}.txt`;
        log.ok(`${kind}: ${text.length} chars via ${res.via}`);
        return { url, chars: text.length, via: res.via, file, text };
      }
      log.warn(`${kind}: no text — ${res.attempts.join(" | ")}`);
      return { url, chars: 0, via: null, file: null, text: null };
    }

    const transcript = await grab("transcript", latest?.transcript);
    const ppt = await grab("ppt", latest?.ppt);

    // ── prior-quarter concall (AUTO call-over-call baseline) ──
    // The previous quarter's concall is listed on the SAME Screener page. Fetch it too (best-effort) so
    // extract-prior can build a comparison baseline and the "Call vs Last Call" section appears on the
    // FIRST analysis — the client never analyses the prior quarter by hand. Any failure → no baseline,
    // main run unaffected.
    let prior = null;
    const priorText = { transcript: null, ppt: null };
    try {
      const pick = pickPriorEntry(parsed.concalls.entries, quarter);
      if (pick) {
        log.step(`5b. Previous-quarter concall (${pick.quarter}) — call-over-call baseline`);
        const prevTranscript = await grab("prev-transcript", pick.entry.transcript);
        const prevPpt = await grab("prev-ppt", pick.entry.ppt);
        priorText.transcript = prevTranscript?.text || null;
        priorText.ppt = prevPpt?.text || null;
        let prevTranscriptAvailable = !!pick.entry.transcript;
        if (prevTranscriptAvailable && shouldDegradeToPpt(prevTranscript?.text?.trim().length, prevPpt?.text?.trim().length)) {
          prevTranscriptAvailable = false;
          diagnostics.notes.push(`prior-quarter PPT-only fallback (${pick.quarter}): transcript unavailable, using its PPT for the baseline.`);
        }
        prior = {
          quarter: pick.quarter,
          transcript_available: prevTranscriptAvailable,
          sources: { transcript_url: pick.entry.transcript || null, ppt_url: pick.entry.ppt || null, concall_date: pick.entry.date || null },
          documents: {
            transcript: prevTranscript?.text ? { url: prevTranscript.url, chars: prevTranscript.chars, via: prevTranscript.via, file: prevTranscript.file } : null,
            ppt: prevPpt?.text ? { url: prevPpt.url, chars: prevPpt.chars, via: prevPpt.via, file: prevPpt.file } : null,
          },
        };
        log.ok(`prior baseline ${pick.quarter}: transcript ${priorText.transcript?.length || 0}c · ppt ${priorText.ppt?.length || 0}c`);
      } else {
        diagnostics.notes.push("no previous-quarter concall found — call-over-call baseline unavailable this run");
      }
    } catch (e) {
      diagnostics.notes.push(`prior-quarter fetch skipped (non-fatal): ${e.message}`);
    }

    // Degrade to PPT-only rather than HARD-FAIL: Screener listed a transcript but its download failed
    // (broken cert / timeout / blocked host) and we DID get a usable deck. The client still gets a
    // report (Section C derived from the PPT) instead of the scary error screen.
    let effectiveTranscriptAvailable = transcript_available;
    if (transcript_available && shouldDegradeToPpt(transcript?.text?.trim().length, ppt?.text?.trim().length)) {
      effectiveTranscriptAvailable = false;
      diagnostics.notes.push(`PPT-only fallback: the transcript (${latest?.transcript}) could not be fetched [${(diagnostics.attempts.transcript || []).join(" | ")}] — using the investor PPT for Section C.`);
      log.warn("transcript fetch failed but a usable PPT is present — degrading to PPT-only (no hard fail)");
    }

    // ── 6. Assemble the bundle with provenance ──
    const src = resolved.screener_url;
    const prov = (source, note) => ({ source, fetched_at, ...(note ? { note } : {}) });
    bundle = {
      ok: false, // set by the self-check below
      query,
      fetched_at,
      meta: {
        company: parsed.name || resolved.name,
        ticker: resolved.ticker,
        slug,
        sector: parsed.sector,
        sub_sector: parsed.sub_sector,
        is_financial: parsed.is_financial, // lender (bank/NBFC): no EBITDA/OPM → non-fatal in selfCheck
        screener_url: src,
        quarter,
        quarter_confirmed,
        expected_quarter: expQ,
        transcript_available: effectiveTranscriptAvailable,
      },
      // → report.schema.json meta.inputs
      inputs: {
        cmp: inp.cmp,
        cmp_date: fetched_at.slice(0, 10),
        shares_out_cr: round(inp.shares_out_cr, 4),
        market_cap_cr: round(inp.market_cap_cr, 0),
        net_debt_cr: round(inp.net_debt_cr, 0),
      },
      // → financials.rows[*].fy26a
      fy26a: {
        revenue: round(parsed.fy26a.revenue, 0),
        ebitda: round(parsed.fy26a.ebitda, 0),
        ebitda_margin_pct: round(parsed.fy26a.ebitda_margin_pct, 1),
        pat: round(parsed.fy26a.pat, 0),
        net_margin_pct: round(parsed.fy26a.net_margin_pct, 1),
        gross_margin_pct: parsed.fy26a.gross_margin_pct, // null when Screener doesn't report it
      },
      // → report.earnings (reported quarter vs the year-ago quarter; parseQuarterly on #quarters).
      // Rounded to mirror fy26a; column_label is the Screener "Mon YYYY" header actually read.
      quarterly: {
        reported: roundQuarter(quarterly.reported),
        year_ago: roundQuarter(quarterly.year_ago),
      },
      // → report.earnings.post_result_return_pct (best-effort Yahoo close-to-close; null when blocked)
      post_result_return_pct,
      // → report.schema.json meta.sources
      sources: {
        transcript_url: latest?.transcript || null,
        ppt_url: latest?.ppt || null,
        concall_date: latest?.date || null,
      },
      // Valuation context for Step 9's F sanity-check (current P/E + history/peer medians). Best-effort.
      valuation_context: parsed.valuation_context,
      provenance: {
        cmp: prov(src, "Screener top-ratio 'Current Price'; cmp_date = fetch date (live price)"),
        shares_out_cr: prov(src, "derived: market_cap_cr / cmp"),
        market_cap_cr: prov(src, "Screener top-ratio 'Market Cap'"),
        net_debt_cr: prov(src, inp.net_debt_note || "Screener balance sheet: borrowings − cash"),
        revenue: prov(src, "Screener P&L, Mar-2026 column (Sales)"),
        ebitda: prov(src, "Screener P&L, Mar-2026 column (Operating Profit; Financing Profit for lenders)"),
        ebitda_margin_pct: prov(src, "Screener P&L (OPM %; Financing Margin % for lenders)"),
        pat: prov(src, "Screener P&L (Net Profit)"),
        net_margin_pct: prov(src, "derived: PAT / revenue"),
        gross_margin_pct: prov(src, "not reported by Screener — left null"),
        transcript_url: prov(src, "Screener Documents → Concalls (latest)"),
        ppt_url: prov(src, "Screener Documents → Concalls (latest)"),
        quarterly: prov(src, `Screener Quarters table — reported '${quarterly.reported.column_label || "?"}' vs year-ago '${quarterly.year_ago.column_label || "?"}'`),
      },
      documents: {
        transcript: transcript ? { url: transcript.url, chars: transcript.chars, via: transcript.via, file: transcript.file } : null,
        ppt: ppt ? { url: ppt.url, chars: ppt.chars, via: ppt.via, file: ppt.file } : null,
      },
      // Previous-quarter concall for the AUTO call-over-call baseline (extract-prior reads this + the
      // prev-*.txt files). null when there's no earlier concall on the Screener page.
      prior,
      diagnostics,
    };

    // ── self-check (structural; the OWNER validates the numbers live) ──
    const check = selfCheck(bundle, transcript, TRANSCRIPT_MIN_CHARS);
    bundle.ok = check.ok;
    bundle.self_check = check;

    // ── write the bundle + extracted text ──
    const outDir = join(OUT_ROOT, slug);
    await mkdir(outDir, { recursive: true });
    await writeFile(join(outDir, "bundle.json"), JSON.stringify(bundle, null, 2));
    if (transcript?.text) await writeFile(join(outDir, "transcript.txt"), transcript.text);
    if (ppt?.text) await writeFile(join(outDir, "ppt.txt"), ppt.text);
    // Prior-quarter documents for the call-over-call baseline (read by extract-prior).
    if (priorText.transcript) await writeFile(join(outDir, "prev-transcript.txt"), priorText.transcript);
    if (priorText.ppt) await writeFile(join(outDir, "prev-ppt.txt"), priorText.ppt);
    // On failure, leave a SPECIFIC, human reason (kv-put error surfaces it) so the client never sees
    // the misleading "may not be resolvable on Screener" when the real cause is a blocked document.
    if (!check.ok) {
      const noDocs = !(transcript?.text) && !(ppt?.text);
      const reason = noDocs
        ? "We couldn't read this company's earnings documents — the transcript and investor deck were both unavailable or blocked at the source. Please try again shortly."
        : `We couldn't finish this analysis: ${check.critical.join("; ")}. Please try again shortly.`;
      await writeFile(join(outDir, "error.txt"), reason).catch(() => {});
    }
    log.step(`Wrote pipeline/out/${slug}/  (bundle.json${transcript?.text ? " + transcript.txt" : ""}${ppt?.text ? " + ppt.txt" : ""})`);

    printSummary(bundle);
    process.exitCode = check.ok ? 0 : 1; // red in CI on failure; artifact still uploads (if: always())
  } catch (e) {
    log.err(`fatal: ${e.stack || e.message}`);
    // Still write whatever we know, so the artifact has an evidence trail.
    try {
      const outDir = join(OUT_ROOT, slugify(query));
      await mkdir(outDir, { recursive: true });
      await writeFile(join(outDir, "bundle.json"), JSON.stringify({ ok: false, query, fetched_at, error: e.message, diagnostics }, null, 2));
    } catch { /* ignore */ }
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

/** Round a parsed quarterly column to fy26a precision (absolutes 0dp, margins 1dp), keeping the
 *  Screener column_label. round() maps null/non-finite → null, so a missing cell stays null. */
function roundQuarter(r) {
  return {
    revenue: round(r.revenue, 0),
    ebitda: round(r.ebitda, 0),
    ebitda_margin_pct: round(r.ebitda_margin_pct, 1),
    pat: round(r.pat, 0),
    net_margin_pct: round(r.net_margin_pct, 1),
    column_label: r.column_label ?? null,
  };
}

const YAHOO_TIMEOUT_MS = 8000;
/**
 * Best-effort post-result share-price return via Yahoo's free chart API. Tries <TICKER>.NS then .BO,
 * with a User-Agent and a short timeout. Returns a number (percent) or null — NEVER throws; the host
 * being blocked by the environment proxy (403 / timeout) just yields null + a diagnostics note. The
 * pure percentage math lives in lib/returns.mjs (unit-tested) — this only does the fetch.
 */
async function fetchPostResultReturn(ticker, resultDate, diagnostics) {
  if (!ticker || !resultDate) { diagnostics.notes.push(`post-result return: skipped (no ${ticker ? "result date" : "ticker"})`); return null; }
  const p1 = Math.floor(Date.parse(resultDate) / 1000);
  const p2 = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(p1) || p1 <= 0) { diagnostics.notes.push(`post-result return: unparseable result date "${resultDate}"`); return null; }
  for (const suffix of ["NS", "BO"]) {
    const sym = `${ticker}.${suffix}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), YAHOO_TIMEOUT_MS);
    try {
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?period1=${p1}&period2=${p2}&interval=1d`;
      const res = await fetch(url, { headers: { "User-Agent": UA }, signal: ctrl.signal });
      if (!res.ok) { diagnostics.notes.push(`post-result return: ${sym} HTTP ${res.status}`); continue; }
      const { timestamps, closes } = parseYahooChart(await res.json());
      const pct = postResultReturnPct(timestamps, closes, p1);
      if (pct != null) { diagnostics.notes.push(`post-result return: ${pct}% (${sym}, ${closes.length} closes since result)`); return pct; }
      diagnostics.notes.push(`post-result return: ${sym} — no usable closes`);
    } catch (e) {
      diagnostics.notes.push(`post-result return: ${sym} failed (${e.name === "AbortError" ? "timeout" : e.message})`);
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

function printSummary(b) {
  log.step("EVIDENCE SUMMARY");
  const rows = [
    ["company", `${b.meta.company} (${b.meta.ticker})`],
    ["quarter", `${b.meta.quarter || "?"}  confirmed=${b.meta.quarter_confirmed}  (expected ${b.meta.expected_quarter})`],
    ["CMP", `₹${b.inputs.cmp} (${b.inputs.cmp_date})`],
    ["market cap", `₹${b.inputs.market_cap_cr} cr`],
    ["shares out", `${b.inputs.shares_out_cr} cr`],
    ["net debt", `₹${b.inputs.net_debt_cr} cr`],
    ["FY26 revenue", `₹${b.fy26a.revenue} cr`],
    ["FY26 EBITDA", `₹${b.fy26a.ebitda} cr (OPM ${b.fy26a.ebitda_margin_pct}%)`],
    ["FY26 PAT", `₹${b.fy26a.pat} cr (NPM ${b.fy26a.net_margin_pct}%)`],
    ["Q earnings", b.quarterly ? `${b.quarterly.reported.column_label || "?"}: rev ₹${b.quarterly.reported.revenue ?? "—"}cr · PAT ₹${b.quarterly.reported.pat ?? "—"}cr (YoY vs ${b.quarterly.year_ago.column_label || "—"})` : "—"],
    ["post-result", b.post_result_return_pct == null ? "—" : `${b.post_result_return_pct}%`],
    ["concall date", b.sources.concall_date || "—"],
    ["transcript", b.documents.transcript ? `${b.documents.transcript.chars} chars via ${b.documents.transcript.via} — ${b.sources.transcript_url}` : (b.meta.transcript_available ? "FAILED to fetch" : "none (PPT-only/absent)")],
    ["ppt", b.documents.ppt ? `${b.documents.ppt.chars} chars via ${b.documents.ppt.via}` : "—"],
    ["prior concall", b.prior ? `${b.prior.quarter} — transcript ${b.prior.documents?.transcript?.chars ?? "—"}c / ppt ${b.prior.documents?.ppt?.chars ?? "—"}c (call-over-call baseline)` : "none (no earlier concall on page)"],
  ];
  for (const [k, v] of rows) console.log(`  ${k.padEnd(14)} ${v}`);
  console.log(`\n  self-check: ${b.ok ? "PASS ✓" : "FAIL ✗"}`);
  if (b.self_check?.problems?.length) b.self_check.problems.forEach((p) => console.log(`    - ${p}`));
  if (b.diagnostics.notes.length) { console.log("  notes:"); b.diagnostics.notes.forEach((n) => console.log(`    · ${n}`)); }
}

// Run only when invoked directly (so tests can import lib pieces without launching Playwright).
if (process.argv[1]) {
  try {
    if (realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();
  } catch {
    /* not the entry module */
  }
}
