# Munshot — Concall Deep Dive

A per-company **Concall Deep Dive** dashboard for **Sattva Family Office**. Search for any Indian listed
company, click **Run Analyze**, and get an analyst-grade research report on its latest quarterly
earnings call: business overview, concall breakdown, thesis vs anti-thesis, an editable financial
model, live valuation, and a Buy/Hold/Avoid-watch verdict — then export it as a branded **PDF** or
**Excel** workbook. **One run = one company.**

Static site, no build step. Vanilla JS ES modules; Tailwind, fonts and Lucide via CDN; jsPDF +
jspdf-autotable and ExcelJS loaded on demand (from unpkg) only when you export. Served by a
Cloudflare Worker that also owns the `/api/*` routes.

> **Build status: COMPLETE (Step 12 of 12).** Three-screen product · live on-demand pipeline ·
> saved-runs library · polished report · branded PDF/Excel exports. See _What's done_ below.

## The product — three screens

1. **Landing** — a premium hero (“Concall Deep Dive — Sattva Family Office”), a search box wired to the Muns
   stock-search API (India-listed companies only), and a **saved-runs library** of past analyses
   (newest first; click a card to reopen the cached report instantly, or **Re-run** to refresh).
2. **Loading** — an honest, staged progress bar in plain language (Gathering financials → Pulling
   the call → Reading commentary → Researching → Fact-checking → Modelling → Assembling). Runs are
   server-side and **survive tab-switch / reload** — the page re-attaches and catches up, or jumps
   straight to the finished report. A run that can't be resolved surfaces a clean, themed error.
   The screen is a **view of a run, never its owner**: **Back to library** leaves it running (there is
   no cancel — leaving can't kill a job), so you can queue **several companies at once**
   (up to `MAX_PARALLEL_RUNS`, currently 4 — each is an independent Action, keyed by its own slug) and
   read older reports while they cook. Every live run stays visible in the **In progress** strip on the
   landing screen and in a floating **run dock** everywhere else — with its stage, a live bar and one
   click to jump back in. A run that finishes while you're elsewhere raises a "report ready" toast and
   turns into an **Open report** row; a failed one shows why, with **Try again**. The registry is
   persisted, so a reload re-adopts every run still in flight.
3. **Report** — institutional presentation: sticky scroll-spy section nav, right-aligned tabular
   numbers, and — just below the key takeaways — a compact **At a Glance** snapshot chip row (verdict,
   result + PAT surprise, guidance raised/cut, top catalyst, and the estimated next result date) that
   mirrors the family-office OS card. Then an **Earnings** hub (latest reported quarter vs the year-ago
   quarter with colour-coded YoY, the analyst-consensus surprise, a beat/miss read, and the post-result
   share-price return), a **Keywords & Catalysts** section (Sattva's fixed keyword scan + catalysts
   extracted from the call with stage / confidence / timing), a **Q&A — Who Said What** section (the
   substantive analyst question → management answer exchanges with speaker attribution — analyst + firm,
   the responder, a tone read, and a verbatim quote), a **Call vs Last Call** section (shown from the
   **first** analysis — the pipeline auto-analyses the previous quarter's concall in the same run — a
   deterministic diff of verdict plus a **guidance tracker** that tracks every guidance figure by metric
   & period, its revision this call, and whether last call's promise was delivered), an **editable**
   financial model + live valuation, and the
   verdict. Header actions: **Export PDF**, **Export Excel**, **Regenerate**, and back-to-library — the
   PDF and Excel exports carry every section above (Earnings, Keywords & Catalysts, Q&A, Call vs Last
   Call included). Sections that post-date the template (Earnings, Keywords & Catalysts, Q&A, Call vs
   Last Call, At a Glance) are skipped cleanly on older cached / first-run reports that lack those
   fields; best-effort fields degrade to "—" when a source is unavailable.

   The **Keyword & Catalyst engine** has two parts: a DETERMINISTIC keyword scan (no LLM) over
   `CONCALL_KEYWORDS` (a single editable list in `pipeline/lib/keywords.mjs`), and a best-effort,
   ISOLATED catalyst extraction from the call. Catalysts are scoped to the concall transcript / PPT
   already fetched — **annual-report catalysts are a future add.**

   The **Q&A engine** (`pipeline/lib/qa.mjs`) is a separate best-effort, ISOLATED LLM extraction —
   modelled on the catalyst extractor and kept apart from the main extract call so it can never regress
   it. It reads the TRANSCRIPT ONLY (there is no analyst Q&A in a PPT, so it is skipped on a PPT-only
   run), pulls the substantive analyst question → management answer exchanges with speaker attribution
   (analyst + firm, the responder), a tone read, and a verbatim quote, and drops any half-captured
   exchange. `report.concall.qa` is ALWAYS attached (`[]` when there is no transcript or nothing was
   surfaced), and its quotes get the same Ctrl+F provenance check as every other quote in the report.

The client language never exposes internals (no “GitHub Actions” / “KV” / “workflow”).

## Exports (Step 12)

Both exports run **entirely in the browser** from the report currently open — no backend, no report
schema change. Libraries load on demand from **unpkg** (this network blocks jsdelivr); if a lib
fails, the export degrades gracefully.

- **Export PDF** — jsPDF + jspdf-autotable build a *packed, selectable* institutional note
  (not a screenshot): compact masthead with a brand-gradient rule + “Prepared for Sattva Family Office” + a
  colour-coded conviction snapshot, then sections **A→G** as dense tables (brand-filled headers,
  zebra tint rows, right-aligned numbers, colour-coded stance/flag/tone/source), a slim
  “Munshot × Sattva Family Office · Confidential · page X/Y · disclaimer” footer on every page, and a “Thank you —
  Munshot × Sattva Family Office” closing card. Non-Latin-1 glyphs (₹, Δ, arrows) are sanitised so the core PDF
  fonts never render tofu. If jsPDF can’t load, the button surfaces a clean error (no silent fail).
- **Export Excel** — ExcelJS builds a colour-graded, five-sheet workbook
  (**Summary · Concall · Thesis & Risks · Financials · Valuation**). Every sheet has a merged brand
  header band + sub-band (frozen), thin borders, alternating tints, brand-coloured section rows, and
  a disclaimer footer. Numbers are stored **raw** with proper formats — Rs-Cr `#,##0`, percentages
  as `0.0"%"` (stored as whole numbers, so no accidental ×100), multiples `0.0"x"` — and
  right-aligned. Conviction / stance / trigger cells are colour-filled. **CSV fallback** if ExcelJS
  won’t load.
- **Filenames:** `Munshot-ConcallDeepDive-<TICKER>-<QUARTER>.pdf` / `.xlsx`.

The pure builders live in `public/js/export.js` and are unit-tested offline (`worker/test/export.test.mjs`)
against the sample report, a PPT-only report, and a bare `{}` report — so a report missing any field
never throws.

## Architecture

```
  Browser (public/, vanilla ES modules, CDN libs)
     │  GET  /api/search?q=…       → Muns stock search (India-only), server-side token
     │  GET  /api/reports          → saved-runs library (per-slug cards)
     │  POST /api/analyze          → trigger a run
     │  GET  /api/report?slug=…    → status while running, finished report JSON on done
     │  GET  /api/universe         → local fallback company list (if Muns search is down)
     │  (Export PDF/Excel run fully client-side from the loaded report — no API)
     ▼
  Cloudflare Worker (worker/index.js)
     ├─ serves ./public via the ASSETS binding
     ├─ /api/search  →  proxies Muns (Bearer MUNS_TOKEN), filters country === "India"
     ├─ /api/reports →  REPORTS.list("report-meta:*") + reads each card, newest first
     ├─ /api/summary →  same cards, projects each card's `summary` → the Family-Office feed
     ├─ /api/report  →  reads KV; freshness cache; in-flight de-dup; done-gate vs KV lag
     └─ /api/analyze →  server-derives the slug, then workflow_dispatch (GITHUB_TOKEN)
     │
     │  POST workflow_dispatch (fetch-company.yml) {company, ticker, slug}
     ▼
  GitHub Action (.github/workflows/fetch-company.yml)  ──runs──▶  pipeline/ (Node ESM)
     │  status:<slug>=running → fetch transcript/PPT + inputs → extract → research → verify
     │  → model → finalize → validate vs report.schema.json
     │  writes progress per stage; on success PUTs report + done; on failure PUTs error
     │  (CF_ACCOUNT_ID + CF_KV_NAMESPACE_ID + CF_API_TOKEN)
     ▼
  Cloudflare KV (namespace REPORTS)
     │  report:<slug>       the report JSON          status:<slug>   {state,stage,generated_at,…}
     │  report-meta:<slug>  one library card per run (+ a derived `summary` for /api/summary)
     ▲
     └── Worker reads on GET /api/report + /api/reports + /api/summary (the Worker never writes KV)
```

The Worker is the **only** thing the browser talks to; the Action is the **only** thing that writes
KV; the **report schema is the single contract** (`public/data/report.schema.json`) every step keys
off. KV is the source of truth — reports are not committed back to the repo. A report is served from
cache while newer than `FRESH_DAYS` (14); the report’s **Regenerate** button re-runs past the cache.

### Source traceability

Every sourced fact is traceable to where it came from. Facts carry a `source`
(`Transcript | PPT | Web | Est.`) plus, where available, a **verbatim `quote`** and a
`source_url`:

- The extract step asks the model for the **exact backing sentence** per transcript fact, and
  `verifyQuotes` (in `extract-assemble.mjs`) **drops any quote that isn't literally found in the
  transcript** — so every quote we publish is a *checked* invariant, guaranteed Ctrl+F-able.
- Web risks keep their citation URL (parsed from the model's `(Source: <URL>)`).
- In the report, each source chip is a **link**: an HTML page opens with a Chromium scroll-to-text
  fragment (`#:~:text=…`) that highlights the sentence; a transcript/deck PDF opens and a ⌕ button
  copies the exact quote so the reader Ctrl+Fs it (browsers can't deep-link inside a PDF). A
  **Sources** panel lists every document + web source. Both exports carry it — the Excel gains a
  **Sources** sheet (a provenance ledger with clickable URLs + quotes) and the PDF a **Sources**
  page. Helpers live in `public/js/provenance.js` (unit-tested).

### Best-effort partial reports

A single unavailable/odd field never discards a whole analysis. At the finalize gate, if the complete
report isn’t schema-valid, `pipeline/lib/salvage.mjs` blanks/drops **only best-effort fields**
(a segment with an undisclosed margin, an “n.m.” multiple for a loss-making company, a malformed
concall item, an empty section) and publishes the rest, flagged **partial** — the report screen shows
a small “some data was unavailable” note and renders the gaps as “—”/“n.m.”. It still **hard-fails**
when something *load-bearing* is broken (company identity, price inputs, the financial model, the
verdict, the takeaways) — because a confidently-wrong number in an investment note is worse than a
visible gap. Every degraded field is logged in the Action and never silently faked.

Canonical slug = `slugify(ticker)` (server-derived) so one stock maps to exactly one KV key,
regardless of how its name is typed — and a client can never poison another company’s cache.

## Family-Office feed — `GET /api/summary` (integration contract)

The contract a **central Family-Office dashboard (the "OS")** pulls to show a per-company concall
summary, each item linking back into this app. It is a **derived, read-only projection** of the
report — **not** part of the report contract (`public/data/report.schema.json` is unchanged). The
`summary` object is built at publish time (`pipeline/lib/summary.mjs` → `buildConcallSummary`) and
stored on each `report-meta:<slug>` card; the Worker projects those cards to the wire
(`summariesFromCards`). CORS is `*` — the OS calls it cross-origin.

- `GET /api/summary` → `{ ok: true, version: 1, count: <n>, summaries: [ … ] }` (all companies, newest first)
- `GET /api/summary?slug=<slug>` → `{ ok: true, version: 1, summary: { … } }` (one; `404 { ok:false, error:"not found" }` if absent)

Each **summary** item (v1):

| Field | Type | Meaning |
| --- | --- | --- |
| `slug` | string | canonical company key (drill-down target) |
| `company`, `ticker` | string \| null | identity |
| `sector` | string \| null | `about.sector` |
| `quarter`, `quarter_confirmed` | string \| null, bool \| null | the analysed quarter and whether it was confirmed |
| `generated_at` | ISO string \| null | when the report was produced (feed is sorted by this, newest first) |
| `transcript_available` | bool \| null | false = deck-only quarter |
| `verdict` | `"Buy-watch"` \| `"Hold-watch"` \| `"Avoid-watch"` \| null | the conviction |
| `verdict_note` | string \| null | the conviction rationale, capped at 280 chars |
| `headline` | string \| null | the single top takeaway |
| `tags` | string[] | up to 6 concall classification tags |
| `result` | `"Beat"` \| `"Miss"` \| `"In-line"` \| null | the earnings beat/miss read (`earnings.beat_miss.overall`) — consensus-driven when available, else the classification-tag heuristic; null on reports with no `earnings` |
| `guidance_headline` | `{ metric, horizon, value, type }` \| null | the headline guidance line (prefers a hard number) |
| `top_catalyst` | `{ catalyst, stage, confidence, timing }` \| `{ trigger }` \| `{ metric, yoy_delta }` \| null | the strongest extracted catalyst (best confidence, then earliest timing); falls back to a fired thesis trigger, else the first expansion flag, on reports with no catalysts |
| `keywords_present` | integer | how many of Sattva's fixed keywords were found in the concall (0 on reports before the Keyword & Catalyst engine) |
| `qa_count` | integer | how many analyst Q&A "who said what" exchanges were extracted (0 on a PPT-only run or reports before the Q&A engine) |
| `top_risk` | string \| null | the first concall risk |
| `reported` | `{ revenue, pat }` (each number \| null) | the reported quarter's headline numbers (INR cr), from `earnings.reported` |
| `yoy` | `{ revenue_pct, pat_pct }` (each number \| null) | year-on-year growth for revenue and PAT, from `earnings.yoy` |
| `surprise` | `{ pat_pct }` (number \| null) | PAT surprise vs analyst consensus, from `earnings.consensus.pat_surprise_pct` (best-effort; null when no estimate was sourced) |
| `post_result_return_pct` | number \| null | share-price return since results, from `earnings.post_result_return_pct` (best-effort; null when no price was sourced) |
| `verdict_change` | `{ from, to, direction }` \| null | call-over-call conviction change (`direction` = upgrade/downgrade/unchanged); null when neither side carries a conviction. On a first-run **auto baseline** the prior side has no verdict, so `from` is null (reads "— → current") |
| `guidance_raised` / `guidance_cut` | integer | how many guidance metrics were raised / cut vs the previous quarter's call |
| `guidance_delivered` / `guidance_missed` | integer | how many of last call's guidance items the reported actuals delivered / missed (conservative — see below) |
| `upcoming_result` | string \| null | **ESTIMATED** next result date (`YYYY-MM-DD`) — the last `earnings.result_date` (or the concall date) + ~91 days; null when the report has no base date. A deterministic estimate, not a company-confirmed date — the OS labels it as such |
| `partial` | bool | some best-effort fields were unavailable and left blank |
| `report_path` | string \| null | `#/report/<slug>` — the in-app drill-down |

`reported`, `yoy`, `surprise`, `post_result_return_pct`, `keywords_present`, `qa_count`,
`verdict_change`, the four `guidance_*` counts, and `upcoming_result` are **additive** — the feed stays
`version: 1`, and each fills with `null`/`0` on reports generated before the relevant step (Earnings Hub,
its consensus / post-result-return step, the Keyword & Catalyst engine, the Q&A engine, or the
call-over-call diff), so existing consumers are unaffected. Together with `verdict` (conviction),
`result`, `surprise`, the `guidance_*` counts and `top_catalyst`, `upcoming_result` completes the CIO
"latest surprise / guidance change / top catalyst / next result" fields the family-office OS shows per
company (F1.06).
`top_catalyst` gained a richer `{ catalyst, stage, confidence, timing }` shape but still returns the old
trigger/expansion-flag shapes on reports without catalysts.

**Call-over-call mechanism.** The `verdict_change` / `guidance_*` signals (and the report's
`call_over_call` block) come from a DETERMINISTIC diff (no LLM) of the current report against the
previous quarter's report for the same company. **The client never analyses the previous quarter by
hand** — the pipeline does it automatically, so the comparison appears on the **very first analysis** of
a company. Priors are resolved in this order (`choosePrior`): a genuine earlier full report retained in
KV (`report:<slug>`, else the cross-quarter `report-prev:<slug>` kv-put keeps) — richer, it carries a
conviction — and otherwise an **auto baseline** built in the same run. The previous quarter's concall is
listed on the same Screener page, so `fetch-company` downloads it alongside the current one
(`prev-{transcript,ppt}.txt` + `bundle.prior`) and a lean `extract-prior` step runs a **single**
extraction over it (guidance + themes only) into `pipeline/out/<slug>/prior-report.json`; finalize diffs
against that when no real KV prior exists. `extract-prior` **self-gates** — it skips the LLM call when a
real prior is already on record — so the added cost is a first-run-only, single call, and it is
best-effort (any miss just means no comparison that run, never a failed analysis). An auto-baseline
comparison sets `call_over_call.prior_auto = true` and carries **no prior verdict** (the baseline never
went through the model step); the UI notes this, and the verdict change fills in once that quarter has a
full analysis on record.

At its core is the **guidance tracker** (`call_over_call.guidance_tracker`): one row per **(metric,
period)** across the two calls, tracking the **revision** (raised / cut / maintained / restated / new /
dropped) AND the **delivery** (delivered / missed / pending / unclear) together — so a metric guided for
two horizons (FY27 vs FY28) is tracked as two independent rows. This is the "track guidance by metric,
period, revision and delivery; compare each call with the previous call" view, shown on the report's
**Call vs Last Call** section and in both exports. `guidance_changes` / `guidance_delivery` are kept as
flat views derived from the tracker for the feed and older consumers. Delivered-vs-promised is
deliberately conservative (delivered/missed only when a prior guidance metric maps cleanly to a reported
actual and both numbers parse in the same unit, with a 3% tolerance; otherwise "pending"/"unclear").

**Drill-down:** the OS opens a company by combining this dashboard's origin with the item's
`report_path` — `<this-dashboard-origin>/#/report/<slug>` (equivalently `origin + report_path`). This
app already routes that hash on load (`public/js/app.js` → `parseReportHash`), rendering the report
directly or falling back to its landing screen if the slug is unknown.

**OS integration story (two touchpoints).** The family-office OS needs nothing more than (1) **the
summary feed** — `GET /api/summary` returns one compact `version: 1` card per company (the fields
above), which the OS renders as its per-company "Earnings & Catalysts" glance and CIO row; and (2) **the
deep link** — each card's `report_path` opens the full concall deep-dive here. The same signals the OS
shows on a card (verdict, result, guidance change, top catalyst, next result) are the ones the report
itself surfaces in **At a Glance**, so the card and the drill-down agree.

**Intentionally out of scope (this dashboard).** Two document items are deliberately *not* built here:
the **investment-memo updater** is a *separate* dashboard (this one is the concall deep-dive + its feed,
not the memo store); and **annual-report catalysts** are a later wire-in — the catalyst engine is
already isolated and scoped to the concall transcript / PPT, so extending it to annual reports is an
additive change with no schema impact.

## Repo layout

```
wrangler.jsonc                     Worker + static-assets config (ASSETS binding, REPORTS KV, vars)
worker/index.js                    Worker: /api/* routes (search/reports/summary/analyze/report) + assets
worker/test/                       offline suites: worker · analyze · export · provenance · summary
public/
  index.html                       three-screen shell + brand styles (Sattva Family Office)
  js/app.js                        router · landing/search/library · run manager (parallel background
                                   runs, dock/strip, poll+resume) · report mount
  js/report.js                     report renderer + editable model/valuation (pure recompute)
  js/analyze.js                    pure Analyze helpers (slug, hash routes, stages, sort, relative-time,
                                   run registry: normalise/upsert/prune/persist many parallel runs)
  js/export.js                     STEP 12 — client-side PDF + Excel builders (+ CSV fallback)
  js/ui.js                         DOM/format helpers (escapeHtml, debounce, …)
  data/
    report.schema.json             THE CONTRACT — report shape every step keys off
    sample-report.json             filled, internally-consistent example (Navin Fluorine, Q4FY26)
    universe.json                  local fallback company list for the search box
.github/workflows/fetch-company.yml  the compute pipeline (dispatched by the Worker) + offline tests
pipeline/                          Node ESM pipeline (fetch → extract → research → verify → model)
  kv-put.mjs                       publishes report / progress / error + per-slug library card to KV
  lib/kv.mjs                       CF KV REST helpers (the Action’s only KV writer)
  lib/summary.mjs                  buildConcallSummary — the derived /api/summary read-model (pure)
  lib/earnings.mjs                 assembleEarnings — the Earnings Hub block (quarter + YoY + surprise, pure)
  lib/consensus.mjs                best-effort analyst-consensus estimate extraction (web; isolated)
  lib/returns.mjs                  pure post-result share-price return math (Yahoo chart parse, unit-tested)
  lib/keywords.mjs                 CONCALL_KEYWORDS + scanKeywords — deterministic keyword scan (pure)
  lib/catalysts.mjs                best-effort concall catalyst extraction (isolated; pure assemble)
  lib/qa.mjs                       best-effort analyst-Q&A "who said what" extraction (isolated; pure assemble)
  lib/callovercall.mjs             compareReports — deterministic call-over-call diff vs the prior quarter (pure)
  lib/priorquarter.mjs             pickPriorEntry / buildPriorReport / choosePrior — the auto prior-quarter baseline (pure)
  extract-prior.mjs                lean single-extraction of the previous quarter's concall → prior-report.json (gated, best-effort)
```

## Local development

No install for the frontend — it’s CDN-only. To run the Worker + static assets locally:

```sh
npx wrangler dev
```

Run the offline test suites (pure JS, no deps, no network):

```sh
node pipeline/test/extract.test.mjs
node pipeline/test/research.test.mjs
node pipeline/test/model.test.mjs
node worker/test/worker.test.mjs
node worker/test/analyze.test.mjs
node worker/test/export.test.mjs
# …plus salvage · selfcheck · quarter · summary · earnings · consensus · returns · keywords ·
# catalysts · callovercall · qa · legacy (pipeline) and provenance · summary (worker). The full
# list is the "offline unit tests" step in .github/workflows/fetch-company.yml.
```

## Secrets & bindings the owner must add

### Cloudflare Worker

| Where | Name | Purpose |
| --- | --- | --- |
| `wrangler.jsonc` (binding) | `ASSETS` | serves `./public` |
| `wrangler.jsonc` (binding) | `REPORTS` (KV namespace `id`) | the report / status / library store (not secret) |
| `wrangler.jsonc` (vars) | `GITHUB_REPO`, `GITHUB_BRANCH` | which repo/branch to dispatch |
| `wrangler secret put` | **`GITHUB_TOKEN`** | fine-grained PAT, this repo, **Actions: Read & write** — dispatches the workflow (never exposed to the client) |
| `wrangler secret put` | **`MUNS_TOKEN`** | bearer for the Muns stock-search API, used server-side by `/api/search`. Without it, search falls back to `public/data/universe.json` |

### GitHub Action — repo secrets (Settings → Secrets and variables → Actions)

The pipeline runs **Claude via AWS Bedrock** by default (`LLM_PROVIDER=claude`). The required repo
**secrets** are:

| Name | Purpose |
| --- | --- |
| `temp_claude_token` | AWS Bedrock **bearer API key** — read by the pipeline as `CLAUDE_BEDROCK_KEY`; drives every LLM step (extract / research / verify / model / finalize) |
| `SCREENER_EMAIL`, `SCREENER_PASSWORD` | Screener login (price / financials / peer table) |
| `FIRECRAWL_API_KEY`, `SCRAPEDO_API_KEY` | fetch transcripts / decks / web pages |
| `CF_ACCOUNT_ID` | Cloudflare account id |
| `CF_API_TOKEN` | token scoped to **Workers KV Storage: Edit** — the Action writes KV |
| `CF_KV_NAMESPACE_ID` | the `REPORTS` KV Namespace ID (same value as in `wrangler.jsonc`) |

The required repo **variables** (same screen → **Variables** tab) — set these to the **real AWS-account
values**:

| Name | Value |
| --- | --- |
| `LLM_PROVIDER` | `claude` — routes every structured completion to Claude via AWS Bedrock |
| `BEDROCK_REGION` | the Bedrock region for the account (e.g. `us-east-1`) |
| `BEDROCK_MODEL_ID` | the Bedrock model id for the account (e.g. `us.anthropic.claude-sonnet-4-5-20250929-v1:0`) |

**Optional** — `OPENAI_API_KEY` / `ANTHROPIC_API_KEY`: when set, they upgrade the Step 8b verification
into an **independent cross-provider check** (the audit runs on a different model family). Everything
else still runs on Claude/Bedrock; leave them unset and verification uses the same provider.

The Worker's own secrets — **`GITHUB_TOKEN`** and **`MUNS_TOKEN`** — are set with `wrangler secret put`
(see the Cloudflare Worker table above), not here.

Nothing writes secrets into the repo, into KV, or into any exported file.

## How Sattva Family Office uses it

1. Open the dashboard, **search** a stock (e.g. type `RELIAN`) → India-listed matches only.
2. **Run Analyze** → watch the staged progress, or hit **Back to library** and let it cook in the
   background while you queue up other companies and read older reports.
3. Read the **report** — scroll-spy nav, institutional tables, editable model + live valuation, verdict.
4. **Export PDF** (a packed research note) or **Export Excel** (a colour-graded workbook) to share.
5. Back on Landing, the run is saved in the **library** — reopen instantly, or **Re-run** to refresh.

## Deployment

Cloudflare Workers, deployed on push to `main` (Cloudflare Git integration). The static site ships
from `./public` via the `ASSETS` binding; `worker/index.js` owns `/api/*`.

## What's done (Step 12 — final)

- ✅ Three-screen product (Landing search + library · Loading resume-proof · Report).
- ✅ **Parallel background runs** — leaving the progress screen never cancels; several companies can be
  analysed at once, tracked in the run dock / in-progress strip and re-adopted after a reload.
- ✅ Live, on-demand pipeline: browser → Worker → GitHub Action → KV, one company per run.
- ✅ Saved-runs library (per-slug cards, newest first, instant cached open + re-run).
- ✅ Polished institutional report (editable model, live valuation, scroll-spy, verdict).
- ✅ Branded client-side **PDF + Excel** exports (CSV fallback), all offline-tested.

### Future enhancements (not built)

- **Abuse guardrail:** `/api/analyze` is open; each run costs LLM + compute. Add a light passcode or
  per-IP rate-limit in `handleAnalyze` (the single choke point) — mirror the sibling repo’s
  `ADD_FUND_PASSCODE` pattern.
- Optional: a landscape / side-by-side thesis layout in the PDF, and a charts sheet in the workbook.

## Notes

- Reports are research **observations, not investment advice** — Munshot is not a SEBI-registered
  adviser. The exports carry the same disclaimer.
- The frontend stays build-tooling-free (CDN only). Pipeline Node deps are no-save installs in CI.

---

_Munshot · Concall Deep Dive — for Sattva Family Office._
