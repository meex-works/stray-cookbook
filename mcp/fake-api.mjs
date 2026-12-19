// A local fake of the Stray API: made-up numbers in the real response shapes (stray.fi's /v1 routes, including
// /v1/snapshot and the outcome routes), so the MCP server's maths and the cookbook's examples run without a key or quota.
// test-offline.mjs starts it in-process. To run an example against it:
//
//   node mcp/fake-api.mjs                     # prints its base URL and keeps running
//   STRAY_BASE_URL=http://127.0.0.1:8787/v1 STRAY_API_KEY=test-key python3 examples/05-every-market.py
//
// Every number here is invented. Nothing in this file talks to stray.fi or Hyperliquid.
import http from "node:http";
import { pathToFileURL } from "node:url";

export const HOUR = 3600e3, DAY = 864e5, NOW = Date.now(), SINCE = "2026-11-10T23:08:00Z", KEY = "test-key";
export const CORE = ["BTC", "ETH", "HYPE", "SOL", "XRP", "DOGE", "BNB", "SUI"];
export const PROFILE = (h) => 4_000_000 + h * 100_000;
// The registry: Hyperliquid's exact names. A request may use any case; the answer uses the exact name.
const MAIN = [...CORE, "kPEPE", "2Z"], HIP3 = ["xyz:TEST", "xyz:OLD", "xyz:HTML"];
const REG = [...MAIN, ...HIP3];
// A HIP-3 market from the first recorder, not yet in the new one (markets.js legacy_hip3): only history, depth, crowding
// and ranges answer; it isn't in the snapshot.
const LEGACY = ["xyz:LEG"], DELISTED = ["GONE"], ALL = [...REG, ...LEGACY, ...DELISTED];   // GONE: delisted, so the live routes answer 410
const LEGACY_ROUTES = new Set(["history", "depth", "crowding", "ranges"]);
const LEGACY_FEED = { funding: "funding history", conditional: "funding history", flow: "trade flow", venues: "cross-venue data", positioning: "cross-venue data",
  whales: "largest-account totals", liqmap: "largest-account totals", draw: "Draw" };
const UNKNOWN = "Unknown market. See /v1/markets.";
const resolve = (raw) => { const s = String(raw ?? ""); return ALL.find((n) => n === s) ?? ALL.find((n) => n.toLowerCase() === s.toLowerCase()) ?? null; };

const hourly = (from, to, stepMin = 60) => { const out = []; for (let t = Math.ceil(from / (stepMin * 60e3)) * stepMin * 60e3; t <= Math.min(to, NOW); t += stepMin * 60e3) out.push(t); return out; };
const book = { "0.5%": { bids: 1_000_000, asks: 800_000 }, "1%": { bids: 2_000_000, asks: 1_500_000 }, "2%": { bids: 3_000_000, asks: 2_500_000 } };

// /v1/snapshot: the newest minute of every market. SUI and 2Z have no published Draw; xyz:OLD's reading is 2 hours old.
const DRAWS = { BTC: 40, ETH: 20, HYPE: 50, SOL: 10, XRP: 5, DOGE: 5, BNB: 5, kPEPE: 70, "xyz:TEST": 30, "xyz:OLD": 90 };
const snapRows = () => [...REG.map((coin, i) => ({
  coin, kind: "perp", dex: coin.includes(":") ? coin.split(":")[0] : "", tier: i < 8 ? "A" : "B", t: NOW - 20e3,
  mark: 100 + i, mid: 100 + i, oracle: 100 + i, funding: (i % 3 - 1) * 1e-5, oi: 1000 * (i + 1), oi_usd: 1e6 * (REG.length - i), vol24: 1e7 * (i + 1),
  premium: 1e-4, impact: [99.9, 100.1], usd_within: i === 9 ? { "0.5%": null, "1%": null, "2%": null } : book, spread_bps: 0.5 + i, book_age_ms: 900,
  draw: DRAWS[coin] == null ? null : { draw: DRAWS[coin], band: DRAWS[coin] >= 60 ? "Drawing" : "Resting", t: coin === "xyz:OLD" ? NOW - 2 * HOUR : NOW - 5 * 60e3, published: true },
})),
  // the record's snapshot also carries HYPE/USDC spot (kind "spot", main dex), the busiest row by volume
  { coin: "@107", kind: "spot", dex: "", tier: null, t: NOW - 20e3, mark: 30, mid: 30, oracle: null, funding: null, oi: null, oi_usd: null, vol24: 9e9,
    premium: null, impact: null, usd_within: book, spread_bps: 1, book_age_ms: 900, draw: null }];
const SORTS = { oi_usd: (m) => m.oi_usd, vol24: (m) => m.vol24, funding: (m) => m.funding, premium: (m) => m.premium, spread_bps: (m) => m.spread_bps,
  depth_1pct: (m) => (m.usd_within?.["1%"] ? m.usd_within["1%"].bids + m.usd_within["1%"].asks : null), draw: (m) => m.draw?.draw ?? null, name: (m) => m.coin };

// Outcome markets (HIP-4), in the shapes stray.fi/docs#outcomes gives. Ids 0-1099 are settled (the archive); 1101-1106
// are active. Prices are between 0 and 1; expiry and recording_since are ISO times, archived and book_t Unix ms.
const VENUES = ["out", "fox", "skew"];
const isoS = (t) => new Date(t).toISOString().replace(".000Z", "Z");
const OPEN = [
  { outcome: 1101, venue: "out", fields: { perp: "BTC", threshold: "100000", time: "20261220-0800" }, expiry: NOW + 6 * HOUR, mid: 0.62 },
  { outcome: 1102, venue: "out", fields: { perp: "xyz:GOLD", threshold: "3682.9", time: "20261219-2200" }, expiry: NOW + 2 * HOUR, mid: 0.31 },
  { outcome: 1103, venue: "fox", fields: { perp: "ETH", threshold: "4000", time: "20261221-0000" }, expiry: NOW + 30 * HOUR, mid: 0.45 },
  { outcome: 1104, name: "Recurring", venue: null, quote: "USDH", fields: { class: "priceBucket", underlying: "BTC", period: "1d" }, expiry: null, mid: 0.2 },
  { outcome: 1105, venue: "skew", fields: { perp: "SOL", threshold: "250", time: "20261222-1200" }, expiry: NOW + 50 * HOUR, mid: 0.08 },
  { outcome: 1106, venue: "fox", fields: { perp: "BTC", threshold: "95000", time: "20261219-1800" }, expiry: NOW + HOUR, mid: 0.91 },
].map((o) => ({ outcome: o.outcome, name: o.name ?? "binaryPrice", venue: o.venue, sides: ["Yes", "No"], quote: o.quote ?? "USDC",
  expiry: o.expiry == null ? null : isoS(o.expiry), fields: o.fields, mid: o.mid, spread_c: 1, book_t: NOW - 30e3 }));
const BACKFILL_AT = Date.parse("2026-12-11T18:00:00Z"), MAY = Date.parse("2026-05-10T00:00:00Z"), REC_START = Date.parse("2026-12-04T23:55:00Z");
// ids 0-799 came from the backfill (archived 11-12 Dec): 0-699 expired May-Oct, before the record, so they have no book;
// 700-799 expired 5-9 Dec, recorded but archived days later. 800-1099 from the live collector, one every 15 minutes up to
// now, archived two minutes after expiry. Every 7th id has no settlement (removed unsettled, or not visible).
const ARCHIVE = [];
for (let id = 0; id < 1100; id++) {
  if (id % 7 === 3) continue;
  const live = id >= 800, archived = live ? NOW - (1100 - id) * 15 * 60e3 : BACKFILL_AT + id * 60e3;
  const expiry = live ? archived - 2 * 60e3 : id < 700 ? MAY + id * 6 * HOUR : Date.parse("2026-12-05T00:00:00Z") + (id - 700) * HOUR;
  ARCHIVE.push({ outcome: id, venue: VENUES[id % 3], name: id % 11 === 0 ? "Recurring" : "binaryPrice",
    settleFraction: id % 5 === 0 ? 0.5 : id % 2 ? 1 : 0, details: "", archived, source: live ? "live" : "backfill", expiry,
    recording_since: id < 700 ? null : live ? expiry - 2 * DAY : REC_START });
}
const NOTE = { list: "Prices on Hyperliquid's outcome markets (HIP-4), from Stray's record of each active outcome's book.",
  detail: "Prices on Hyperliquid's outcome markets (HIP-4).", book: "Stray's minute record of the outcome's merged book on Hyperliquid.",
  settlements: "Hyperliquid's settlement results, from Stray's archive. Outcomes don't settle in id order, so a lower id can join the archive after you've paged past it.",
  venues: "Activity on Hyperliquid's outcome markets per venue (the outcome's deployer) and closed UTC day." };
const DEFINITIONS = {
  face: "Contracts traded × 1: the most a contract can pay at settlement (its face value), in the outcome's quote token.",
  cash: "What the taking side paid (Stray's own method). Each print is read on side 0 at price p for s contracts: p × s when the taker bought side 0, (1 − p) × s when the taker sold side 0, which is the same as buying side 1 at 1 − p.",
  yes_side: "Side 0's notional only: p × s for every print, whichever way the taker went, as some trackers count.",
};
const outcomeSpec = (id) => {
  const o = OPEN.find((x) => x.outcome === id);
  if (o) return { ...o, status: "active", settlement: null, recording_since: isoS(NOW - 3 * DAY), note: NOTE.detail };
  const s = ARCHIVE.find((x) => x.outcome === id);
  if (s) return { outcome: id, name: s.name, venue: s.venue, sides: ["Yes", "No"], quote: "USDC", expiry: isoS(s.expiry), fields: { perp: "BTC", threshold: "90000" },
    mid: null, spread_c: null, book_t: null, status: "settled",
    settlement: { settleFraction: s.settleFraction, details: s.details, archived: s.archived, source: s.source },
    recording_since: s.recording_since == null ? null : isoS(s.recording_since), note: NOTE.detail };
  return null;
};
const UNKNOWN_OUTCOME = "Unknown outcome. See /v1/outcomes for active outcomes and /v1/settlements for settled ones.";
const iso = (t) => new Date(t).toISOString();

export const state = { snapshotDown: false, drawMarkets: 0, venuesNested: false };   // switches a test can flip

function api(path, q) {
  const from = +q.get("from") || NOW - 24 * HOUR, to = +q.get("to") || NOW, since = Date.parse(SINCE);
  const ts = (stepMin = 60) => (to < since ? [] : hourly(Math.max(from, since), to, stepMin));

  // routes without a market
  if (path === "/v1/markets") {
    const list = REG.map((name) => ({ name, kind: "perp", dex: name.includes(":") ? name.split(":")[0] : "", status: "active", tier: CORE.includes(name) ? "A" : "B", oi_usd: 1e6,
      recording_since: CORE.includes(name) ? { data: SINCE, funding_history: "2023-05-12T00:00:00Z", draw: "2026-11-11T00:00:00Z", whales: "2026-11-11T00:00:00Z" } : { data: "2026-12-04T23:55:00Z", funding_history: "2026-03-01T00:00:00Z" },
      draw: { published: DRAWS[name] != null }, delisted_at: null, paused_at: null, cex: {} }))
      .concat(LEGACY.map((name) => ({ name, kind: "perp", dex: name.split(":")[0], status: "active", tier: null, oi_usd: null, recording_since: {}, draw: null,
        delisted_at: null, paused_at: null, cex: {}, note: "Recorded by Stray's first recorder: its minute record, depth and crowding." })));
    return { markets: MAIN, hip3: [...HIP3, ...LEGACY], recording_since: SINCE, hip3_recording_since: "2026-11-11T18:31:00Z", venues: ["hyperliquid", "binance", "bybit", "okx"],
      count: list.length, list, as_of: iso(NOW - 30e3), note: "Every market's own record start is in list[].recording_since, per feed." };
  }
  if (path === "/v1/snapshot") {
    if (state.snapshotDown) return { __status: 503, error: "The snapshot isn't recording yet. Try /v1/depth/{coin}." };
    if (q.get("sort") && !SORTS[q.get("sort")]) return { __status: 400, error: "sort is oi_usd, vol24, funding, premium, spread_bps, depth_1pct, draw or name." };
    let rows = snapRows();
    if (q.get("kind")) rows = rows.filter((m) => m.kind === q.get("kind"));
    const dex = q.get("dex");
    if (dex) rows = rows.filter((m) => (dex === "main" ? !m.dex : m.dex === dex));
    if (q.get("coins")) { const want = new Set(q.get("coins").split(",").map((s) => s.trim().toLowerCase())); rows = rows.filter((m) => want.has(m.coin.toLowerCase())); }
    const key = SORTS[q.get("sort")] ? q.get("sort") : "oi_usd", dir = q.get("order") === "asc" ? 1 : -1, f = SORTS[key];
    rows.sort((a, b) => { const x = f(a), y = f(b); if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1; return x < y ? -dir : x > y ? dir : 0; });
    const limit = Math.max(1, Math.min(1000, Number(q.get("limit")) || 1000)), t = NOW - 20e3;
    return { t, as_of: iso(t), age_s: 20, stale: false, count: rows.length, sort: key, order: dir === 1 ? "asc" : "desc",
      markets: rows.slice(0, limit).map((m) => ({ ...m, depth_1pct_usd: SORTS.depth_1pct(m) })), note: "The newest recorded minute of each market." };
  }
  if (path === "/v1/correlation") {
    const coins = q.get("coins") ? q.get("coins").split(",").map(resolve) : CORE;
    if (coins.includes(null)) return { __status: 404, error: UNKNOWN };
    return { window_days: +q.get("window"), coins, matrix: [] };
  }
  if (path === "/v1/draw" || /^\/v1\/draw\/(MARKET|CORE8|HIP3)$/i.test(path)) {   // the three aggregates (F3, 22 Dec 2026)
    const extra = Array.from({ length: state.drawMarkets }, (_, i) => [`M${i}`, { draw: i, band: "Resting" }]);
    return { coin: path === "/v1/draw" ? "MARKET" : path.split("/").pop().toUpperCase(), t: NOW, draw: 30, band: "Resting", weights: { BTC: 0.5 },
      markets: Object.fromEntries([...CORE.map((c, i) => [c, c === "SUI" ? null : { draw: [40, 20, 50, 10, 5, 5, 5, 5][i], band: "x" }]), ...extra]),
      history: ts().map((t, i) => [t, i === 0 ? 25 : 30]), history_step_min: 60 };
  }
  if (path === "/v1/basis/HYPE") return { coin: "HYPE", step_min: 60, rows: ts().map((t) => ({ t, basis_bps: 3 })) };

  // outcome routes (ids are numbers in the path), as stray.fi's outcomes.js answers them
  if (path === "/v1/outcomes") return { t: NOW - 30e3, outcomes: OPEN, note: NOTE.list };
  let r = /^\/v1\/outcomes\/([^/]+)(\/book)?$/.exec(path);
  if (r) {
    if (!/^\d{1,9}$/.test(r[1])) return { __status: 400, error: "An outcome id is its number, e.g. /v1/outcomes/66920. Hyperliquid's #coin name isn't an id. See /v1/outcomes." };
    const id = Number(r[1]), spec = outcomeSpec(id);
    if (!spec) return { __status: 404, error: UNKNOWN_OUTCOME };
    if (!r[2]) return spec;
    const bTo = Number(q.get("to") || NOW), bFrom = Number(q.get("from") || bTo - DAY), step = Number(q.get("step") || 1);
    if (!(bTo > bFrom && bTo - bFrom <= 7 * DAY)) return { __status: 400, error: "from and to are Unix milliseconds, from before to; at most 7 days per call." };
    if (!(Number.isInteger(step) && step >= 1 && step <= 1440)) return { __status: 400, error: "step is whole minutes, 1 to 1440." };
    const since = spec.recording_since == null ? null : Date.parse(spec.recording_since);
    const stop = Math.min(bTo, spec.status === "settled" ? Date.parse(spec.expiry) : NOW), rows = [];
    if (since != null) {
      for (let t = Math.ceil(Math.max(bFrom, since) / (step * 60e3)) * step * 60e3, i = 0; t <= stop; t += step * 60e3, i++) {
        const mid = Math.round((0.5 + 0.1 * Math.sin(i / 5)) * 1000) / 1000;
        rows.push({ t, mid, mid1: Math.round((1 - mid) * 1000) / 1000, spread_c: 1 + (i % 3), bid: { "1c": 500 + i, "2c": 1500, "5c": 4000 }, ask: { "1c": 400, "2c": 1200, "5c": null } });
      }
    }
    const before = since == null ? `Stray hasn't recorded outcome ${id}'s book.` : bFrom < since ? `Stray's record of outcome ${id} starts ${new Date(since).toUTCString().slice(5, 16).replace(/^0/, "")}.` : null;
    return { outcome: id, from: bFrom, to: bTo, step_min: step, rows, recording_since: spec.recording_since, note: NOTE.book + (before ? " " + before : "") };
  }
  if (path === "/v1/settlements") {
    const after = q.get("after") || "", limit = q.get("limit") || "500", venue = q.get("venue") || "";
    if (after && !/^\d{1,9}$/.test(after)) return { __status: 400, error: "after is an outcome id (a whole number): the next value from the page before." };
    if (!/^\d{1,3}$/.test(limit) || +limit < 1 || +limit > 500) return { __status: 400, error: "limit is 1 to 500." };
    if (venue && !/^[A-Za-z0-9_-]{1,32}$/.test(venue)) return { __status: 400, error: "venue is a venue name, as in /v1/outcome-venues." };
    const rows = ARCHIVE.filter((s) => s.outcome > (after ? +after : -1) && (!venue || s.venue === venue));
    const page = rows.slice(0, +limit).map(({ outcome, venue: v, name, settleFraction, details, archived, source }) => ({ outcome, venue: v, name, settleFraction, details, archived, source }));
    return { settlements: page, next: rows.length > +limit ? page.at(-1).outcome : null, note: NOTE.settlements };
  }
  if (path === "/v1/outcome-venues") {
    const days = q.get("days") || "7";
    if (!/^\d{1,2}$/.test(days) || +days < 1 || +days > 30) return { __status: 400, error: "days is 1 to 30 closed UTC days." };
    const today = Math.floor(NOW / DAY) * DAY, rows = [];
    for (let i = +days; i >= 1; i--) {
      const day = new Date(today - i * DAY).toISOString().slice(0, 10);
      VENUES.forEach((venue, v) => rows.push({ day, venue, listed: 60 + v, traded: 40 + v, settled: 35 + v, prints: 300 + i,
        face: 10_000 * (v + 1) + i, cash: 4_000.5 * (v + 1) + i, yes_side: 5_000.25 * (v + 1) }));
    }
    if (state.venuesNested) {        // the outcome record's own body (serve_outcomes.py venues_body, 12-18), passed through
      const byDay = [...new Set(rows.map((r) => r.day))].map((day) => ({ day, venues: rows.filter((r) => r.day === day).map(({ day: _d, ...v }) => v), total: {} }));
      return { days: byDay, record_since: "2026-12-12T00:00:00Z", definitions: DEFINITIONS, note: NOTE.venues };
    }
    return { days: +days, rows, definitions: DEFINITIONS, note: NOTE.venues };
  }

  // routes that take a market
  const m = /^\/v1\/([a-z]+)\/(.+)$/.exec(path);
  if (!m) return null;
  const ep = m[1], coin = resolve(m[2]);
  if (!coin) return { __status: 404, error: UNKNOWN };
  if (DELISTED.includes(coin) && ["depth", "stream", "ranges"].includes(ep)) return { __status: 410, error: `${coin} was delisted on 2026-12-01. Its history stays in /v1/history.` };
  if (LEGACY.includes(coin) && !LEGACY_ROUTES.has(ep)) return { __status: 404, error: LEGACY_FEED[ep] ? `Stray doesn't record ${LEGACY_FEED[ep]} for ${coin} yet. See /v1/markets.` : `Stray doesn't offer /v1/${ep} for ${coin} yet. See /v1/markets.` };
  const hip3 = coin.includes(":");
  switch (ep) {
    case "depth": return { coin, as_of: iso(NOW), mid: 100, usd_within: book, source: coin === "xyz:OLD" ? "record" : "live" };
    case "profile": return { coin, days: +q.get("days"), hours_utc: Array.from({ length: 24 }, (_, h) => ({ hour: h, n: 100, depth_1pct_usd: PROFILE(h), spread_bps: 0.2, volume_usd_10m: 1e6 })) };
    case "crowding": { const t = ts(); return { coin, step_min: 10, rows: t.map((x) => ({ t: x, ratio: 9 })), latest: { t: t.at(-1), ratio: 9.5, percentile: 80 }, p10: 9, p50: 9.2, p90: 9.6 }; }
    case "liqmap":
      if (hip3) return { __status: 404, error: `Stray doesn't record largest-account totals for ${coin} yet. See /v1/markets.` };
      if (coin === "DOGE") return { __status: 404, error: "No whale snapshot yet" };
      return { coin, t: NOW, mark: 100, accounts: 1500,
        bands: { below: [{ from_pct: -2, to_pct: 0, usd: 500_000 }, { from_pct: -5, to_pct: -2, usd: 700_000 }, { from_pct: -10, to_pct: -5, usd: 1 }],
                 above: [{ from_pct: 0, to_pct: 2, usd: 300_000 }, { from_pct: 2, to_pct: 5, usd: 400_000 }, { from_pct: 5, to_pct: 10, usd: 1 }] }, map: [] };
    case "history": return { coin, step_min: 60, recording_since: SINCE,
      fields: ["t", "mark", "oracle", "funding", "oi", "bid_0.5", "ask_0.5", "bid_1", "ask_1", "bid_2", "ask_2"],
      rows: ts().map((t, i) => [t, 100 + i, 100 + i, 1e-5, 1000 + 2 * i, 1, 1, Math.floor(i / 24) % 2 ? null : 1_000_000, Math.floor(i / 24) % 2 ? null : 1_000_000, 1, 1]) };
    case "ranges": if (coin === "XRP" && q.get("window") === "30") return { __status: 502, error: "Upstream data is unavailable right now." };
      return { coin, as_of: iso(NOW), source: "Hyperliquid daily close", window_days: +q.get("window"), samples: 700,
        latest: 0.08, latest_percentile: 93, p10: -0.06, p25: -0.03, p50: 0, p75: 0.03, p90: 0.07 };
    case "implied": if (coin !== "BTC" && coin !== "ETH") return { __status: 404, error: "Implied volatility covers BTC and ETH (Deribit's index)." };
      return { coin, summary: { implied_annual_pct: 50, implied_percentile: 40, implied_since: "2021-04-01", realized_annual_pct: { "30d": 40 }, ratio_implied_to_realized_30d: 1.25 }, fields: ["t", "iv"], rows: [] };
    case "funding": if (["binance", "bybit"].includes(q.get("venue")) && (hip3 || coin === "2Z"))   // a venue that doesn't list it: no rows, no summary
        return { coin, venue: q.get("venue"), interval_hours: 8, fields: ["t", "rate_per_8h", "premium"], rows: [], summary: null };
      return q.get("venue") === "binance"
      ? { coin, venue: "binance", interval_hours: 8, fields: ["t", "rate_per_8h", "premium"], rows: hourly(from, to, 480).map((t) => [t, 8e-5, null]),
          summary: { latest_hourly: 1e-5, latest_annualized: 0.0876, latest_percentile: 55, samples: 10, since: "2023-05-12T00:00:00.000Z" } }
      : (() => { const t = ts(); return { coin, fields: ["t", "rate", "premium"], rows: t.map((x, i) => [x, i >= t.length - 5 ? 1e-5 : -1e-5, 0]),
        summary: { latest_hourly: 1e-5, latest_annualized: 0.0876, latest_percentile: 60, samples: 100, since: "2023-05-12T00:00:00.000Z" } }; })();
    case "venues": {
      if (hip3) return { __status: 404, error: `Stray doesn't record cross-venue data for ${coin} yet. See /v1/markets.` };
      const B = ["0.05", "0.1", "0.25", "0.5", "1", "2"], side = (k) => Object.fromEntries(B.flatMap((b, i) => [["bid_" + b, k * 1e6 * (i + 1)], ["ask_" + b, k * 1e6 * (i + 1)]]));
      return { coin, step_min: 60, bands: B.map((b) => b + "%"), hyperliquid_share_of_depth_pct: { "0.05%": 30 }, rows: ts(+q.get("step") || 10).map((t) => ({ t,
        hyperliquid: { funding: 1e-5, ...side(1) }, binance: { funding: 1.6e-4, ...side(2) }, bybit: { funding: 4e-5, ...side(1.5) }, okx: { funding: 8e-5, ...side(0.5) },
        predicted_funding: { BinPerp: [1.6e-4, 8], HlPerp: [1e-5, 1] } })) };
    }
    case "flow": return { coin, step_min: 60, recording_since: SINCE, rows: ts().map((t) => ({ t, buy_usd: 1000, sell_usd: 3000, buys: 1, sells: 1, max_trade_usd: 400, liq_long_usd: 10, liq_short_usd: 5 })) };
    case "whales": if (hip3) return { __status: 404, error: `Stray doesn't record largest-account totals for ${coin} yet. See /v1/markets.` };
      return { coin, step_min: 60, accounts: 1500, rows: ts(Math.max(10, +q.get("step") || 60)).map((t, i) => ({ t, long_usd: 1000 + 10 * i, short_usd: 1000, net_usd: 10 * i, n_long: 1, n_short: 1, avg_leverage: 5, mark: 100, hlp_net_usd: 0 })) };
    case "draw": if (DRAWS[coin] == null) return { __status: 404, error: `No Draw for ${coin} yet: a market's Draw is published after 7 days of record. See /v1/markets.` };
      return { coin, t: NOW, draw: DRAWS[coin], band: "Hand on hilt", components: { vol: 50 }, inputs: { realized_vol_7d_pct: 20 }, history: ts().map((t) => [t, DRAWS[coin]]), history_step_min: 60 };
    case "positioning": return { coin, venue: "binance", step_min: 5, rows: ts().map((t) => ({ t, oi: {} })) };
    case "liquidity": return { coin, fields: ["t", "spread_bps"], rows: ts().map((t) => [t, 0.2]) };
    case "conditional": if (coin === "2Z") return { __status: 404, error: "Not enough history yet." };   // under 60 days of funding history
      return { coin, horizon_days: +q.get("horizon"), decile: 2,
      when_funding_was_like_this: { p10: -0.05, p50: 0.01, p90: 0.06, samples: 70 }, all_days: { p10: -0.06, p50: 0, p90: 0.07, samples: 700 } };
  }
  return null;
}

// Starts the fake on 127.0.0.1. Requests need "Authorization: Bearer test-key", as the real API needs a key.
export async function startFake({ port = 0 } = {}) {
  let hits = 0;
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    if (req.headers.authorization !== `Bearer ${KEY}`) { res.writeHead(401, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: "Missing or malformed API key." })); }
    hits++;
    if (u.pathname === "/v1/depth/xyz:HTML") { res.writeHead(200, { "content-type": "text/html" }); return res.end("<html>captive portal</html>"); }
    let path; try { path = decodeURIComponent(u.pathname).replace(/\/+$/, ""); } catch { path = ""; }
    const body = api(path, u.searchParams);
    const status = body?.__status ?? (body ? 200 : 404);
    if (body) delete body.__status;
    res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body ?? { error: "Not found." }));
  });
  await new Promise((ok) => server.listen(port, "127.0.0.1", ok));
  return { server, base: `http://127.0.0.1:${server.address().port}/v1`, hits: () => hits, close: () => server.close() };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.argv[2] || 8787);
  const f = await startFake({ port });
  console.log(`Fake Stray API at ${f.base} (key: ${KEY}). Ctrl-C to stop.`);
}
