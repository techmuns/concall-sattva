// returns.mjs — pure post-result share-price return math for the Earnings Hub. No I/O, unit-testable.
// The network fetch (Yahoo chart API) lives in fetch-company.mjs and is best-effort; this file only
// parses a chart payload and computes the close-to-close percentage, so the arithmetic is testable
// without touching the network. Every function is defensive and never throws.

/**
 * Parse a Yahoo v8 `finance/chart` payload into aligned { timestamps:[sec], closes:[number] } arrays,
 * dropping any bar whose timestamp or close is missing/non-finite (Yahoo pads holidays with nulls).
 * Pure; a malformed/empty payload yields empty arrays.
 */
export function parseYahooChart(json) {
  const r = json && json.chart && Array.isArray(json.chart.result) ? json.chart.result[0] : null;
  const ts = r && Array.isArray(r.timestamp) ? r.timestamp : null;
  const quote = r && r.indicators && Array.isArray(r.indicators.quote) ? r.indicators.quote[0] : null;
  const closes = quote && Array.isArray(quote.close) ? quote.close : null;
  if (!ts || !closes) return { timestamps: [], closes: [] };
  const T = [], C = [];
  for (let i = 0; i < ts.length; i++) {
    const t = ts[i], c = closes[i];
    if (typeof t === "number" && isFinite(t) && typeof c === "number" && isFinite(c)) { T.push(t); C.push(c); }
  }
  return { timestamps: T, closes: C };
}

/**
 * Post-result share-price return %, to 1dp: from the first close on/after `resultEpochSec` (the
 * result day, or the next trading day) to the LATEST close. Pure; never throws. Returns null when:
 * inputs are malformed/misaligned, there are < 2 usable closes, no close falls on/after the result
 * date, the start close IS the latest (no post-result move yet), or the start close is ≤ 0.
 */
export function postResultReturnPct(timestamps, closes, resultEpochSec) {
  if (!Array.isArray(timestamps) || !Array.isArray(closes) || timestamps.length !== closes.length || closes.length < 2) return null;
  let i = -1;
  if (Number.isFinite(resultEpochSec)) {
    for (let k = 0; k < timestamps.length; k++) { if (timestamps[k] >= resultEpochSec) { i = k; break; } }
  } else {
    i = 0; // no anchor date → measure across the whole series
  }
  if (i < 0 || i >= closes.length - 1) return null; // no start, or start is already the latest close
  const start = closes[i];
  const end = closes[closes.length - 1];
  if (!(typeof start === "number" && start > 0) || !(typeof end === "number" && isFinite(end))) return null;
  return Math.round(((end - start) / start) * 1000) / 10;
}
