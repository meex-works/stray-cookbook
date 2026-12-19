// Offline test: a local fake Stray API (fake-api.mjs: made-up numbers in the real response shapes), so the server's
// maths, envelope and wording are checked without a key or quota. `npm test`. (The live smoke test is `npm run test:live`.)
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { startFake, state, HOUR, NOW, PROFILE, KEY } from "./fake-api.mjs";

const fake = await startFake();
const BASE = fake.base;

const client = new Client({ name: "stray-mcp-offline", version: "1" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [new URL("./index.js", import.meta.url).pathname],
  env: { ...process.env, STRAY_BASE_URL: BASE, STRAY_API_KEY: KEY } }));

let n = 0;
const check = async (label, fn) => { await fn(); n++; console.log(`ok   ${label}`); };
const call = async (name, args = {}) => {
  const before = fake.hits();
  const r = await client.callTool({ name, arguments: args });
  const text = r.content?.[0]?.text ?? "";
  return { err: r.isError ? text : null, out: r.isError ? null : JSON.parse(text), calls: fake.hits() - before };
};

const { tools } = await client.listTools();
const NAMES = ["stray_markets", "stray_draw", "stray_ranges", "stray_depth", "stray_funding", "stray_conditional", "stray_crowding", "stray_profile",
  "stray_venues", "stray_flow", "stray_positioning", "stray_whales", "stray_liqmap", "stray_implied", "stray_basis", "stray_correlation",
  "stray_liquidity", "stray_history", "stray_snapshot", "stray_book_check", "stray_unusual", "stray_oi_change", "stray_funding_venues", "stray_brief",
  "stray_outcomes", "stray_outcome", "stray_settlements", "stray_outcome_venues"];

await check("28 tools, all read-only", () => {
  assert.deepEqual(tools.map((t) => t.name).sort(), [...NAMES].sort());
  for (const t of tools) assert.equal(t.annotations?.readOnlyHint, true, t.name);
});
await check("no tool limits a market to a fixed list of names", () => {
  for (const t of tools) {
    const coin = t.inputSchema?.properties?.coin;
    if (coin && t.name !== "stray_implied") assert.equal(coin.enum, undefined, t.name);
  }
});

// First, before anything warms the 60 s cache: the composed tool's reported call count must equal the requests made.
await check("book_check: bands for a size, the usual hour, api_calls", async () => {
  const { out, calls, err } = await call("stray_book_check", { coin: "BTC", usd: 1_500_000 });
  assert.equal(err, null);
  assert.equal(out.api_calls, 4); assert.equal(calls, 4);
  assert.equal(out.size.sell.covered_within, "1%"); assert.equal(out.size.sell.share_of_band, 0.75);
  assert.equal(out.size.buy.covered_within, "1%"); assert.equal(out.size.buy.share_of_band, 1);
  const h = new Date(out.book.as_of).getUTCHours();
  assert.equal(out.usual_hour.hour_utc, h);
  assert.equal(out.usual_hour.vs_norm, Number((3_500_000 / PROFILE(h)).toFixed(3)));
  assert.equal(out.positions_per_book_dollar.percentile, 80);
  assert.equal(out.liquidations_within_5pct.below_0_2pct_usd, 500_000); assert.equal(out.liquidations_within_5pct.above_2_5pct_usd, 400_000);
  assert.ok(out.as_of && out.source);
});
await check("book_check: beyond 2%, one side only", async () => {
  const { out } = await call("stray_book_check", { coin: "BTC", usd: 5_000_000, side: "sell" });
  assert.equal(out.size.sell.covered_within, "beyond 2%"); assert.equal(out.size.buy, undefined);
});
await check("book_check: a HIP-3 market makes 3 calls (no liquidation map) and says what it left out", async () => {
  const { out, calls } = await call("stray_book_check", { coin: "xyz:TEST" });
  assert.equal(calls, 3); assert.equal(out.api_calls, 3); assert.match(out.omitted, /main-exchange/);
  assert.ok(out.usual_hour.median_usd_within_1pct); assert.ok(out.positions_per_book_dollar.percentile);
  assert.equal(out.liquidations_within_5pct, undefined);
});
await check("book_check: a HIP-3 market from the first recorder (no hourly profile) takes the usual hour from a week of its record", async () => {
  const { out, calls } = await call("stray_book_check", { coin: "xyz:leg" });
  assert.equal(calls, 4); assert.equal(out.coin, "xyz:LEG");
  assert.equal(out.usual_hour.period_days, 7); assert.ok(out.usual_hour.samples >= 3); assert.equal(out.usual_hour.median_usd_within_1pct, 2_000_000);
  assert.equal(out.usual_hour.vs_norm, 1.75); assert.ok(out.positions_per_book_dollar.percentile); assert.match(out.omitted, /main-exchange/);
  const p = await call("stray_profile", { coin: "xyz:LEG" }); assert.match(p.err, /doesn't offer \/v1\/profile for xyz:LEG/);
});
await check("book_check and unusual: an unknown market costs one call and points to stray_markets", async () => {
  for (const name of ["stray_book_check", "stray_unusual"]) {
    const { err, calls } = await call(name, { coin: "PEPE" });
    assert.equal(calls, 1, name); assert.match(err, /404: Unknown market\. See \/v1\/markets\. stray_markets lists/, name); assert.match(err, /\(1 API call used\)/, name);
  }
  const gone = await call("stray_unusual", { coin: "GONE" });          // delisted: 410 on ranges, so one call, not four
  assert.equal(gone.calls, 1); assert.match(gone.err, /410: GONE was delisted/);
});
await check("cache: a repeat profile read within 60 s costs no call", async () => {
  await call("stray_profile", { coin: "ETH" });
  const { calls, out } = await call("stray_profile", { coin: "ETH" });
  assert.equal(calls, 0); assert.equal(out.thinnest_hours[0].hour_utc, 0); assert.equal(out.deepest_hours[0].hour_utc, 23);
});
await check("brief: every market with a published Draw ranked from the snapshot, stale readings left out, 2 + top calls", async () => {
  const { out, calls } = await call("stray_brief", { top: 2 });
  assert.equal(calls, 4); assert.equal(out.api_calls, 4);
  assert.deepEqual(out.ranked.slice(0, 3).map((r) => r.coin), ["kPEPE", "HYPE", "BTC"]);
  assert.equal(out.ranked_of, 9); assert.equal(out.without_reading, 3); assert.deepEqual(out.stale_readings, ["xyz:OLD"]);
  assert.equal(out.breakdown.length, 2); assert.equal(out.breakdown[0].coin, "kPEPE"); assert.equal(out.market.change_24h, 5);
  assert.equal(out.ranked.find((r) => r.coin === "BTC").weight_in_market, 0.5); assert.equal(out.ranked[0].weight_in_market, undefined);
  const few = (await call("stray_brief", { top: 1, show: 3 })).out;
  assert.equal(few.ranked.length, 3); assert.match(few.ranked_note, /3 most tense of 9/);
});
await check("brief: without the snapshot it ranks the whole market's Draw list and says so", async () => {
  state.snapshotDown = true;
  try {
    const { out, err } = await call("stray_brief", { top: 1 });
    assert.equal(err, null); assert.match(out.ranking_note, /503/); assert.deepEqual(out.ranked.slice(0, 2).map((r) => r.coin), ["HYPE", "BTC"]);
    assert.equal(out.without_reading, undefined);
  } finally { state.snapshotDown = false; }
});
await check("snapshot: sort, order, limit, dex and coins reach the API; one call", async () => {
  const a = await call("stray_snapshot", { sort: "draw", limit: 3 });
  assert.equal(a.calls, 1); assert.deepEqual(a.out.markets.map((m) => m.coin), ["xyz:OLD", "kPEPE", "HYPE"]); assert.equal(a.out.count, 13, "perps only: the spot row stays out");
  assert.ok(!(await call("stray_snapshot", { sort: "vol24", limit: 3 })).out.markets.some((m) => m.kind !== "perp"), "the busiest spot row isn't a perp");
  assert.match((await call("stray_snapshot", { dex: "XYZ" })).out.dex_note, /Dex names are exact/);
  const b = (await call("stray_snapshot", { dex: "xyz", sort: "name", order: "asc" })).out;
  assert.deepEqual(b.markets.map((m) => m.coin), ["xyz:HTML", "xyz:OLD", "xyz:TEST"]);
  const c = (await call("stray_snapshot", { coins: ["kpepe", "2Z"], sort: "depth_1pct" })).out;
  assert.deepEqual(c.markets.map((m) => m.coin), ["kPEPE", "2Z"]); assert.equal(c.markets[1].depth_1pct_usd, null);
  assert.ok(a.out.as_of && a.out.source);
});
await check("markets: names and a count by default; full entries with match", async () => {
  const { out } = await call("stray_markets", {});
  assert.ok(out.markets.includes("kPEPE") && out.hip3.includes("xyz:TEST")); assert.equal(out.list, undefined); assert.equal(out.recording_since, undefined);
  assert.equal(out.count, 14); assert.ok(out.hip3.includes("xyz:LEG")); assert.ok(out.list_note);
  const m = (await call("stray_markets", { match: "pepe" })).out;
  assert.equal(m.matched, 1); assert.equal(m.list[0].name, "kPEPE"); assert.ok(m.list[0].recording_since.data); assert.equal(m.markets, undefined);
});
await check("every tool answers with as_of and source first", async () => {
  const args = { stray_ranges: { coin: "BTC" }, stray_depth: { coin: "BTC" }, stray_funding: { coin: "BTC" }, stray_conditional: { coin: "BTC" },
    stray_crowding: { coin: "BTC" }, stray_profile: { coin: "BTC" }, stray_venues: { coin: "BTC" }, stray_flow: { coin: "BTC" }, stray_positioning: { coin: "BTC" },
    stray_whales: { coin: "BTC" }, stray_liqmap: { coin: "BTC" }, stray_implied: { coin: "BTC" }, stray_liquidity: { coin: "BTC" }, stray_history: { coin: "BTC" },
    stray_book_check: { coin: "ETH" }, stray_unusual: { coin: "BTC" }, stray_oi_change: { coin: "BTC" }, stray_funding_venues: { coin: "BTC" },
    stray_outcome: { id: 1101 } };
  for (const name of NAMES) {
    const { out, err } = await call(name, args[name] ?? {});
    assert.equal(err, null, `${name}: ${err}`);
    assert.deepEqual(Object.keys(out).slice(0, 2), ["as_of", "source"], name);
    assert.ok(out.as_of && typeof out.source === "string", name);
  }
});
await check("depth: the record fallback is flagged stale", async () => {
  const { out } = await call("stray_depth", { coin: "xyz:OLD" });
  assert.equal(out.stale, true); assert.match(out.source, /record/);
});
await check("funding: who pays, cost per $10k a day, hours on this sign", async () => {
  const { out } = await call("stray_funding", { coin: "BTC", hours: 24 });
  assert.equal(out.summary.longs_pay_shorts, true); assert.equal(out.summary.cost_per_10k_usd_per_day, 2.4); assert.equal(out.summary.hours_same_sign, 5);
  const b = (await call("stray_funding", { coin: "BTC", venue: "binance", hours: 48 })).out;
  assert.ok(Number.isFinite(b.summary.hours_same_sign) && b.summary.hours_same_sign > 0 && b.summary.hours_same_sign % 8 === 0, `hours_same_sign ${b.summary.hours_same_sign}`);
  assert.ok(b.summary.settled_sum_window > 0); assert.equal(b.summary.window_last.hourly, 1e-5); assert.ok(b.summary.hours_same_sign_note);
});
await check("funding: a venue that doesn't list the market says so instead of summing nothing", async () => {
  const { out } = await call("stray_funding", { coin: "2z", venue: "bybit" });
  assert.equal(out.summary, null); assert.match(out.venue_note, /Bybit may not list this market/); assert.equal(out.rows.length, 0);
});
await check("funding_venues: 8-hour rates put on the hourly scale", async () => {
  const { out } = await call("stray_funding_venues", { coin: "BTC" });
  assert.equal(out.venues.binance.funding_hourly, 2e-5); assert.equal(out.venues.binance.gap_vs_hyperliquid_hourly, 1e-5);
  assert.equal(out.venues.bybit.gap_vs_hyperliquid_hourly, -5e-6); assert.equal(out.venues.okx.gap_vs_hyperliquid_hourly, 0);
  assert.equal(out.next_funding_published_by_hyperliquid.BinPerp.hourly, 2e-5);
});
await check("oi_change: price and open interest over 1 h to 7 d, under the API's exact name", async () => {
  const { out } = await call("stray_oi_change", { coin: "kpepe" });
  const c = out.changes["1h"];
  assert.equal(c.mark_change, Number((c.mark_to / c.mark_from - 1).toFixed(5))); assert.equal(c.mark_to - c.mark_from, 1);
  assert.ok(out.changes["24h"].oi_change > 0); assert.equal(out.coin, "kPEPE");
});
await check("whales: long share and its change", async () => {
  const { out } = await call("stray_whales", { coin: "BTC", hours: 48 });
  assert.ok(out.summary.now.long_share > 0.5); assert.ok(out.summary.change["24h"].long_share_change > 0); assert.equal(out.summary.change["7d"], null);
  assert.ok(out.rows.length <= 24);
});
await check("flow: window totals, venues named", async () => {
  const { out } = await call("stray_flow", { coin: "BTC" });
  assert.equal(out.summary.buy_share, 0.25); assert.equal(out.summary.liq_source, "Binance and Bybit"); assert.equal(out.summary.volume_source, "Hyperliquid");
});
await check("liqmap: prices at each band edge", async () => {
  const { out } = await call("stray_liqmap", { coin: "BTC" });
  assert.equal(out.bands.below[1].from_price, 95); assert.equal(out.bands.above[0].to_price, 102); assert.ok(out.sample_note);
});
await check("unusual: windows outside the middle 80% are marked", async () => {
  const { out, calls } = await call("stray_unusual", { coin: "eth", windows: [1, 7] });
  assert.equal(out.windows.length, 2); assert.equal(out.windows[0].inside_p10_p90, false); assert.ok(out.volatility); assert.equal(calls, 3);
  const k = await call("stray_unusual", { coin: "kPEPE", windows: [7] });
  assert.equal(k.calls, 1); assert.equal(k.out.volatility, undefined);
});
await check("unusual: one failed window is reported, the others still answer", async () => {
  const { out, err } = await call("stray_unusual", { coin: "XRP" });
  assert.equal(err, null); assert.equal(out.windows.length, 3);
  assert.match(out.windows.find((w) => w.window_days === 30).error, /502/); assert.ok(out.windows.find((w) => w.window_days === 7).p90 !== undefined);
});
await check("end: a past window works; before the record and in the future are refused", async () => {
  const past = await call("stray_history", { coin: "BTC", hours: 6, end: new Date(NOW - 48 * HOUR).toISOString() });
  assert.equal(past.err, null); assert.ok(Date.parse(past.out.window.to) <= NOW - 48 * HOUR + 1000);
  const before = await call("stray_history", { coin: "BTC", hours: 6, end: "2026-11-01T00:00:00Z" });
  assert.match(before.err, /2026-11-10T23:08:00Z/);
  const future = await call("stray_flow", { coin: "BTC", end: new Date(NOW + 3 * HOUR).toISOString() });
  assert.match(future.err, /future/);
});
await check("names: any case, digits first or a dex prefix reach the API as typed; it answers with the exact name", async () => {
  const { out } = await call("stray_book_check", { coin: "sol" });
  assert.equal(out.coin, "SOL"); assert.equal(out.omitted, undefined); assert.ok(out.positions_per_book_dollar); assert.equal(out.api_calls, 4);
  assert.equal((await call("stray_depth", { coin: "XYZ:test" })).out.coin, "xyz:TEST");
  assert.equal((await call("stray_depth", { coin: "kpepe" })).out.coin, "kPEPE");
  assert.equal((await call("stray_ranges", { coin: "2Z" })).out.coin, "2Z");
  const u = await call("stray_depth", { coin: "NOPE" }); assert.match(u.err, /Unknown market\. See \/v1\/markets\. stray_markets lists/);
  const h = await call("stray_whales", { coin: "xyz:TEST" }); assert.match(h.err, /largest-account totals for xyz:TEST/);
});
await check("correlation: named markets reach the API in order", async () => {
  const { out } = await call("stray_correlation", { coins: ["kpepe", "BTC", "xyz:test"] });
  assert.deepEqual(out.coins, ["kPEPE", "BTC", "xyz:TEST"]);
});
await check("book_check: a missing liquidation map is reported, the rest still answers", async () => {
  const { out, err } = await call("stray_book_check", { coin: "DOGE" });
  assert.equal(err, null); assert.match(out.liquidations_within_5pct.error, /404/); assert.ok(out.usual_hour.median_usd_within_1pct);
});
await check("a 200 that isn't JSON is an error, not data", async () => {
  const { err } = await call("stray_depth", { coin: "xyz:HTML" }); assert.match(err, /isn't JSON/);
});
await check("the Draw with a past end leaves out today's per-market readings", async () => {
  const { out } = await call("stray_draw", { end: new Date(NOW - 48 * HOUR).toISOString() });
  assert.equal(out.markets, undefined); assert.ok(out.markets_note);
  const now = await call("stray_draw", {}); assert.ok(now.out.markets);
});
await check("CORE8 and HIP3 read like the whole market: members ranked now, left out of a past reading", async () => {
  for (const coin of ["CORE8", "hip3"]) {
    const { out } = await call("stray_draw", { coin }); assert.equal(out.coin, coin.toUpperCase()); assert.ok(out.markets, coin);
    const past = await call("stray_draw", { coin, end: new Date(NOW - 48 * HOUR).toISOString() });
    assert.equal(past.out.markets, undefined, coin); assert.ok(past.out.markets_note, coin);
  }
});
await check("the Draw without a coin lists the 30 most tense when it covers more", async () => {
  state.drawMarkets = 40;
  try {
    const { out } = await call("stray_draw", { hours: 12 });
    assert.equal(Object.keys(out.markets).length, 30); assert.equal(Object.keys(out.markets)[0], "HYPE"); assert.match(out.markets_note, /30 most tense of 47/);
  } finally { state.drawMarkets = 0; }
});
await check("bad market names never reach the URL", async () => {
  for (const coin of ["../keys", "BTC/../x", "a".repeat(21), "x?y", ""]) {
    const before = fake.hits();
    const r = await client.callTool({ name: "stray_depth", arguments: { coin } });
    assert.equal(r.isError, true, coin); assert.equal(fake.hits(), before, coin);
  }
});

// ── outcome markets ──
await check("outcomes: open markets soonest expiry first, by venue and by words, with counts and the price note", async () => {
  const { out, calls } = await call("stray_outcomes", {});
  assert.equal(calls, 1); assert.equal(out.open, 6); assert.deepEqual(out.open_by_venue, { out: 2, fox: 2, "(no venue)": 1, skew: 1 });
  assert.deepEqual(out.outcomes.map((o) => o.outcome), [1106, 1102, 1101, 1103, 1105, 1104], "ISO expiries in order; no expiry last");
  assert.match(out.outcomes[0].expiry, /^2\d{3}-/); assert.ok(out.outcomes[0].book_time); assert.match(out.price_note, /not a probability Stray assigns/);
  assert.equal(out.outcomes.at(-1).quote, "USDH", "the quote token passes through as the API gives it");
  const fox = (await call("stray_outcomes", { venue: "FOX" })).out; assert.deepEqual(fox.outcomes.map((o) => o.outcome), [1106, 1103]);
  const btc = (await call("stray_outcomes", { match: "btc", limit: 1 })).out;
  assert.equal(btc.matched, 3); assert.equal(btc.outcomes.length, 1); assert.ok(btc.rows_note);
});
await check("outcome: the spec alone is one call; with book, two, with the window's first, last, low and high", async () => {
  const a = await call("stray_outcome", { id: 1101 });
  assert.equal(a.calls, 1); assert.equal(a.out.status, "active"); assert.equal(a.out.sides[0], "Yes"); assert.ok(a.out.price_note); assert.equal(a.out.settle_note, undefined);
  const b = await call("stray_outcome", { id: 1101, book: true, hours: 6, step: 10 });
  assert.equal(b.calls, 2); assert.equal(b.out.api_calls, 2);
  const s = b.out.book.summary, rows = b.out.book.rows;
  assert.ok(rows.length >= 30 && rows.length <= 37); assert.ok(rows[0].bid["1c"] && rows[0].time);
  assert.ok(s.low.mid <= s.first.mid && s.high.mid >= s.last.mid); assert.equal(s.last.mid, rows.at(-1).mid); assert.ok(Number.isFinite(s.spread_c_median));
  assert.equal(b.out.as_of, rows.at(-1).time); assert.equal(b.out.outcome.outcome, 1101);
});
await check("outcome: a settled outcome's book ends at its expiry (not when the archive saved it), with the settlement note", async () => {
  for (const id of [1000, 750]) {            // 1000: live, archived 2 minutes after expiry; 750: backfill, archived days after
    const { out } = await call("stray_outcome", { id, book: true });
    const expiry = Date.parse(out.outcome.expiry);
    assert.equal(out.outcome.status, "settled"); assert.ok(out.settle_note); assert.ok(out.outcome.settlement.archived_time);
    assert.ok(out.outcome.settlement.archived > expiry, `${id}: archived after expiry`);
    assert.equal(Date.parse(out.window.to), expiry, `${id}: window ends at expiry`);
    assert.ok(out.book.rows.length > 0 && out.book.rows.at(-1).t <= expiry, `${id}: rows up to expiry`);
  }
  const never = (await call("stray_outcome", { id: 100, book: true })).out;   // settled before Stray recorded outcomes
  assert.equal(never.book.rows.length, 0); assert.match(never.book.note, /hasn't recorded outcome 100's book/); assert.ok(never.book.rows_note);
});
await check("outcome: an unknown id and a window before the record are errors that say why", async () => {
  assert.match((await call("stray_outcome", { id: 99999 })).err, /404: Unknown outcome/);
  assert.match((await call("stray_outcome", { id: 1101, book: true, end: new Date(NOW - 10 * 24 * HOUR).toISOString() })).err, /record of it starts/);
  assert.equal((await client.callTool({ name: "stray_outcome", arguments: { id: -1 } })).isError, true);
  assert.equal((await client.callTool({ name: "stray_outcome", arguments: { id: 1.5 } })).isError, true);
  assert.equal((await client.callTool({ name: "stray_outcome", arguments: { id: 1e9 } })).isError, true, "ids are at most 9 digits, as the API takes them");
});
await check("settlements: pages by id with a venue filter; next ends the archive", async () => {
  const a = (await call("stray_settlements", { venue: "fox", limit: 200 })).out;
  assert.equal(a.settlements.length, 200); assert.ok(a.settlements.every((s) => s.venue === "fox")); assert.equal(a.next, a.settlements.at(-1).outcome);
  assert.ok(a.settlements[0].archived_time); assert.match(a.next_note, /after/); assert.match(a.settle_note, /1 minus/);
  const b = (await call("stray_settlements", { venue: "fox", after: a.next, limit: 200 })).out;
  assert.ok(b.settlements[0].outcome > a.next); assert.equal(b.next, null); assert.match(b.next_note, /end of the archive/);
  assert.equal((await client.callTool({ name: "stray_settlements", arguments: { limit: 501 } })).isError, true);
  assert.equal(typeof a.settlements[0].settleFraction, "number"); assert.match(a.note, /don't settle in id order/);
  const odd = (await call("stray_settlements", { venue: "a-b_c" })).out;                // the record's venue pattern: letters, digits, _ and -
  assert.equal(odd.settlements.length, 0); assert.equal(odd.next, null); assert.match(odd.next_note, /exact here, case included/);
  assert.match((await call("stray_settlements", { venue: "fox", after: 1099 })).out.next_note, /end of the archive/, "an empty later page isn't a bad venue");
  for (const venue of ["a/b", "a.b", "x".repeat(33)]) assert.equal((await client.callTool({ name: "stray_settlements", arguments: { venue } })).isError, true, venue);
});
await check("outcome_venues: the API's rows and definitions pass through, with each venue's totals", async () => {
  const { out, calls } = await call("stray_outcome_venues", { days: 3 });
  assert.equal(calls, 1); assert.equal(out.rows.length, 9); assert.ok(out.rows.every((r) => r.day && r.venue && Number.isFinite(r.listed)));
  assert.ok(out.definitions.face && out.definitions.cash && out.definitions.yes_side);
  assert.deepEqual(out.by_venue.map((v) => v.venue), ["skew", "fox", "out"], "largest face volume first");
  assert.deepEqual(out.by_venue[0], { venue: "skew", days: 3, prints: 906, face: 90006, cash: 36010.5, yes_side: 45002.25 });
  assert.ok(out.totals_note); assert.match(out.as_of, /T23:59:59/);
  state.venuesNested = true;                 // the record's body nested by day reads the same
  try {
    const n = (await call("stray_outcome_venues", { days: 3 })).out;
    assert.equal(n.days, 3); assert.equal(n.rows.length, 9); assert.deepEqual(n.by_venue, out.by_venue); assert.equal(n.as_of, out.as_of);
  } finally { state.venuesNested = false; }
});

// ── prompts and wording ──
const { prompts } = await client.listPrompts();
const promptText = async (p, fill) => (await client.getPrompt({ name: p.name, arguments: Object.fromEntries((p.arguments ?? []).filter((a) => a.required).map((a) => [a.name, fill(a.name)])) })).messages[0].content.text;
await check("seven prompts, each closing with the no-forecast rule; the outcome prompt carries the price rule", async () => {
  assert.deepEqual(prompts.map((p) => p.name).sort(), ["exit", "outcome", "pressure", "replay", "thin", "unusual", "venues"]);
  for (const p of prompts) assert.match(await promptText(p, (a) => (a === "coin" ? "BTC" : a === "outcome" ? "1101" : "2026-11-25T00:00:00Z")), /Do not say what price will do\./, p.name);
  assert.match(await promptText(prompts.find((p) => p.name === "outcome"), () => "BTC"), /the market's price, not a probability/);
});

// What public copy must never say. Tool and prompt text, parameter descriptions and the server's instructions are all
// shown to people and agents. Word boundaries, so "unlock", "blockchain" and "learn" pass.
const FORECAST = /\bforecast|\bpredict|\bwill (rise|fall|pump|dump|squeeze)|\bsqueeze|\bprice target|\bsignal\b|\brisk score/i;
const BETTING = /\b(bets?|betting|wagers?|wagering|odds|picks?|locks?|parlays?|chance of|will win)\b/i;
const MONEY = /\b(earn\w*|invest\w*|builder codes?)\b/i;
const ALLOWED = /\b(not a forecast|nothing here is a forecast|not a call on what comes next|say nothing about what tends to follow|do not say what price will do|which way a squeeze or flush would go)\b/gi;
await check("the wording check itself: catches betting words, passes look-alikes", () => {
  for (const s of ["the odds", "a bet", "betting", "wager", "pick", "a lock", "parlay", "a chance of rain", "who will win", "Bets"]) assert.match(s, BETTING, s);
  for (const s of ["unlock", "blockchain", "learn", "picket", "alphabet", "oddsmaker"]) assert.doesNotMatch(s, BETTING, s);
  for (const s of ["earn yield", "investing", "a builder code"]) assert.match(s, MONEY, s);
});
await check("wording guard: no forecast, betting or money words and no outside links in descriptions, parameters, prompts or instructions", async () => {
  const texts = [client.getInstructions() ?? ""];
  for (const t of tools) texts.push(`${t.name} ${t.title} ${t.description}`, JSON.stringify({ ...t.inputSchema, $schema: undefined }));   // the schema's own $schema URL isn't copy
  for (const p of prompts) texts.push(`${p.title} ${p.description} ${JSON.stringify(p.arguments ?? [])}`, await promptText(p, () => "X"));
  assert.ok(texts[0].length > 200, "the server's instructions are checked");
  for (const t of texts) {
    const s = t.replace(ALLOWED, "");
    for (const re of [FORECAST, BETTING, MONEY]) assert.doesNotMatch(s, re, t.slice(0, 80));
    for (const url of t.match(/https?:\/\/[^\s"')]+/g) ?? []) assert.match(url, /^https:\/\/stray\.fi\//, url);
  }
});

await check("a key with a line break is refused without echoing it", async () => {
  const bad = "stray_" + "a".repeat(20) + "\n" + "b".repeat(28);
  const c2 = new Client({ name: "bad-key", version: "1" });
  await c2.connect(new StdioClientTransport({ command: process.execPath, args: [new URL("./index.js", import.meta.url).pathname], env: { ...process.env, STRAY_BASE_URL: BASE, STRAY_API_KEY: bad } }));
  const r = await c2.callTool({ name: "stray_markets", arguments: {} }); const t = r.content[0].text;
  assert.equal(r.isError, true); assert.match(t, /space or line break/); assert.ok(!t.includes("aaaaaaaaaa")); await c2.close();
});

await client.close();
fake.close();
console.log(`\n${n} checks passed\nℹ pass ${n}\nℹ fail 0`);
