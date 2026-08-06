// returns.test.mjs — offline unit tests for the pure post-result return math (no network, no deps).
// Run: node pipeline/test/returns.test.mjs
// The network fetch lives in fetch-company.mjs; here we only test parseYahooChart + postResultReturnPct.

import { parseYahooChart, postResultReturnPct } from "../lib/returns.mjs";

let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS" : "FAIL") + " — " + m); if (!c) fails++; };
const noThrow = (fn, m) => { try { fn(); ok(true, m); } catch (e) { ok(false, `${m} (threw: ${e.message})`); } };

// ── parseYahooChart ──
{
  const { timestamps, closes } = parseYahooChart({ chart: { result: [{ timestamp: [100, 200, 300], indicators: { quote: [{ close: [100, 105, 110] }] } }] } });
  ok(timestamps.length === 3 && closes.length === 3 && closes[2] === 110, "parse: aligned timestamps + closes");
}
{
  // holidays: Yahoo pads with null closes — drop them, keep arrays aligned
  const { timestamps, closes } = parseYahooChart({ chart: { result: [{ timestamp: [1, 2, 3], indicators: { quote: [{ close: [200, null, 190] }] } }] } });
  ok(timestamps.length === 2 && closes.join() === "200,190", "parse: null closes dropped, arrays stay aligned");
}
ok(parseYahooChart({}).closes.length === 0 && parseYahooChart(null).timestamps.length === 0, "parse: malformed / empty payload → empty arrays");
noThrow(() => parseYahooChart(undefined), "parse: undefined → no throw");

// ── postResultReturnPct ──
ok(postResultReturnPct([100, 200, 300], [100, 105, 110], 100) === 10.0, "return: first close 100 → latest 110 = +10.0%");
ok(postResultReturnPct([100, 200, 300], [100, 105, 110], 150) === 4.8, "return: anchored on/after 150 → starts at close 105 → 110 = +4.8%");
ok(postResultReturnPct([100, 200], [200, 190], 100) === -5.0, "return: a decline is negative (200→190 = -5.0%)");
ok(postResultReturnPct([100, 200, 300], [100, 105, 110], null) === 10.0, "return: null anchor → measured across the whole series");

// null cases
ok(postResultReturnPct([100], [100], 100) === null, "return: fewer than 2 closes → null");
ok(postResultReturnPct([100, 200], [100, 110], 200) === null, "return: start close IS the latest → null (no post-result move)");
ok(postResultReturnPct([100, 200], [100, 110], 999) === null, "return: no close on/after the result date → null");
ok(postResultReturnPct([100, 200], [0, 110], 100) === null, "return: start close ≤ 0 → null");
ok(postResultReturnPct([100, 200], [100, 110, 120], 100) === null, "return: misaligned arrays → null");
ok(postResultReturnPct(null, null, 100) === null, "return: null inputs → null");
noThrow(() => postResultReturnPct(undefined, undefined, undefined), "return: undefined inputs → no throw");

console.log(fails === 0 ? "\nRETURNS (post-result math) OFFLINE TESTS OK" : `\n${fails} FAILURE(S)`);
process.exit(fails ? 1 : 0);
