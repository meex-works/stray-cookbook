<p align="center">
  <a href="https://stray.fi/docs"><img src=".github/assets/banner.png" alt="Stray cookbook: Hyperliquid's market record, as an API and read-only tools for AI agents" width="100%"></a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/stray-mcp"><img src="https://img.shields.io/npm/v/stray-mcp?color=b8781f&labelColor=1b1712&label=stray-mcp" alt="stray-mcp on npm"></a>
  <a href="mcp/"><img src="https://img.shields.io/badge/MCP-28_read--only_tools-b8781f?labelColor=1b1712" alt="28 read-only MCP tools"></a>
  <a href="openapi.yaml"><img src="https://img.shields.io/badge/OpenAPI-3.1-b8781f?labelColor=1b1712" alt="OpenAPI 3.1"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-b8781f?labelColor=1b1712" alt="MIT license"></a>
  <a href="https://stray.fi/docs"><img src="https://img.shields.io/badge/docs-stray.fi%2Fdocs-b8781f?labelColor=1b1712" alt="Docs"></a>
  <a href="https://x.com/stray_fi"><img src="https://img.shields.io/badge/@stray__fi-1b1712?logo=x&logoColor=white" alt="@stray_fi on X"></a>
</p>

<p align="center">
  <a href="https://stray.fi"><b>stray.fi</b></a> ·
  <a href="https://stray.fi/docs"><b>API reference</b></a> ·
  <a href="https://stray.fi/docs/ai"><b>Use with AI</b></a> ·
  <a href="https://stray.fi/console"><b>Get a key</b></a> ·
  <a href="https://x.com/stray_fi"><b>@stray_fi</b></a>
</p>

# Stray cookbook

Code for building on the [Stray API](https://stray.fi/docs): a record of Hyperliquid perp markets, on the main
exchange and the builder-deployed (HIP-3) exchanges (order-book depth, funding, open interest, trade flow, whale
positioning, liquidation levels and The Draw), with the same markets on Binance, Bybit and OKX beside it where they
list them, plus market data from Hyperliquid's outcome markets (HIP-4): their prices and a copy of every settlement.

| Folder | What's in it |
|---|---|
| [`mcp/`](mcp/) | An MCP server: the whole API as 28 read-only tools for Claude, Cursor or any MCP client |
| [`quickstart/`](quickstart/) | First calls in curl, Python and TypeScript, no dependencies |
| [`examples/`](examples/) | Six worked examples in Python (standard library only) |
| [`openapi.yaml`](openapi.yaml) | The API as an OpenAPI 3.1 spec, for codegen and API clients |

What each example answers:

| Example | The question it answers | Calls |
|---|---|---|
| [Is the book thin?](examples/01-is-the-book-thin.py) | Is resting depth within 1% of mid below this hour's norm, and how crowded is the market? | 3 per market |
| [Funding regime](examples/02-funding-regime.py) | Where does funding sit on Hyperliquid, Binance and Bybit, and what followed days like this one? (past, not a forecast) | 6 |
| [Size against depth](examples/03-size-against-depth.py) | How far from mid would an order of this size reach, on each venue? | 1 |
| [Draw watch](examples/04-draw-watch.py) | When does the market, or a core market, change band on The Draw? | 1 every 10 min |
| [Every market](examples/05-every-market.py) | Which five markets are tensest by The Draw right now? | 1 |
| [Outcome settlements](examples/06-outcome-settlements.py) | What settled on one outcome-market venue on one UTC day? | 1 per 500 settlements |

## Get a key

Sign in at [stray.fi/console](https://stray.fi/console) with an Ethereum wallet and make a key. Builder is
$29 a month for 100,000 calls (60 a minute); Pro is $149 for 2,000,000 calls (600 a minute) and the live stream.
Plans are on [stray.fi/pricing](https://stray.fi/pricing).

```sh
export STRAY_API_KEY=stray_...
```

Every request sends it as a header (never in the URL):

```sh
curl https://stray.fi/v1/draw -H "Authorization: Bearer $STRAY_API_KEY"
```

## Use Stray with AI

<p align="center">
  <img src=".github/assets/demo-btc.png" alt="Claude Code answering 'Is BTC's book thinner than usual for this hour?' from Stray's live book and 14-day hour profile, with a chart of median depth by UTC hour" width="100%">
  <br><sub>A live run in Claude Code, 26 November 2026, 08:24 UTC. Watch the 56-second walkthrough on <a href="https://stray.fi/docs/ai">stray.fi/docs/ai</a>.</sub>
</p>

The MCP server gives a model the record as tools, so you can ask in plain words:

- "How crowded is the exit on HYPE if I'm holding $250k?"
- "Is BTC's move this week unusual?"
- "Are positions being opened or closed into this move?"
- "Where are the big liquidation levels on ETH, and how far from the mark?"
- "Is the funding gap between Hyperliquid and Binance real?"
- "What did BTC's book do between 13:00 and 15:00 UTC on 25 November?"
- "Which markets have the highest funding right now?"
- "Which outcome markets on BTC are open, and at what price?"

It's on npm as [`stray-mcp`](https://www.npmjs.com/package/stray-mcp) (Node 20 or later).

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

Most tool calls are one API call; the few that read several parts of the record say how many. The tools trim long series to the newest rows so replies stay small; the
[tool list](mcp/README.md) says what each returns. To run it from this repo instead:
`cd mcp && npm install`, then point the client at `node /absolute/path/to/stray-cookbook/mcp/index.js`.

### On Glama

stray-mcp is [listed on Glama](https://glama.ai/mcp/servers/meex-works/stray-cookbook). There you can browse its tools, check its quality score and test it online in the [MCP Inspector](https://glama.ai/mcp/inspector) before installing it (data calls need your key).

[![stray-mcp MCP server](https://glama.ai/mcp/servers/meex-works/stray-cookbook/badges/score.svg)](https://glama.ai/mcp/servers/meex-works/stray-cookbook)

## Quickstart

```sh
sh quickstart/curl.sh                 # needs jq
python3 quickstart/quickstart.py
node quickstart/quickstart.ts         # Node 22.18+, or: npx tsx quickstart/quickstart.ts
```

## Examples

```sh
cd examples
python3 01-is-the-book-thin.py BTC ETH HYPE        # depth now vs this hour's norm, and crowding
python3 02-funding-regime.py HYPE                  # funding on three venues, and what followed days like today
python3 03-size-against-depth.py BTC 5000000 buy   # how far from mid an order reaches, on four venues
python3 04-draw-watch.py                           # print when the market changes band
python3 05-every-market.py                         # every market in one call: the five tensest by the Draw
python3 06-outcome-settlements.py                  # outcome-market settlements on one venue for one day
```

Markets go by their Hyperliquid names (`BTC`, `kPEPE`, `xyz:NVDA`), in any case. To try the examples without a key,
run the offline suite's fake API (`node mcp/fake-api.mjs`, made-up numbers) and point them at it:
`STRAY_BASE_URL=http://127.0.0.1:8787/v1 STRAY_API_KEY=test-key python3 05-every-market.py`.

[`examples/stray.py`](examples/stray.py) is the small client they share: one `get()` that retries once on a 429 or
502, plus helpers for rows and timestamps.

## Good to know

- Times are UTC. Fractions are decimals: `-0.1379` is −13.79%. USD figures are US dollars.
- Errors are JSON, `{"error": "..."}`, written to be read by a person. 401 is a bad key, 402 no active plan,
  429 over a limit (wait `Retry-After` seconds).
- Every response carries `X-Quota-Remaining` and `X-RateLimit-Remaining`.
- Long series are paged by `from` and `to` (Unix milliseconds); each endpoint's span limit is in the
  [docs](https://stray.fi/docs).
- Unknown market names answer 404 with "See /v1/markets"; `/v1/markets` lists every market and when its record starts.
- On an outcome market, a mid is the market's price for the first side (0 to 1 in the quote token), not a probability
  Stray assigns.
- Stray describes the past and the present. Nothing in the API or this repo is a forecast or financial advice.

## License

MIT. See [LICENSE](LICENSE).
