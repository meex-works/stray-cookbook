#!/usr/bin/env node
// Stray MCP server: the Stray API (https://stray.fi/docs) as read-only tools for Claude, Cursor or any MCP client.
// Runs over stdio. Needs STRAY_API_KEY (a key from https://stray.fi/console). Most tools make one API call; the composed
// tools (stray_book_check, stray_unusual, stray_brief) and stray_outcome with its book say in their description how many
// they make, and report it.
import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const VERSION = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).version;
const BASE = (process.env.STRAY_BASE_URL || "https://stray.fi/v1").replace(/\/+$/, "");
if (!/^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(BASE + "/")) throw new Error("STRAY_BASE_URL must be https:// (or http://localhost for testing).");
const KEY = process.env.STRAY_API_KEY;
const KEY_BAD = KEY && /[\s\x00-\x1f\x7f]/.test(KEY);
const scrub = (msg) => (KEY ? String(msg).split(KEY).join("[key]") : String(msg));
const HOUR = 3600e3;
const MAX_ROWS = 200;
const BANDS = ["0.5%", "1%", "2%"];
const LIQ_SAMPLE = "the top 1,500 Hyperliquid accounts by account value; not every position";

// One API client per tool call, so a composed tool can report how many calls it made. Slow-moving reads (the market
// list, the hour profile, crowding, the liquidation map, the Draw) are cached for 60 s across calls; a cache hit costs
// no quota.
const CACHE = new Map();
const CACHED = /^\/(markets|profile|crowding|liqmap|draw)(\/|$)/;
function client() {
  const api = { calls: 0 };
  api.get = async (path, params = {}) => {
    if (!KEY) throw new Error("STRAY_API_KEY is not set. Make a key at https://stray.fi/console and add it to this server's env.");
    if (KEY_BAD) throw new Error("STRAY_API_KEY contains a space or line break. Copy it again from https://stray.fi/console.");
    const url = new URL(BASE + path);
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    const base = new URL(BASE);
    if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname + "/")) throw new Error("Refused: that request would leave the Stray API.");
    const hit = CACHED.test(path) && CACHE.get(url.href);
    if (hit && Date.now() - hit.at < 60e3) return hit.body;
    api.calls++;
    const res = await fetch(url, { headers: { authorization: `Bearer ${KEY}`, "user-agent": `stray-mcp/${VERSION}` } });
    const body = await res.json().catch(() => null);
    if (res.ok && (body === null || typeof body !== "object")) throw new Error("The Stray API answered with something that isn't JSON (a proxy or captive portal?). Nothing was read.");
    if (!res.ok) {
      const wait = res.headers.get("retry-after");
      // the API names markets as Hyperliquid does and says "See /v1/markets" for one it doesn't know or doesn't record a feed for
      const hint = /\/v1\/markets/.test(body?.error ?? "") ? " stray_markets lists every market and what Stray records for each." : "";
      throw Object.assign(new Error(`Stray API ${res.status}: ${body?.error || res.statusText}${hint}${wait ? ` Retry after ${wait} s.` : ""}`), { status: res.status });
    }
    if (CACHED.test(path)) {
      for (const [k, v] of CACHE) if (Date.now() - v.at >= 60e3) CACHE.delete(k);   // keep only what can still be served
      CACHE.set(url.href, { at: Date.now(), body });
    }
    return body;
  };
  return api;
}

const iso = (t) => (Number.isFinite(t) ? new Date(t).toISOString() : null);
const round = (x, d = 4) => (Number.isFinite(x) ? Number(x.toFixed(d)) : null);
const sig = (x, s = 6) => (Number.isFinite(x) ? Number(x.toPrecision(s)) : null);
const sum = (xs) => xs.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0);

// Time series come back as {fields, rows: [[...]]} or {rows: [{...}]}. Turn them into at most `keep` objects,
// one per `step` minutes, newest last, so a model reads named values and the reply stays small. `all` keeps every
// row (before trimming) for summaries.
function series(body, { step, keep = MAX_ROWS } = {}) {
  const { fields, rows = [], ...rest } = body;
  let objs = fields ? rows.map((r) => Object.fromEntries(fields.map((f, i) => [f, r[i]]))) : rows;
  if (step) {
    const seen = new Set();
    objs = objs.filter((o) => { const b = Math.floor(o.t / (step * 60e3)); if (seen.has(b)) return false; seen.add(b); return true; });
  }
  const shown = objs.slice(-keep).map((o) => ({ ...o, time: iso(o.t) }));
  const out = { ...rest, rows: shown, rows_total: objs.length, ...(objs.length > shown.length ? { rows_note: `Showing the newest ${shown.length} of ${objs.length}. Narrow the window, or use a larger step where the tool has one.` } : {}) };
  Object.defineProperty(out, "all", { value: objs, enumerable: false });
  return out;
}

// The window a series tool reads: `hours` back from `end` (default now). A window that ends before the record for
// that series starts is an error that names the start; one in the future is refused.
const endArg = z.iso.datetime({ offset: true }).optional()
  .describe("End of the window, ISO 8601 UTC (e.g. 2026-11-25T14:00:00Z). Default now. Set it to read a past window.");
function span(hours, end) {
  const now = Date.now();
  let to = Math.ceil(now / 60e3) * 60e3;                   // "now", rounded up to the minute so repeat reads can share the cache
  if (end) {
    to = Date.parse(end);
    if (!Number.isFinite(to)) throw new Error("end must be an ISO 8601 time, e.g. 2026-11-25T14:00:00Z.");
    if (to > now + 60e3) throw new Error("end is in the future. Stray records what markets have done.");
  }
  return { from: Math.round(to - hours * HOUR), to: Math.round(to) };
}
const windowOf = (sp) => ({ from: iso(sp.from), to: iso(sp.to) });
function checkEmpty(out, sp) {
  if (out.rows_total) return out;
  const since = typeof out.recording_since === "number" ? out.recording_since : Date.parse(out.recording_since ?? "");
  if (Number.isFinite(since) && sp.to < since) throw new Error(`That window ends before Stray's record of it starts (${out.recording_since}).`);
  return { ...out, rows_note: "No rows in this window." };
}

// Market names as Hyperliquid writes them: letters and digits, or "dex:NAME" for a builder-deployed (HIP-3) market. Any
// case; the API looks the name up and answers with the exact one, or says it doesn't know it. Anything path-shaped
// never reaches the URL.
const anyCoin = z.string().regex(/^([A-Za-z0-9]{1,20}|[A-Za-z0-9]{1,12}:[A-Za-z0-9]{1,20})$/, "a market name like BTC, kPEPE or xyz:NVDA (see stray_markets)")
  .describe('A market by its Hyperliquid name: "BTC", "kPEPE", "2Z", or "xyz:NVDA" for a builder-deployed (HIP-3) market. See stray_markets.');
const isHip3 = (c) => c.includes(":");
const hours = (def, max) => z.number().min(0.2).max(max).default(def).describe(`How many hours back, up to ${max}. Default ${def}.`);
const step = (def) => z.number().int().min(1).max(1440).default(def).describe(`Minutes between rows. Default ${def}.`);

const server = new McpServer(
  { name: "stray", version: VERSION },
  {
    instructions:
      "Stray records Hyperliquid's perp markets, on the main exchange and the builder-deployed (HIP-3) exchanges: order-book depth, " +
      "funding, open interest, flow, the largest accounts' positions and liquidation levels, plus the same markets on Binance, Bybit and OKX " +
      "where they list them. It also records market data from Hyperliquid's outcome markets (HIP-4): their prices and settlements. " +
      "Markets go by their Hyperliquid names (BTC, kPEPE, xyz:NVDA); stray_markets lists them, what Stray records for each and since when. " +
      "Where to start: 'how crowded is the exit', 'can the book take $X' or 'is the book thin' → stray_book_check; " +
      "'is this move unusual' → stray_unusual; 'what is stretched' → stray_brief, then stray_draw with a coin; " +
      "a question across every market (most open interest, highest funding, widest spread) → stray_snapshot; " +
      "'are positions being opened or closed' → stray_oi_change; 'is the funding gap between venues real' → stray_funding_venues; " +
      "'what happened during that move' → stray_history, stray_flow or stray_liquidity with `end`; " +
      "outcome markets → stray_outcomes, stray_outcome, stray_settlements and stray_outcome_venues. " +
      "Every result starts with as_of and source: give the time of every number you quote and what it is compared with. " +
      "Fractions are decimals (-0.1379 = -13.79%); times are UTC; USD values are US dollars. " +
      "Everything describes the past or the present. Nothing here is a forecast or advice: if asked what a price will do, " +
      "say Stray records what markets have done and give the current readings. Report readings and their comparisons; don't argue what they " +
      "imply for price, which way a squeeze or flush would go, or what would have to change for one. " +
      "On an outcome market, the mid is the market's price, not a probability Stray assigns: call it the market's price, and say nothing " +
      "about how an outcome will settle. " +
      "Most tools cost one call from the user's monthly quota; the composed tools say how many they make.",
  },
);

// Every result starts with when it is from and where it comes from, then the window and the norm where there is one.
function envelope(r, source) {
  const { as_of, source: own, window, norm, ...rest } = r;
  const rows = Array.isArray(rest.rows) ? rest.rows : null;
  const at = as_of ?? (Number.isFinite(rest.t) ? iso(rest.t) : rows?.length ? rows[rows.length - 1].time : new Date().toISOString());
  const src = typeof source === "function" ? source(r) : (own && typeof own === "string" && own.length > 8 ? own : source);
  return { as_of: at, source: src, ...(window ? { window } : {}), ...(norm ? { norm } : {}), ...rest };
}

function tool(name, title, description, inputSchema, source, run) {
  server.registerTool(name, { title, description, inputSchema, annotations: { readOnlyHint: true, openWorldHint: true } }, async (args) => {
    const api = client();
    try {
      const out = envelope(await run(args, api), source);
      if (api.calls > 1) out.api_calls = api.calls;
      return { content: [{ type: "text", text: JSON.stringify(out) }] };
    } catch (e) {
      const spent = api.calls ? ` (${api.calls} API call${api.calls > 1 ? "s" : ""} used)` : "";
      return { content: [{ type: "text", text: scrub(e.message) + spent }], isError: true };
    }
  });
}

// ── single-endpoint tools ───────────────────────────────────────────────────────────────────────────────────────

const MATCH_MAX = 50;
tool("stray_markets", "Markets", "The markets Stray records, by their Hyperliquid names: main-exchange perps (markets) and builder-deployed " +
  "HIP-3 perps (hip3, written dex:NAME), with a count. With match (part of a name, e.g. PEPE or xyz:), those markets' full entries: status, " +
  "which feeds Stray records for each and when each feed's record starts, whether its Draw is published, and open interest. " +
  "A tool answers for a market once Stray records the feed it reads.",
  { match: z.string().regex(/^[A-Za-z0-9:]{1,20}$/, "letters, digits or a colon").optional().describe("Part of a market name, any case, e.g. PEPE or xyz:."),
    status: z.enum(["recorded", "active", "paused", "delisted", "all"]).default("recorded").describe("Which markets: recorded (default), active, paused, delisted or all.") },
  "Stray's market registry",
  async ({ match, status }, api) => {
    const b = await api.get("/markets", status === "recorded" ? {} : { status });
    if (!Array.isArray(b.list)) return b;                            // an API without the registry: the short list as it is
    const { list, recording_since: _a, hip3_recording_since: _b, ...rest } = b;   // dates kept for old clients; each market's own are in list
    if (!match) return { ...rest, list_note: "Each market's feeds and the date its record starts: ask again with match." };
    const want = match.toLowerCase(), hits = list.filter((m) => String(m.name).toLowerCase().includes(want));
    const { markets: _m, hip3: _h, ...head } = rest;
    return { ...head, matched: hits.length, list: hits.slice(0, MATCH_MAX),
      ...(hits.length > MATCH_MAX ? { list_note: `Showing ${MATCH_MAX} of ${hits.length}. Narrow match.` } : {}) };
  });

const DRAW_SHOWN = 30;
tool("stray_draw", "The Draw", "The Draw: how tense a market is against its own history, 0 (calm) to 100 (stressed), with its band " +
  "(Sheathed, Resting, Hand on hilt, Drawing, Drawn). Without a coin: the whole market (MARKET), its weights, and the per-market readings it carries (the " +
  `${DRAW_SHOWN} most tense when there are more; stray_brief ranks every market with a published Draw). ` +
  "From 22 Dec 2026 00:00 UTC MARKET covers every main-exchange perp with a published Draw; coin CORE8 is the first eight's series (MARKET's " +
  "meaning before then) and coin HIP3 the builder-deployed perps'. " +
  "With a market's coin: the seven components (vol, thin, crowding, funding, liquidation, positioning, flow) and the inputs behind them. " +
  "A market's Draw is published after 7 days of record. " +
  "Start here for 'what is stretched on this market'. Components are measured conditions, each ranked against its own history, " +
  "not a call on what comes next. Updated every 10 minutes. With `end`, the reading nearest before that time (as_of says when; keep hours at 24 " +
  "or less for one within 10 minutes); without a coin, the per-market readings are today's only, so they are left out of a past reading.",
  { coin: anyCoin.optional().describe("A market by its Hyperliquid name, or MARKET, CORE8 or HIP3. Leave out for the whole market."), hours: hours(24, 24 * 30), end: endArg },
  "Stray's Draw, computed every 10 minutes from the record",
  async ({ coin, hours: h, end }, api) => {
    const sp = span(h, end);
    const st = end ? (h <= 24 ? 10 : h <= 72 ? 60 : 1440) : (h > 72 ? 1440 : 60);
    const b = await api.get(coin ? `/draw/${coin}` : "/draw", { ...sp, step: st });
    let { history, history_step_min, markets, ...rest } = b;
    const past = end && Date.now() - sp.to > 30 * 60e3, whole = !coin || /^(MARKET|CORE8|HIP3)$/i.test(coin);
    if (!past && markets) {
      const read = Object.entries(markets).filter(([, r]) => r && Number.isFinite(r.draw));
      if (read.length > DRAW_SHOWN) {
        rest.markets = Object.fromEntries(read.sort((a, c) => c[1].draw - a[1].draw).slice(0, DRAW_SHOWN));
        rest.markets_note = `The ${DRAW_SHOWN} most tense of ${read.length} markets with a reading. stray_brief ranks them all.`;
      } else rest.markets = markets;
    }
    if (past && whole) rest.markets_note = "Per-market readings exist for now only; ask stray_draw with each coin and the same end for the past.";
    if (end && Number.isFinite(rest.t) && sp.to - rest.t > 15 * 60e3) rest.reading_note = `The reading is from ${iso(rest.t)}, the first row of the last ${st}-minute step before end.`;
    return { ...rest, window: windowOf(sp), history: series({ fields: ["t", "draw"], rows: history }).rows.map(({ time, draw }) => ({ time, draw })), history_step_min };
  });

tool("stray_ranges", "Past ranges", "How far the market moved over past windows of the same length: percentiles (p10 to p90) of the move, and where the " +
  "latest window sits. Past ranges, not a forecast. For 'is this move unusual' across several windows at once, use stray_unusual.",
  { coin: anyCoin, window: z.union([1, 3, 7, 14, 30, 60, 90].map((n) => z.literal(n))).default(7).describe("Days: 1, 3, 7, 14, 30, 60 or 90. Default 7.") },
  "Hyperliquid daily closes", ({ coin, window }, api) => api.get(`/ranges/${coin}`, { window }));

tool("stray_depth", "Order-book depth", "US dollars resting on each side of the live Hyperliquid book within ±0.5%, ±1% and ±2% of mid. Updated every 5 seconds. " +
  "Answers 'how deep is the book'. For 'is that thin for the hour' or 'can it take $X', use stray_book_check; for every market at once, stray_snapshot.",
  { coin: anyCoin },
  (r) => (r.source === "live" ? "Hyperliquid live book" : "Stray's record, last minute (the live book did not answer)"),
  async ({ coin }, api) => { const b = await api.get(`/depth/${coin}`); return b.source === "live" ? b : { ...b, stale: true }; });

tool("stray_funding", "Funding", "Funding on Hyperliquid (hourly, since listing), or on Binance or Bybit (every 8 hours) where they list the market. " +
  "The summary ranks the latest rate " +
  "against all history, gives the annualized rate, who pays whom, what it costs per $10,000 of position per day, the sum over the window, " +
  "and how many hours the rate has kept its sign; recent rows follow. Positive = longs pay shorts.",
  { coin: anyCoin, venue: z.enum(["hyperliquid", "binance", "bybit"]).default("hyperliquid"), hours: hours(24, 24 * 366), end: endArg },
  (r) => `${r.venue === "hyperliquid" || !r.venue ? "Hyperliquid" : r.venue[0].toUpperCase() + r.venue.slice(1)} settled funding`,
  async ({ coin, venue, hours: h, end }, api) => {
    const sp = span(h, end);
    const s = series(await api.get(`/funding/${coin}`, { venue, ...sp }), { keep: 48 });
    const per = s.interval_hours ?? 1;                       // rows are per settlement period; the summary is hourly
    const rated = s.all.filter((o) => Number.isFinite(o.rate ?? o.rate_per_8h));
    if (!s.summary && !rated.length) {                       // a venue that doesn't list the market answers with no rows and no summary
      const name = venue[0].toUpperCase() + venue.slice(1);
      return { ...checkEmpty(s, sp), venue, window: windowOf(sp), summary: null,
        venue_note: `No funding rows from ${name} for ${s.coin ?? coin} in this window: ${name} may not list this market (or lists it under another name)` +
          (venue === "hyperliquid" ? "." : ", or the window is shorter than its 8-hour settlement.") };
    }
    const rates = rated.map((o) => o.rate ?? o.rate_per_8h);
    let same = 0;
    for (let i = rates.length - 1; i >= 0 && Math.sign(rates[i]) === Math.sign(rates[rates.length - 1]); i--) same++;
    const lastHourly = rates.length ? rates[rates.length - 1] / per : null;   // the window's last settlement, on the hourly scale
    const summary = {
      ...s.summary,
      window_last: rated.length ? { time: iso(rated[rated.length - 1].t), hourly: sig(lastHourly) } : null,
      longs_pay_shorts: lastHourly === null ? null : lastHourly > 0,
      cost_per_10k_usd_per_day: lastHourly === null ? null : round(lastHourly * 24 * 1e4, 2),
      settled_sum_window: round(sum(rates), 8),
      hours_same_sign: rates.length ? same * per : null,
      ...(rates.length && same === rates.length ? { hours_same_sign_note: "Every row in the window has this sign; it may run longer. Widen hours to see." } : {}),
      ...(end ? { summary_note: "latest_* and the percentile describe the most recent settlement, not this window. window_last, longs_pay_shorts, cost_per_10k_usd_per_day, settled_sum_window and hours_same_sign all follow the window." } : {}),
    };
    return { ...checkEmpty(s, sp), venue, window: windowOf(sp), summary };
  });

tool("stray_conditional", "When funding was like today", "Every day of the market's Hyperliquid funding history (since 2023 for the oldest " +
  "markets) is put into one of ten bands by its average hourly funding. Returns " +
  "today's band and the spread of moves over the N days that followed past days in that band, beside all days. Past, not a forecast. " +
  "Shows the spread of what followed, beside all days; if the two spreads look alike, say so.",
  { coin: anyCoin, horizon: z.union([1, 3, 7, 14, 30].map((n) => z.literal(n))).default(7).describe("Days after each past day: 1, 3, 7, 14 or 30. Default 7.") },
  "Hyperliquid daily funding and closes since 2023", ({ coin, horizon }, api) => api.get(`/conditional/${coin}`, { horizon }));

tool("stray_crowding", "Crowding", "Hyperliquid open interest in USD divided by USD resting within ±1% of mid: dollars of positions per dollar of book. " +
  "The latest reading's percentile ranks it against the window (default and maximum 7 days).", { coin: anyCoin, hours: hours(168, 168), end: endArg },
  "Hyperliquid open interest and live book, from Stray's record",
  async ({ coin, hours: h, end }, api) => {
    const sp = span(h, end);
    const b = await api.get(`/crowding/${coin}`, sp);
    const s = checkEmpty(series(b, { step: 60, keep: 24 }), sp);
    return { ...s, window: windowOf(sp), norm: { what: "every 10-minute reading in this window", period_hours: h, samples: (b.rows ?? []).length } };
  });

tool("stray_profile", "The typical day", "What is usual for each hour of the day (UTC): median depth within ±1% (both sides, USD), spread and " +
  "Hyperliquid volume per 10 minutes, over the last N days. Adds the current hour's row and the three thinnest and deepest hours. " +
  "Use it as the baseline for 'is the book thin right now' and 'when do books thin out'.",
  { coin: anyCoin, days: z.number().int().min(1).max(30).default(14).describe("Days of record to take medians over, 1 to 30. Default 14.") },
  "Stray's record, medians by UTC hour",
  async ({ coin, days }, api) => {
    const b = await api.get(`/profile/${coin}`, { days });
    const rows = (b.hours_utc ?? []).filter((r) => Number.isFinite(r.depth_1pct_usd));
    const hour = new Date().getUTCHours();
    const by = [...rows].sort((a, c) => a.depth_1pct_usd - c.depth_1pct_usd);
    const pick = (r) => ({ hour_utc: r.hour, depth_1pct_usd: r.depth_1pct_usd });
    return { ...b, current_hour_utc: hour, current_hour: rows.find((r) => r.hour === hour) ?? null,
      thinnest_hours: by.slice(0, 3).map(pick), deepest_hours: by.slice(-3).reverse().map(pick) };
  });

tool("stray_venues", "Hyperliquid vs Binance, Bybit, OKX", "The same market on Hyperliquid, Binance, Bybit and OKX side by side, where those venues " +
  "list it: USD within ±0.05% to ±2% of each venue's mid, " +
  "spread, funding and open interest, and Hyperliquid's share of the four venues' depth in the tightest bands. Each venue is measured against its " +
  "own mid; null means that venue's book doesn't reach the band (Binance and Bybit often stop near ±0.1% for BTC). Funding here is the venue's " +
  "current rate: per hour on Hyperliquid, per 8 hours elsewhere; stray_funding_venues puts them on one scale.",
  { coin: anyCoin, hours: hours(1, 168), step: step(10), end: endArg }, "Hyperliquid, Binance, Bybit and OKX books, from Stray's record",
  async ({ coin, hours: h, step: s, end }, api) => {
    const sp = span(h, end);
    return { ...checkEmpty(series(await api.get(`/venues/${coin}`, { ...sp, step: s }), { keep: 6 }), sp), window: windowOf(sp) };
  });

tool("stray_flow", "Trade flow", "Hyperliquid volume by aggressor side in USD, number of buys and sells, and the largest trade; liquidations on " +
  "Binance and Bybit by side (liq_long_usd = longs closed). Hyperliquid's own liquidations are not in this data. The summary totals the window: " +
  "buy share, net USD, the largest trade and its share, and the liquidation totals. For markets with a flow record (stray_markets shows which).",
  { coin: anyCoin, hours: hours(6, 168), step: step(60), end: endArg },
  "Hyperliquid trades; Binance and Bybit liquidations",
  async ({ coin, hours: h, step: s, end }, api) => {
    const sp = span(h, end);
    const out = checkEmpty(series(await api.get(`/flow/${coin}`, { ...sp, step: s })), sp);
    const all = out.all ?? [];
    const buy = sum(all.map((o) => o.buy_usd)), sell = sum(all.map((o) => o.sell_usd)), big = Math.max(0, ...all.map((o) => o.max_trade_usd ?? 0));
    const summary = all.length ? {
      volume_source: "Hyperliquid", buy_usd: buy, sell_usd: sell, buy_share: round(buy / (buy + sell)), net_usd: buy - sell,
      largest_trade_usd: big, largest_trade_share_of_volume: round(big / (buy + sell), 6),
      liq_source: "Binance and Bybit", liq_long_usd_total: sum(all.map((o) => o.liq_long_usd)), liq_short_usd_total: sum(all.map((o) => o.liq_short_usd)),
    } : null;
    return { ...out, window: windowOf(sp), summary };
  });

tool("stray_positioning", "Binance positioning", "Binance's open interest, share of accounts long, top traders' long share and taker buy/sell volume, " +
  "every 5 minutes (shown hourly by default), where Binance lists the market.", { coin: anyCoin, hours: hours(24, 24 * 31), step: step(60), end: endArg }, "Binance futures data",
  async ({ coin, hours: h, step: s, end }, api) => { const sp = span(h, end); return { ...checkEmpty(series(await api.get(`/positioning/${coin}`, sp), { step: s }), sp), window: windowOf(sp) }; });

tool("stray_whales", "Whale positioning", "Open perp positions of the top 1,500 Hyperliquid accounts by account value, totalled per coin: long, short and " +
  "net USD, accounts on each side, size-weighted leverage, and HLP's net position. Totals only; no wallets. The summary gives the long share, " +
  "net and gross USD now, and how they changed over 1 hour, 24 hours and 7 days where the window covers it (default window 7 days; rows show the newest 24). " +
  "Main-exchange markets where at least 5 of these accounts hold a position.",
  { coin: anyCoin, hours: hours(168, 24 * 31), step: step(60), end: endArg }, "Hyperliquid's largest accounts, from Stray's 10-minute sweep",
  async ({ coin, hours: h, step: s, end }, api) => {
    const sp = span(h, end);
    const out = checkEmpty(series(await api.get(`/whales/${coin}`, { ...sp, step: Math.max(10, s) }), { keep: 24 }), sp);
    const all = out.all ?? [];
    const read = (o) => ({ time: iso(o.t), long_share: round(o.long_usd / (o.long_usd + o.short_usd)), net_usd: o.net_usd, gross_usd: o.long_usd + o.short_usd });
    const last = all[all.length - 1];
    const back = (hrs) => {
      const target = last.t - hrs * HOUR;
      const o = all.reduce((best, x) => (Math.abs(x.t - target) < Math.abs(best.t - target) ? x : best), all[0]);
      if (o === last || Math.abs(o.t - target) > Math.max(0.1 * hrs * HOUR, 30 * 60e3)) return null;   // the window must reach back that far
      const a = read(o), b = read(last);
      return { from: a.time, long_share_from: a.long_share, long_share_change: round(b.long_share - a.long_share), net_usd_from: a.net_usd, net_usd_change: b.net_usd - a.net_usd };
    };
    const summary = last ? { now: read(last), change: { "1h": back(1), "24h": back(24), "7d": back(168) } } : null;
    return { ...out, window: windowOf(sp), summary };
  });

tool("stray_liqmap", "Liquidation map", "Where the top Hyperliquid accounts' positions get liquidated, by distance from the mark, in USD of position value, " +
  "grouped 0-2%, 2-5%, 5-10%, 10-20% and 20-50% below and above, with the price at each edge. A sample of the largest accounts, not every position. " +
  "Main-exchange markets where at least 5 of these accounts hold a position. For these levels next to the resting book, use stray_book_check.",
  { coin: anyCoin, detail: z.boolean().default(false).describe("Also return the 0.5% bands from -50% to +50%.") },
  "Hyperliquid's largest accounts, from Stray's 10-minute sweep",
  async ({ coin, detail }, api) => {
    const { map, ...b } = await api.get(`/liqmap/${coin}`);
    const priced = (xs) => (xs ?? []).map((x) => ({ ...x, from_price: sig(b.mark * (1 + x.from_pct / 100)), to_price: sig(b.mark * (1 + x.to_pct / 100)) }));
    const out = { ...b, bands: b.bands ? { below: priced(b.bands.below), above: priced(b.bands.above) } : b.bands, sample_note: LIQ_SAMPLE };
    return detail ? { ...out, map } : out;
  });

tool("stray_implied", "Implied vs realized volatility", "Deribit's implied volatility index beside realized volatility from Hyperliquid daily closes, " +
  "the size of a one-standard-deviation move each figure corresponds to over 1, 7 and 30 days (a measure of size, not a call), and where implied ranks against every day since 2021.", { coin: z.enum(["BTC", "ETH"]) },
  "Deribit volatility index; Hyperliquid daily closes",
  async ({ coin }, api) => series(await api.get(`/implied/${coin}`), { keep: 7 }));

tool("stray_basis", "HYPE spot-perp basis", "HYPE's perp mark against HYPE/USDC spot on Hyperliquid, in basis points (positive = perp above spot), with " +
  "funding, circulating supply and spot volume.", { hours: hours(24, 24 * 31), step: step(60), end: endArg }, "Hyperliquid perp and spot, from Stray's record",
  async ({ hours: h, step: s, end }, api) => { const sp = span(h, end); return { ...checkEmpty(series(await api.get("/basis/HYPE", { ...sp, step: s })), sp), window: windowOf(sp) }; });

tool("stray_correlation", "Correlation", "Correlation of daily returns over 30, 90 or 180 days, as a matrix in the order of coins: BTC, ETH, HYPE, " +
  "SOL, XRP, DOGE, BNB and SUI by default, or 2 to 20 markets you name.",
  { window: z.union([30, 90, 180].map((n) => z.literal(n))).default(30),
    coins: z.array(anyCoin).min(2).max(20).optional().describe("2 to 20 markets by their Hyperliquid names. Default BTC, ETH, HYPE, SOL, XRP, DOGE, BNB and SUI.") },
  "Hyperliquid daily closes", ({ window, coins }, api) => api.get("/correlation", { window, coins: coins?.join(",") }));

tool("stray_liquidity", "Top of book", "Ten-minute medians of the top of the Hyperliquid book: spread in basis points and USD in the top 5 and top 20 levels " +
  "on each side.", { coin: anyCoin, hours: hours(24, 24 * 366), step: step(60), end: endArg }, "Hyperliquid book, ten-minute medians",
  async ({ coin, hours: h, step: s, end }, api) => { const sp = span(h, end); return { ...checkEmpty(series(await api.get(`/liquidity/${coin}`, sp), { step: s }), sp), window: windowOf(sp) }; });

tool("stray_history", "Stray's record", "Stray's own minute-by-minute record of a market: mark, oracle, hourly funding, open interest in coins, and USD " +
  "resting within ±0.05% to ±2% of mid on each side. With `end`, any past window since Stray began recording that market " +
  "(each market's own date is in stray_markets).", { coin: anyCoin, hours: hours(24, 168), step: step(60), end: endArg },
  "Stray's minute record of Hyperliquid",
  async ({ coin, hours: h, step: s, end }, api) => { const sp = span(h, end); return { ...checkEmpty(series(await api.get(`/history/${coin}`, { ...sp, step: s })), sp), window: windowOf(sp) }; });

tool("stray_snapshot", "Every market, newest minute", "The newest recorded minute of every market Stray records, in one call: mark, mid, oracle, " +
  "hourly funding, open interest (in coins and USD), 24-hour volume, premium, USD resting within ±0.5%, ±1% and ±2% of mid (null where no " +
  "saved book reaches the band), spread, and the market's Draw where one is published. Sort by open interest, volume, funding, premium, spread, " +
  "depth within 1%, the Draw or name; keep the main exchange, one HIP-3 exchange or a list of markets. Answers 'which markets have the most " +
  "open interest, the highest funding or the widest spread right now'. One API call however many markets it returns. For one market's live book, " +
  "use stray_depth.",
  { sort: z.enum(["oi_usd", "vol24", "funding", "premium", "spread_bps", "depth_1pct", "draw", "name"]).default("oi_usd")
      .describe("oi_usd (default), vol24, funding, premium, spread_bps, depth_1pct (USD within 1%, both sides), draw or name."),
    order: z.enum(["desc", "asc"]).default("desc").describe("desc (default: largest first) or asc. Markets without the value come last either way."),
    limit: z.number().int().min(1).max(200).default(25).describe("How many markets to return, 1 to 200. Default 25. One call either way."),
    dex: z.string().regex(/^[A-Za-z0-9]{1,12}$/, "main, or an exchange name like xyz").optional()
      .describe('"main" for the main exchange, or a HIP-3 exchange by the part of its names before the colon (e.g. "xyz").'),
    coins: z.array(anyCoin).min(1).max(50).optional().describe("Only these markets, by their Hyperliquid names.") },
  "Stray's minute record of Hyperliquid",
  async ({ sort, order, limit, dex, coins }, api) => {
    const b = await api.get("/snapshot", { sort, order, limit, dex, coins: coins?.join(","), kind: "perp" });   // the record's snapshot carries a spot row too
    const out = b.stale ? { ...b, stale_note: `This minute is ${b.age_s} s old: Stray's record is behind.` } : b;
    if (dex && dex !== "main" && !b.count) out.dex_note = `No markets on a dex written "${dex}". Dex names are exact (e.g. xyz); stray_markets with match "${dex.toLowerCase()}:" lists them.`;
    return out;
  });

// ── composed tools: the comparison already made ─────────────────────────────────────────────────────────────────

const tightest = (side, usdWithin, usd) => {
  for (const b of BANDS) {
    const v = usdWithin?.[b]?.[side];
    if (Number.isFinite(v) && v >= usd) return { covered_within: b, band_usd: v, share_of_band: round(usd / v) };
  }
  return { covered_within: "beyond 2%", band_usd: usdWithin?.["2%"]?.[side] ?? null, share_of_band: null };
};
const median = (xs) => { const s = xs.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };

tool("stray_book_check", "Book check: the exit, the size, the hour",
  "Answers 'how crowded is the exit', 'is the book thin for this hour' and 'can the book take $X' in one read. Returns the live book within " +
  "±0.5/1/2% of mid; the usual depth for this UTC hour (median over 14 days) and the ratio now/usual; with `usd`, the tightest band whose resting " +
  "orders cover that size on each side (selling meets bids, buying meets asks); dollars of open positions per dollar of book and its 7-day " +
  "percentile; and liquidation levels within 5% of the mark from the largest accounts. Resting orders can be pulled, so this is not a fill price. " +
  "Makes 4 API calls; 3 for a HIP-3 market (liquidation levels are recorded for main-exchange markets only), 4 when its usual hour has to " +
  "come from a week of the minute record. An unknown market name costs 1.",
  { coin: anyCoin, usd: z.number().positive().max(1e10).optional().describe("A position size in US dollars to check against the book."),
    side: z.enum(["both", "sell", "buy"]).default("both").describe("Which side of the size to check: sell (into bids), buy (into asks) or both.") },
  "Hyperliquid live book; Stray's record",
  async ({ coin: raw, usd, side }, api) => {
    const depth = await api.get(`/depth/${raw}`);                   // first, so a name the API doesn't know costs one call, not four
    const coin = depth.coin ?? raw, opt = (p) => p.then((v) => ({ v }), (e) => ({ e }));   // the rest are optional: a miss is reported, not fatal
    const [profR, crowdR, liqR] = await Promise.all([
      opt(api.get(`/profile/${coin}`, { days: 14 })),
      opt(api.get(`/crowding/${coin}`, span(168))),
      isHip3(coin) ? null : opt(api.get(`/liqmap/${coin}`)),
    ]);
    const w = depth.usd_within ?? {};
    const now1 = (w["1%"]?.bids ?? NaN) + (w["1%"]?.asks ?? NaN);
    const hour = new Date(Date.parse(depth.as_of) || Date.now()).getUTCHours();
    let usual;
    if (profR.v) {
      const row = (profR.v.hours_utc ?? []).find((r) => r.hour === hour);
      usual = { hour_utc: hour, median_usd_within_1pct: row?.depth_1pct_usd ?? null, period_days: 14, source: "Stray's record, median by UTC hour" };
    } else if (profR.e.status === 404 && isHip3(coin)) {
      // a HIP-3 market from the first recorder has its minute record but no hourly profile yet: take the usual hour from
      // a week of that record, one reading an hour (one more call)
      const histR = await opt(api.get(`/history/${coin}`, { ...span(168), step: 60 }));
      if (histR.v) {
        const rows = series(histR.v).all.filter((o) => new Date(o.t).getUTCHours() === hour && Number.isFinite(o.bid_1) && Number.isFinite(o.ask_1)).map((o) => o.bid_1 + o.ask_1);
        usual = { hour_utc: hour, median_usd_within_1pct: median(rows), samples: rows.length, period_days: 7, source: "Stray's record, one reading per hour" };
      } else usual = { hour_utc: hour, error: scrub(histR.e.message) };
    } else usual = { hour_utc: hour, error: scrub(profR.e.message) };
    if (!usual.error) usual.vs_norm = Number.isFinite(now1) && usual.median_usd_within_1pct ? round(now1 / usual.median_usd_within_1pct, 3) : null;
    const out = {
      coin, mid: depth.mid,
      book: { as_of: depth.as_of, source: depth.source === "live" ? "Hyperliquid live book" : "Stray's record, last minute", usd_within: w },
      usual_hour: usual,
    };
    if (usd) {
      out.size = { usd, caveat: "Resting orders at the book's as_of; they can be pulled or added to. Not a fill price." };
      if (side !== "buy") out.size.sell = { against: "bids", ...tightest("bids", w, usd) };
      if (side !== "sell") out.size.buy = { against: "asks", ...tightest("asks", w, usd) };
    }
    const crowd = crowdR?.v, liq = liqR?.v;
    if (crowdR?.e) out.positions_per_book_dollar = { error: scrub(crowdR.e.message) };
    if (liqR?.e) out.liquidations_within_5pct = { error: scrub(liqR.e.message) };
    if (crowd) {
      out.positions_per_book_dollar = { value: crowd.latest?.ratio ?? null, percentile: crowd.latest?.percentile ?? null, period_days: 7, as_of: iso(crowd.latest?.t),
        source: "Hyperliquid open interest over USD within ±1%" };
    }
    if (liq) {
      const band = (list, a, b) => (list ?? []).find((x) => {
        const lo = Math.min(Math.abs(x.from_pct), Math.abs(x.to_pct)), hi = Math.max(Math.abs(x.from_pct), Math.abs(x.to_pct));
        return lo === a && hi === b;
      })?.usd ?? null;
      const bl = liq.bands?.below, ab = liq.bands?.above;
      out.liquidations_within_5pct = {
        as_of: iso(liq.t), mark: liq.mark, sample: LIQ_SAMPLE,
        below_0_2pct_usd: band(bl, 0, 2), below_2_5pct_usd: band(bl, 2, 5), above_0_2pct_usd: band(ab, 0, 2), above_2_5pct_usd: band(ab, 2, 5),
        book_within_2pct_usd: { bids: w["2%"]?.bids ?? null, asks: w["2%"]?.asks ?? null },
        note: "Levels below the mark are longs' (forced sells into bids); above are shorts' (forced buys into asks). The book is only measured to ±2%.",
      };
    }
    if (isHip3(coin)) out.omitted = "Liquidation levels are recorded for main-exchange markets only.";
    return { as_of: depth.as_of, ...out };
  });

tool("stray_unusual", "Is this move unusual?",
  "Where the latest move sits among every past window of the same length, for up to three window lengths at once (default 1, 7 and 30 days): " +
  "the move, its percentile, p10 to p90, and whether it is inside the middle 80%. For BTC and ETH, adds implied against realized volatility " +
  "and implied's percentile since 2021. Makes one API call per window, plus one for BTC or ETH (a market the API refuses, unknown or delisted, costs 1).",
  { coin: anyCoin, windows: z.array(z.union([1, 3, 7, 14, 30, 60, 90].map((n) => z.literal(n)))).min(1).max(3).default([1, 7, 30])
      .describe("Window lengths in days (1, 3, 7, 14, 30, 60 or 90), up to three. Default [1, 7, 30].") },
  "Hyperliquid closes",
  async ({ coin: raw, windows }, api) => {
    const ws = [...new Set(windows)];
    const settle = (p) => p.then((v) => ({ v }), (e) => ({ e }));             // one failed read doesn't sink the others
    const first = await settle(api.get(`/ranges/${raw}`, { window: ws[0] }));   // first, so a name the API doesn't know costs one call
    // a refusal the other windows would get too (unknown or delisted market, key, plan) fails now; a 429 or 5xx is per call
    if (first.e && first.e.status >= 400 && first.e.status < 500 && first.e.status !== 429) throw first.e;
    const coin = first.v?.coin ?? raw, vol = /^(BTC|ETH)$/i.test(coin) ? coin.toUpperCase() : null;
    const [rest, impliedR] = await Promise.all([
      Promise.all(ws.slice(1).map((window) => settle(api.get(`/ranges/${coin}`, { window })))),
      vol ? settle(api.get(`/implied/${vol}`)) : null,
    ]);
    const got = [first, ...rest];
    if (got.every((g) => g.e)) throw got[0].e;
    const ranges = got.filter((g) => g.v).map((g) => g.v), implied = impliedR?.v;
    const out = {
      coin,
      windows: ranges.map((r) => ({ window_days: r.window_days, latest_move: r.latest, latest_percentile: r.latest_percentile,
        p10: r.p10, p25: r.p25, p50: r.p50, p75: r.p75, p90: r.p90, samples: r.samples,
        inside_p10_p90: Number.isFinite(r.latest_percentile) ? r.latest_percentile >= 10 && r.latest_percentile <= 90 : null, source: r.source, as_of: r.as_of }))
        .concat(got.map((g, i) => (g.e ? { window_days: ws[i], error: scrub(g.e.message) } : null)).filter(Boolean)),
      norm: { what: "every past window of the same length (overlapping windows; 1- and 3-day from 4-hour closes, longer from daily closes)", samples: Math.min(...ranges.map((r) => r.samples ?? 0)) },
    };
    if (impliedR?.e) out.volatility = { error: scrub(impliedR.e.message) };
    if (implied?.summary) {
      const s = implied.summary;
      out.volatility = { implied_annual_pct: s.implied_annual_pct, implied_percentile: s.implied_percentile, implied_since: s.implied_since,
        realized_annual_pct: s.realized_annual_pct, ratio_implied_to_realized_30d: s.ratio_implied_to_realized_30d, source: "Deribit volatility index; Hyperliquid daily closes" };
    }
    return { as_of: ranges[0]?.as_of, ...out };
  });

tool("stray_oi_change", "Open interest and price changes",
  "Answers 'are positions being opened or closed into this move': the change in mark price and in open interest (in coins, so price moves " +
  "don't count as new positions) over 1 hour, 4 hours, 24 hours and 7 days, from Stray's minute record, plus the latest hourly funding. " +
  "Changes are fractions (0.012 = 1.2%). Works for main-exchange and HIP-3 markets.",
  { coin: anyCoin, end: endArg }, "Stray's minute record of Hyperliquid",
  async ({ coin: raw, end }, api) => {
    const sp = span(168, end), b = await api.get(`/history/${raw}`, { ...sp, step: 60 }), coin = b.coin ?? raw;
    const rows = series(b).all.filter((o) => Number.isFinite(o.mark) && Number.isFinite(o.oi));
    if (!rows.length) throw new Error("No record for that market in that window.");
    const last = rows[rows.length - 1];
    const back = (hrs) => {
      const target = last.t - hrs * HOUR;
      const o = rows.reduce((best, x) => (Math.abs(x.t - target) < Math.abs(best.t - target) ? x : best), rows[0]);
      if (o === last || Math.abs(o.t - target) > Math.max(0.1 * hrs * HOUR, 30 * 60e3)) return { note: "The record doesn't reach back that far in this window." };
      return { from: iso(o.t), to: iso(last.t), mark_from: o.mark, mark_to: last.mark, mark_change: round(last.mark / o.mark - 1, 5),
        oi_coins_from: sig(o.oi, 8), oi_coins_to: sig(last.oi, 8), oi_change: round(last.oi / o.oi - 1, 5) };
    };
    return { as_of: iso(last.t), coin, window: windowOf(sp), changes: { "1h": back(1), "4h": back(4), "24h": back(24), "7d": back(168) },
      funding_latest_hourly: last.funding ?? null };
  });

tool("stray_funding_venues", "Funding across venues",
  "Answers 'is the funding gap between Hyperliquid and the other venues real': each venue's current rate as an hourly equivalent and annualized " +
  "(Hyperliquid settles hourly; Binance, Bybit and OKX every 8 hours, divided by 8 here), each venue's gap to Hyperliquid, and how many hours " +
  "that gap has kept its sign in the window; plus the next funding rates Hyperliquid publishes for Binance and Bybit. Positive = longs pay shorts. " +
  "For markets that Binance, Bybit or OKX also list.",
  { coin: anyCoin, hours: hours(24, 168), end: endArg }, "Hyperliquid, Binance, Bybit and OKX funding, from Stray's record",
  async ({ coin, hours: h, end }, api) => {
    const sp = span(h, end);
    const rows = series(await api.get(`/venues/${coin}`, { ...sp, step: 60 })).all;
    if (!rows.length) throw new Error("No venue rows in that window.");
    const last = rows[rows.length - 1];
    const pred = last.predicted_funding ?? {};
    const interval = { hyperliquid: 1, binance: pred.BinPerp?.[1] ?? 8, bybit: pred.BybitPerp?.[1] ?? 8, okx: 8 };
    const hourly = (row, v) => (Number.isFinite(row?.[v]?.funding) ? row[v].funding / interval[v] : null);
    const venues = {};
    for (const v of ["hyperliquid", "binance", "bybit", "okx"]) {
      const f = hourly(last, v);
      const entry = { funding_hourly: sig(f), funding_annualized: f === null ? null : round(f * 24 * 365), settles_every_hours: interval[v],
        ...(v === "okx" ? { interval_note: "assumed 8 hours (OKX's interval isn't in the record)" } : v !== "hyperliquid" ? { interval_note: pred[v === "binance" ? "BinPerp" : "BybitPerp"] ? "as Hyperliquid publishes it" : "assumed 8 hours" } : {}) };
      if (v !== "hyperliquid") {
        const gap = (row) => { const a = hourly(row, v), b = hourly(row, "hyperliquid"); return a === null || b === null ? null : a - b; };
        const g = gap(last);
        let same = 0;
        for (let i = rows.length - 1; i >= 0; i--) { const x = gap(rows[i]); if (x === null || g === null || Math.sign(x) !== Math.sign(g)) break; same++; }
        Object.assign(entry, { gap_vs_hyperliquid_hourly: sig(g), gap_vs_hyperliquid_annualized: g === null ? null : round(g * 24 * 365),
          gap_same_sign_hours: g === null ? null : same, ...(g !== null && same === rows.length ? { gap_same_sign_note: "The whole window; widen hours to see further." } : {}) });
      }
      venues[v] = entry;
    }
    const next = Object.fromEntries(Object.entries(pred).filter(([, v]) => Array.isArray(v) && Number.isFinite(v[0]) && v[1] > 0)
      .map(([k, [rate, every]]) => [k, { rate_per_period: rate, every_hours: every, hourly: sig(rate / every) }]));
    return { as_of: iso(last.t), coin, window: windowOf(sp), venues, next_funding_published_by_hyperliquid: next };
  });

const STALE_DRAW = 30 * 60e3;
tool("stray_brief", "The market in one read",
  "The whole market's Draw and band, its change over 24 hours, every market with a published Draw ranked by it (the most tense listed), and for " +
  "the top one to three the seven components with their inputs. Answers 'what is stretched right now' across markets. Makes 2 API calls " +
  "(the whole market's Draw, and the snapshot of every market for the ranking) plus one per market in `top` (default 2).",
  { top: z.number().int().min(1).max(3).default(2).describe("How many of the most tense markets to break down, 1 to 3. Default 2."),
    show: z.number().int().min(1).max(50).default(10).describe("How many ranked markets to list, 1 to 50. Default 10.") },
  "Stray's Draw, computed every 10 minutes from the record",
  async ({ top, show }, api) => {
    const settle = (p) => p.then((v) => ({ v }), (e) => ({ e }));
    const [m, snapR] = await Promise.all([api.get("/draw", { ...span(24), step: 60 }), settle(api.get("/snapshot", { sort: "draw", kind: "perp" }))]);
    let readings, without = null, ranking_note;
    const stale = [];
    if (Array.isArray(snapR.v?.markets)) {                         // every market's newest published reading, from one call
      const at = Number.isFinite(snapR.v.t) ? snapR.v.t : Date.now();
      readings = []; without = 0;
      for (const x of snapR.v.markets) {
        const d = x.draw;
        if (!d || !Number.isFinite(d.draw)) { without++; continue; }
        if (Number.isFinite(d.t) && at - d.t > STALE_DRAW) { stale.push(x.coin); continue; }
        readings.push({ coin: x.coin, draw: d.draw, band: d.band, as_of: iso(d.t) });
      }
    } else {                                                       // no snapshot: rank the markets the whole market's Draw lists
      readings = Object.entries(m.markets ?? {}).filter(([, r]) => r && Number.isFinite(r.draw)).map(([coin, r]) => ({ coin, draw: r.draw, band: r.band }));
      ranking_note = `The snapshot didn't answer (${scrub(snapR.e?.message ?? "no market list")}), so this ranks only the markets in the whole market's Draw.`;
    }
    readings.sort((a, b) => b.draw - a.draw);
    for (const r of readings) if (Number.isFinite(m.weights?.[r.coin])) r.weight_in_market = m.weights[r.coin];
    const parts = await Promise.all(readings.slice(0, top).map((r) => settle(api.get(`/draw/${r.coin}`, { ...span(1), step: 60 }))));
    const first = m.history?.[0]?.[1], latest = m.draw;
    return {
      as_of: iso(m.t), market: { draw: m.draw, band: m.band, draw_24h_ago: first ?? null, change_24h: Number.isFinite(first) ? round(latest - first, 1) : null },
      ranked: readings.slice(0, show), ranked_of: readings.length,
      ...(readings.length > show ? { ranked_note: `The ${show} most tense of ${readings.length} markets with a reading.` } : {}),
      ...(without !== null ? { without_reading: without, without_reading_note: "Markets with no published Draw yet: a market's Draw is published after 7 days of record." } : {}),
      ...(stale.length ? { stale_readings: stale.slice(0, 20), stale_count: stale.length, stale_note: "Readings over 30 minutes older than the snapshot, left out of the ranking." } : {}),
      ...(ranking_note ? { ranking_note } : {}),
      breakdown: parts.map((p, i) => (p.v ? { coin: p.v.coin, draw: p.v.draw, band: p.v.band, components: p.v.components, inputs: p.v.inputs, as_of: iso(p.v.t) }
        : { coin: readings[i].coin, error: scrub(p.e.message) })),
      bands: m.bands, method: m.method,
    };
  });

// ── outcome markets (HIP-4): market data only ───────────────────────────────────────────────────────────────────

const PRICE_NOTE = "mid is the market's price for the first side (sides[0]), 0 to 1 in the quote token; spread_c is in cents. " +
  "These are prices on Hyperliquid's market, not a probability Stray assigns.";
const SETTLE_NOTE = "settleFraction is what each contract of the first side (sides[0]) paid at settlement, 0 to 1 in the quote token; " +
  "each contract of the second side paid 1 minus that.";
const outcomeId = z.number().int().min(0).max(999_999_999).describe("The outcome's id, a whole number (from stray_outcomes or stray_settlements).");
const venueArg = z.string().regex(/^[A-Za-z0-9_-]{1,32}$/, "a venue's name").describe("A venue's name (the outcome's deployer), as stray_outcomes shows it.");
// expiry as the API gives it: Unix ms, an ISO time, or a template's YYYYMMDD-HHMM (UTC)
const toMs = (x) => (typeof x === "number" ? x : typeof x !== "string" ? NaN
  : /^\d{8}-\d{4}$/.test(x) ? Date.UTC(+x.slice(0, 4), +x.slice(4, 6) - 1, +x.slice(6, 8), +x.slice(9, 11), +x.slice(11, 13)) : Date.parse(x));
const timed = (o) => ({ ...o, ...(typeof o.expiry === "number" ? { expiry_time: iso(o.expiry) } : {}), ...(Number.isFinite(o.book_t) ? { book_time: iso(o.book_t) } : {}) });

tool("stray_outcomes", "Outcome markets open now",
  "Hyperliquid's outcome markets (HIP-4) open now, from Stray's minute record: each outcome's id, name, venue (the deployer that lists it), " +
  "side names, quote token, expiry and template fields, with the market's price (mid, the first side's price, 0 to 1 in the quote token) and the " +
  "spread in cents. Market data only: a mid is the market's price, not a probability Stray assigns. Filter by venue or by words in the name or " +
  "fields; soonest expiry first. One API call.",
  { venue: venueArg.optional(),
    match: z.string().min(1).max(40).optional().describe("Words to look for in the outcome's name or template fields, e.g. BTC."),
    limit: z.number().int().min(1).max(200).default(50).describe("How many to return, 1 to 200. Default 50.") },
  "Hyperliquid's outcome markets (HIP-4), from Stray's minute record",
  async ({ venue, match, limit }, api) => {
    const b = await api.get("/outcomes");
    const all = Array.isArray(b.outcomes) ? b.outcomes : [];
    const words = (match ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    const hits = all.filter((o) => (!venue || String(o.venue ?? "").toLowerCase() === venue.toLowerCase())
      && words.every((w) => `${o.name ?? ""} ${JSON.stringify(o.fields ?? {})}`.toLowerCase().includes(w)));
    const by = (o) => { const ms = toMs(o.expiry); return Number.isFinite(ms) ? ms : Infinity; };
    hits.sort((a, c) => by(a) - by(c) || a.outcome - c.outcome);
    const venues = {};
    for (const o of all) { const k = o.venue || "(no venue)"; venues[k] = (venues[k] ?? 0) + 1; }
    const shown = hits.slice(0, limit).map(timed);
    return { as_of: iso(b.t) ?? undefined, open: all.length, open_by_venue: venues, matched: hits.length, outcomes: shown,
      ...(hits.length > shown.length ? { rows_note: `Showing ${shown.length} of ${hits.length}, soonest expiry first. Narrow with venue or match, or raise limit.` } : {}),
      price_note: PRICE_NOTE };
  });

tool("stray_outcome", "One outcome market",
  "One outcome market by id: its name, venue, sides, quote token, expiry and template fields; whether it is active or settled, and the settlement " +
  "if there is one (settleFraction: what each contract of the first side paid, 0 to 1 in the quote token; the second side paid 1 minus that); " +
  "and when Stray's record of it starts. With book: its recorded book over a window (at most 7 days a call; a settled outcome's window ends at " +
  "its expiry unless you set end): each side's mid (mid, mid1), the spread in cents, and the amount resting within 1, 2 and 5 cents of the mid " +
  "on each side (in the quote token), with the window's first, last, low and high mid. A mid is the market's price, not a probability Stray " +
  "assigns. 1 API call, 2 with book.",
  { id: outcomeId, book: z.boolean().default(false).describe("Also return the recorded book over a window."),
    hours: hours(24, 168), step: step(60), end: endArg },
  "Hyperliquid's outcome markets (HIP-4), from Stray's record",
  async ({ id, book, hours: h, step: s, end }, api) => {
    const d = timed(await api.get(`/outcomes/${id}`));
    if (Number.isFinite(d.settlement?.archived)) d.settlement = { ...d.settlement, archived_time: iso(d.settlement.archived) };
    const at = iso(d.t) ?? d.book_time;
    if (!book) return { ...(at ? { as_of: at } : {}), ...d, price_note: PRICE_NOTE, ...(d.settlement ? { settle_note: SETTLE_NOTE } : {}) };
    // a settled outcome's book stops at its expiry; archived is when Stray's archive saved the result (for the backfill,
    // days or months later), so it only stands in when there is no expiry
    const settledAt = d.status === "settled" || d.settlement ? Math.min(...[toMs(d.expiry), d.settlement?.archived].filter(Number.isFinite)) : NaN;
    const sp = span(h, end ?? (Number.isFinite(settledAt) && settledAt < Date.now() ? iso(settledAt) : undefined));
    const b = await api.get(`/outcomes/${id}/book`, { ...sp, step: s });
    const s0 = series(b);
    s0.recording_since = b.recording_since ?? d.recording_since;     // so a window before the record says where it starts
    const rows = checkEmpty(s0, sp);
    const mids = s0.all.filter((o) => Number.isFinite(o.mid));
    const pt = (o) => (o ? { time: iso(o.t), mid: o.mid } : null);
    const low = mids.reduce((a, o) => (!a || o.mid < a.mid ? o : a), null), high = mids.reduce((a, o) => (!a || o.mid > a.mid ? o : a), null);
    const summary = mids.length ? { first: pt(mids[0]), last: pt(mids.at(-1)), low: pt(low), high: pt(high),
      spread_c_median: median(mids.map((o) => o.spread_c)) } : null;
    const { recording_since: _r, ...bookOut } = rows;
    return { as_of: mids.length ? iso(mids.at(-1).t) : at, outcome: d, window: windowOf(sp), book: { ...bookOut, summary },
      price_note: PRICE_NOTE, ...(d.settlement ? { settle_note: SETTLE_NOTE } : {}) };
  });

tool("stray_settlements", "Outcome settlements",
  "Stray's durable copy of Hyperliquid's outcome settlements, in order of outcome id, back to the first outcome (May 2026): each settled " +
  "outcome's id, venue, name, settleFraction (what each contract of the first side paid, 0 to 1 in the quote token; the second side paid 1 minus " +
  "that), details, when Stray archived it, and its source (Stray's live collector, or the backfill from outcome 0). Filter by venue; page with " +
  "after (pass the response's next). Outcomes don't settle in id order, so a lower id can join the archive after you've paged past it. " +
  "Hyperliquid's API holds these too: this is an independent copy, not the only record. One API call.",
  { venue: venueArg.optional(),
    after: z.number().int().min(0).max(999_999_999).optional().describe("Only outcomes with ids after this one: the previous page's next."),
    limit: z.number().int().min(1).max(500).default(50).describe("How many, 1 to 500. Default 50.") },
  "Stray's settlement archive, a copy of Hyperliquid's outcome settlements",
  async ({ venue, after, limit }, api) => {
    const b = await api.get("/settlements", { venue, after, limit });
    const rows = (b.settlements ?? []).map((x) => ({ ...x, ...(Number.isFinite(x.archived) ? { archived_time: iso(x.archived) } : {}) }));
    const none = venue && after == null && !rows.length;
    return { as_of: iso(b.t) ?? new Date().toISOString(), ...b, settlements: rows,
      next_note: none ? `No settlements for a venue written "${venue}". Venue names are exact here, case included; stray_outcomes shows them.`
        : b.next == null ? "The end of the archive for this filter." : "More: call again with after set to next.", settle_note: SETTLE_NOTE };
  });

tool("stray_outcome_venues", "Outcome venues by day",
  "Activity on Hyperliquid's outcome markets by venue (the outcome's deployer) and closed UTC day, over the last `days`: outcomes listed, traded " +
  "and settled, prints, and three volumes in the quote token: face (contracts traded, each at its face value of 1), cash (what the taking side " +
  "paid, Stray's own method) and yes-side (the first side's price times contracts for every print, as some trackers count). Adds each venue's " +
  "totals over the window. The response carries each definition. Volume counts every print, including a venue's own trading. One API call.",
  { days: z.number().int().min(1).max(30).default(7).describe("Closed UTC days back, 1 to 30. Default 7.") },
  "Stray's record of Hyperliquid's outcome trades and settlements",
  async ({ days }, api) => {
    const b = await api.get("/outcome-venues", { days });
    // the documented shape is flat rows; a body nested by day ({days: [{day, venues, total}]}) is read the same way
    const { rows: flat, days: d, ...rest } = b;
    const rows = Array.isArray(flat) ? flat : Array.isArray(d) ? d.flatMap((x) => (x.venues ?? []).map((v) => ({ day: x.day, ...v }))) : [];
    const by = {};
    for (const r of rows) {
      const k = r.venue ?? "(no venue)", v = (by[k] ??= { days: 0, prints: 0, face: 0, cash: 0, yes_side: 0 });
      v.days++;
      for (const f of ["prints", "face", "cash", "yes_side"]) v[f] += Number.isFinite(Number(r[f])) ? Number(r[f]) : 0;
    }
    const totals = Object.entries(by).map(([venue, v]) => ({ venue, ...v, face: round(v.face, 2), cash: round(v.cash, 2), yes_side: round(v.yes_side, 2) }))
      .sort((a, c) => c.face - a.face);
    const last = rows.map((r) => Date.parse(r.day)).filter(Number.isFinite).reduce((a, x) => Math.max(a, x), -Infinity);
    return { as_of: iso(b.t) ?? (Number.isFinite(last) ? iso(last + 24 * HOUR - 1e3) : new Date().toISOString()), ...rest,
      days: Array.isArray(d) ? d.length : d ?? days, rows, by_venue: totals,
      totals_note: "Each venue's sums over the window's closed UTC days, largest face volume first; listed, traded and settled are per day, so they aren't summed." };
  });

// ── prompts: the common questions, ready to ask ─────────────────────────────────────────────────────────────────

const CLOSE = "Report what the record shows, with the time of each number and what it is compared with. Do not say what price will do. " +
  "If asked, say Stray records what markets have done.";
function prompt(name, title, description, argsSchema, text) {
  server.registerPrompt(name, { title, description, argsSchema }, (a) => ({ messages: [{ role: "user", content: { type: "text", text: `${text(a)}\n\n${CLOSE}` } }] }));
}
const coinArg = z.string().describe('A market by its Hyperliquid name, e.g. "BTC", "kPEPE" or "xyz:NVDA"');

prompt("exit", "How crowded is the exit?", "The book near the price against the usual hour, positions per dollar of book, and liquidation levels nearby.",
  { coin: coinArg, usd: z.string().optional().describe("Optional position size in USD") },
  ({ coin, usd }) => `How crowded is the exit on ${coin}? Use stray_book_check${usd ? ` with usd ${usd}` : ""}: how much resting book sits near the price on each ` +
    "side against the usual depth for this hour, how many dollars of positions there are per dollar of book, and how much is set to liquidate within 5% of the mark.");
prompt("unusual", "Is this move unusual?", "The latest 1-, 7- and 30-day moves against every past window of the same length.", { coin: coinArg },
  ({ coin }) => `Is ${coin}'s recent move unusual? Use stray_unusual and say where each window's move sits among past windows of the same length.`);
prompt("pressure", "Which conditions are unusual right now?", "The measured conditions on a market that sit at unusual levels now, and how unusual each is.", { coin: coinArg },
  ({ coin }) => `Which measured conditions on ${coin} are at unusual levels right now? Use stray_draw with the coin for its seven components and inputs, ` +
    "and stray_book_check for the book, crowding and liquidation levels nearby. List each condition and how unusual it is against its own history. " +
    "Say nothing about what tends to follow.");
prompt("thin", "Is the book thin for this hour?", "The book now against the usual hour, and the hours when it is usually thinnest and deepest.", { coin: coinArg },
  ({ coin }) => `Is ${coin}'s book thin for this hour, and when is it usually thinnest? Use stray_book_check, then stray_profile for the thinnest and deepest hours.`);
prompt("venues", "Hyperliquid against the other venues", "Depth and funding on Hyperliquid, Binance, Bybit and OKX side by side.", { coin: coinArg },
  ({ coin }) => `How does ${coin} on Hyperliquid compare with Binance, Bybit and OKX right now? Use stray_venues for depth and stray_funding_venues for funding.`);
prompt("replay", "What did the book do?", "A past window from the record: the book, trade flow and top of book.",
  { coin: coinArg, from: z.string().describe("Start, ISO 8601 UTC"), to: z.string().describe("End, ISO 8601 UTC") },
  ({ coin, from, to }) => `What did ${coin}'s book do between ${from} and ${to}? Use stray_history, stray_flow and stray_liquidity with end set to ${to}, ` +
    `hours covering the window from ${from}, and step 10 for a window of a few hours.`);
// The outcome tools are the newest and the easiest to describe wrongly, so one prompt carries the framing with them.
prompt("outcome", "An outcome market's price", "An outcome market's price and book over the last day, and its settlement if it has settled.",
  { outcome: z.string().describe("An outcome id, or words from its name or fields (e.g. BTC)") },
  ({ outcome }) => `Show the outcome market ${outcome} on Hyperliquid. If that is an id, use stray_outcome with it; otherwise find it with stray_outcomes ` +
    "and match, and ask which one if several fit. Then use stray_outcome with book: true (24 hours, ending at its expiry if it has settled): the " +
    "market's price (mid) at the end of the window and its first, low and high, the spread in cents, the amount resting within 1, 2 and 5 cents " +
    "of the mid, and the settlement if it has settled. Call the mid the market's price, not a probability, and say nothing about how the outcome " +
    "will settle.");

await server.connect(new StdioServerTransport());
