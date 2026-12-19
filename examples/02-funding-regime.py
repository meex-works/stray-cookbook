"""Where does funding sit, and what followed days like this one?

Ranks the latest funding against every hour since listing on Hyperliquid, Binance and Bybit, then puts today in its
funding decile and shows the spread of moves over the next 1, 7 and 30 days after past days in that decile, beside
all days. Past, not a forecast. Six calls.

    python3 examples/02-funding-regime.py HYPE
"""
import sys

from stray import StrayError, get

coin = sys.argv[1] if len(sys.argv) > 1 else "BTC"          # a Hyperliquid name, any case

print(f"{coin} funding, latest against all history (hourly equivalent)\n")
for venue in ("hyperliquid", "binance", "bybit"):
    try:
        f = get(f"funding/{coin}", venue=venue)
    except StrayError as e:                                 # a market Stray doesn't have funding for
        if venue == "hyperliquid" and str(e).startswith("404: Unknown market"):
            sys.exit(f"  {e}")                              # a name Stray doesn't know: nothing else will answer
        print(f"  {venue:12} {e}")
        continue
    coin, s = f.get("coin") or coin, f["summary"]           # the API answers with the exact name
    if not s:                                               # a venue that doesn't list the market answers with no rows
        print(f"  {venue:12} no funding rows: {venue} doesn't list {coin}, or not under that name")
        continue
    print(f"  {venue:12} {s['latest_annualized']:+8.1%} a year   percentile {s['latest_percentile']:>3}   since {s['since'][:10]}")

print(f"\nAfter past days with funding like today's on Hyperliquid:\n")
print(f"  {'next':>8}  {'decile':>6}  {'p10':>7} {'p50':>7} {'p90':>7}   {'all days p10/p50/p90':>24}")
for horizon in (1, 7, 30):
    try:
        c = get(f"conditional/{coin}", horizon=horizon)
    except StrayError as e:                                 # e.g. a market with under 60 days of funding history
        print(f"  {e}")
        break
    w, a = c["when_funding_was_like_this"], c["all_days"]
    print(f"  {horizon:>4} day{'s' if horizon > 1 else ' '}  {c['decile']:>6}  {w['p10']:+7.1%} {w['p50']:+7.1%} {w['p90']:+7.1%}"
          f"   {a['p10']:+7.1%} {a['p50']:+7.1%} {a['p90']:+7.1%}   ({w['samples']} days)")

print("\nDecile 1 = the lowest-funding tenth of days, 10 = the highest. Past moves, not a forecast.")
print(f"\nTry it: python3 {sys.argv[0]} SOL    (another market: set its decile's spread beside all days')")
