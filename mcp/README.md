<p align="center">
  <a href="https://stray.fi/docs/ai"><img src="https://raw.githubusercontent.com/meex-works/stray-cookbook/master/.github/assets/banner.png" alt="stray-mcp: Hyperliquid's market record, as read-only tools for AI agents" width="100%"></a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/stray-mcp"><img src="https://img.shields.io/npm/v/stray-mcp?color=b8781f&labelColor=1b1712&label=npm" alt="npm version"></a>
  <a href="#tools"><img src="https://img.shields.io/badge/MCP-28_read--only_tools-b8781f?labelColor=1b1712" alt="28 read-only MCP tools"></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/node/v/stray-mcp?color=b8781f&labelColor=1b1712" alt="Node version"></a>
  <a href="https://github.com/meex-works/stray-cookbook/blob/master/LICENSE"><img src="https://img.shields.io/badge/license-MIT-b8781f?labelColor=1b1712" alt="MIT license"></a>
  <a href="https://stray.fi/docs/ai"><img src="https://img.shields.io/badge/guide-stray.fi%2Fdocs%2Fai-b8781f?labelColor=1b1712" alt="Guide"></a>
  <a href="https://x.com/stray_fi"><img src="https://img.shields.io/badge/@stray__fi-1b1712?logo=x&logoColor=white" alt="@stray_fi on X"></a>
</p>

<p align="center">
  <a href="https://stray.fi/docs/ai"><b>Guide</b></a> ·
  <a href="https://stray.fi/docs"><b>API reference</b></a> ·
  <a href="https://stray.fi/console"><b>Get a key</b></a> ·
  <a href="https://github.com/meex-works/stray-cookbook"><b>Cookbook</b></a> ·
  <a href="https://x.com/stray_fi"><b>@stray_fi</b></a>
</p>

Stray records Hyperliquid's perp markets every minute, on the main exchange and the builder-deployed (HIP-3)
exchanges: order-book depth, funding, open interest, trade flow, the largest accounts' positions, liquidation levels
and the Draw, with the same markets on Binance, Bybit and OKX beside them where they list them. It also keeps market
data from Hyperliquid's outcome markets (HIP-4): each open outcome's book and a copy of every settlement.
**stray-mcp** gives that record to Claude, Cursor or any MCP client as 28 read-only tools. Ask in plain words; every
answer comes back with its time, its source and what it was compared with.

<p align="center">
  <img src="https://raw.githubusercontent.com/meex-works/stray-cookbook/master/.github/assets/demo-btc.png" alt="Claude Code asked 'Is BTC's book thinner than usual for this hour?'; it read Stray's live book and 14-day hour profile and answered: about 4% deeper than its same-hour norm, with a chart of median depth by UTC hour" width="100%">
  <br><sub>A live run in Claude Code, 26 November 2026, 08:24 UTC. The 56-second walkthrough is on <a href="https://stray.fi/docs/ai">stray.fi/docs/ai</a>.</sub>
</p>

## Setup

Make a key at [stray.fi/console](https://stray.fi/console). Plans and prices are on
[stray.fi/pricing](https://stray.fi/pricing).

**Claude Code**

```sh
claude mcp add stray -e STRAY_API_KEY=stray_... -- npx -y stray-mcp
```

**Claude Desktop** (`~/Library/Application Support/Claude/claude_desktop_config.json` on macOS,
`%APPDATA%\Claude\claude_desktop_config.json` on Windows) and **Cursor** (`~/.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "stray": {
      "command": "npx",
      "args": ["-y", "stray-mcp"],
      "env": { "STRAY_API_KEY": "stray_..." }
    }
  }
}
```

Node 20 or later. The server runs over stdio and talks only to `https://stray.fi/v1` (`STRAY_BASE_URL` overrides it).

## Ask it

| Ask | The agent reaches for |
|---|---|
| "How crowded is the exit on HYPE if I'm holding $250k?" | `stray_book_check` |
| "Is BTC's book thinner than usual for this hour?" | `stray_book_check`, then `stray_profile` |
| "Is BTC's move this week unusual?" | `stray_unusual` |
| "What's stretched right now?" | `stray_brief`, then `stray_draw` with a coin |
| "Which markets have the highest funding right now?" | `stray_snapshot` |
| "Are positions being opened or closed into this move?" | `stray_oi_change` |
| "Is the funding gap between Hyperliquid and Binance real?" | `stray_funding_venues` |
| "What did BTC's book do between 13:00 and 15:00 UTC on 25 November?" | `stray_history`, `stray_flow`, `stray_liquidity` with `end` |
| "Where are ETH's big liquidation levels?" | `stray_liqmap` |
| "Which outcome markets on BTC are open, and at what price?" | `stray_outcomes` |
| "How has this outcome market's price moved today?" | `stray_outcome` with `book` |
| "How much traded on each outcome venue this week?" | `stray_outcome_venues` |

## What comes back

Every result starts with `as_of` and `source`, then the comparison it was made against. Here is `stray_book_check`
for BTC with a $5M size, from a live run (trimmed):

```json
{
  "as_of": "2026-11-27T05:08:26.094Z",
  "source": "Hyperliquid live book; Stray's record",
  "coin": "BTC",
  "mid": 61647.5,
  "book": {
    "usd_within": {
      "0.5%": { "bids": 61928367, "asks": 64358816 },
      "1%": { "bids": 112535012, "asks": 116464746 }
    }
  },
  "usual_hour": { "hour_utc": 5, "median_usd_within_1pct": 218230588, "period_days": 14,
                  "vs_norm": 1.049 },
  "size": {
    "usd": 5000000,
    "sell": { "against": "bids", "covered_within": "0.5%", "share_of_band": 0.0807 },
    "buy": { "against": "asks", "covered_within": "0.5%", "share_of_band": 0.0777 },
    "caveat": "Resting orders at the book's as_of; they can be pulled or added to. Not a fill price."
  },
  "positions_per_book_dollar": { "value": 9.2, "percentile": 8, "period_days": 7 },
  "liquidations_within_5pct": {
    "below_0_2pct_usd": 0,
    "above_0_2pct_usd": 400612,
    "sample": "the top 1,500 Hyperliquid accounts by account value; not every position"
  },
  "api_calls": 4
}
```

Read: the book is 1.05× its usual depth for 05:00 UTC; $5M is 8% of the bids within 0.5%; positions per dollar of
book sit at the 8th percentile of the week; $400k of short liquidations sit within 2% above.

## Tools

**Composed: the comparison already made**

| Tool | Returns | API calls |
|---|---|---|
| `stray_book_check` | The live book against the usual depth for this UTC hour; with `usd`, the tightest band of resting orders that covers that size on each side; positions per dollar of book and its 7-day percentile; liquidation levels within 5% of the mark | 4 (3 for a HIP-3 market) |
| `stray_unusual` | Where the latest move sits among every past window of the same length, for up to three lengths (default 1, 7 and 30 days); implied against realized volatility for BTC and ETH | 1 per window, +1 for BTC/ETH |
| `stray_brief` | The whole market's Draw and its 24-hour change, every market with a published Draw ranked, and the components of the most tense | 2 + `top` (default 2) |
| `stray_oi_change` | Mark price and open interest (in coins, so price moves don't count as new positions) over 1 hour, 4 hours, 24 hours and 7 days | 1 |
| `stray_funding_venues` | Funding on Hyperliquid, Binance, Bybit and OKX on one hourly scale, each venue's gap to Hyperliquid and how many hours it has held its sign | 1 |

**One read each**

| Tool | Returns |
|---|---|
| `stray_snapshot` | The newest recorded minute of every market in one call: contexts, depth within ±0.5/1/2%, spread and the Draw, sorted and filtered |
| `stray_draw` | The Draw, 0 (calm) to 100 (stressed): the whole market with each market's reading, or one market with its seven components and inputs |
| `stray_depth` | USD within ±0.5%, ±1% and ±2% of mid on the live book |
| `stray_profile` | The typical day: median depth, spread and volume for each UTC hour, plus the thinnest and deepest hours |
| `stray_crowding` | Open interest per dollar of book within ±1%, with the latest percentile |
| `stray_venues` | Hyperliquid, Binance, Bybit and OKX side by side where they list the market, and Hyperliquid's share of depth |
| `stray_funding` | Funding on Hyperliquid, Binance or Bybit, ranked against all history, with who pays and the cost per $10,000 a day |
| `stray_conditional` | Today's funding decile and the spread of moves that followed past days in it, beside all days |
| `stray_ranges` | Percentiles of past moves over 1 to 90 days, and where the latest sits |
| `stray_flow` | Hyperliquid volume by aggressor side and the largest trade; Binance and Bybit liquidations by side; window totals |
| `stray_positioning` | Binance open interest, long/short accounts, top traders, taker volume |
| `stray_whales` | Totals of the top 1,500 Hyperliquid accounts' positions and HLP, with the long share's change over 1 h, 24 h and 7 d (main-exchange markets) |
| `stray_liqmap` | Where those positions get liquidated, by distance from the mark, with the price at each band edge (main-exchange markets) |
| `stray_implied` | Deribit implied volatility beside realized (BTC, ETH) |
| `stray_basis` | HYPE perp against spot, in basis points |
| `stray_correlation` | Correlation of daily returns: BTC, ETH, HYPE, SOL, XRP, DOGE, BNB and SUI by default, or 2 to 20 markets you name |
| `stray_liquidity` | Spread and USD in the top 5 and top 20 levels |
| `stray_history` | Stray's minute record: mark, oracle, funding, open interest, depth bands |
| `stray_markets` | The markets Stray records by name; with `match`, which feeds each has and when each one's record starts |

**Outcome markets (HIP-4): market data only**

| Tool | Returns | API calls |
|---|---|---|
| `stray_outcomes` | The outcome markets open now: id, name, venue, sides, quote token, expiry, template fields, the market's price (mid) and spread, soonest expiry first; filter by venue or words | 1 |
| `stray_outcome` | One outcome by id: its spec, whether it is active or settled and the settlement; with `book`, its recorded book over a window (each side's mid, spread, the amount within 1, 2 and 5 cents); a settled outcome's window ends at its expiry | 1, or 2 with `book` |
| `stray_settlements` | Stray's copy of every settlement back to the first outcome, by id: venue, name, `settleFraction`, when it was archived; pages with `after` (outcomes don't settle in id order, so a lower id can join after you've paged past it) | 1 |
| `stray_outcome_venues` | Each venue's activity by closed UTC day: outcomes listed, traded and settled, prints, and face, cash and yes-side volume, with the definitions and each venue's totals | 1 |

Markets go by their Hyperliquid names (`BTC`, `kPEPE`, `2Z`, `xyz:NVDA`), in any case; the API answers with the exact
name, or says it doesn't know one and points to `stray_markets`. Series tools take `end` (ISO 8601 UTC) to read a past
window, and `step` where rows can be thinned. Rows come back named, newest last, at most 200.

## Prompts

Clients that show MCP prompts list seven ready questions. Each names the tools to use and asks for the time and the
comparison behind every number.

| Prompt | Asks |
|---|---|
| `exit` | How crowded is the exit on a market (optionally for a size)? |
| `unusual` | Is the recent move unusual? |
| `pressure` | Which measured conditions are at unusual levels right now? |
| `thin` | Is the book thin for this hour, and when is it usually thinnest? |
| `venues` | How does Hyperliquid compare with Binance, Bybit and OKX right now? |
| `replay` | What did the book do between two times? |
| `outcome` | An outcome market's price and book over the last day, and its settlement if it has settled |

## Good to know

- **Read-only.** The tools read the record and the live book. They can't place orders, sign anything or move funds.
- **A record, not a forecast.** Stray describes what markets have done. If an agent turns that into a price call,
  that part is the agent's.
- **Outcome prices are the market's.** On an outcome market the mid is the market's price for the first side, 0 to 1
  in the quote token, not a probability Stray assigns. `settleFraction` is what each contract of the first side paid;
  the second side paid 1 minus that. The settlement archive is an independent copy; Hyperliquid's API holds them too.
- **The meter.** Most tool calls are one API call; the composed tools make up to five and report `api_calls`.
  Repeat reads of slow-moving data within 60 seconds are served from memory and cost nothing. Builder allows 60 calls
  a minute and 100,000 a month; every plan is on [stray.fi/pricing](https://stray.fi/pricing).
- **Units.** Times are UTC. Fractions are decimals (`-0.1379` is −13.79%). USD is US dollars. Funding is per hour on
  Hyperliquid and per 8 hours on Binance, Bybit and OKX; `stray_funding_venues` puts them on one scale.
- **Totals only.** Positions of the largest accounts are summed per market. No wallet appears anywhere.

## Development

```sh
git clone https://github.com/meex-works/stray-cookbook && cd stray-cookbook/mcp && npm install
npm test                                   # offline: a local fake API, no key, no quota
STRAY_API_KEY=stray_... npm run test:live  # starts the server, calls every tool once (about 40 calls)
node fake-api.mjs                          # the offline suite's fake API on :8787, for trying tools or the examples
```

The server is one file, [`index.js`](https://github.com/meex-works/stray-cookbook/blob/master/mcp/index.js). The live
stream (`/v1/stream`, Pro) isn't a tool: it's an open connection, not a question.

MIT © 2026 SHYGUY LLC
