"""Is the book thin right now?

Compares USD resting within 1% of mid now with the median for this hour of the day over the last week, and shows
how crowded the market is (open interest per dollar of book) against the same week. Three calls per market.

    python3 examples/01-is-the-book-thin.py            # BTC, ETH, HYPE
    python3 examples/01-is-the-book-thin.py SOL kPEPE xyz:NVDA

Markets go by their Hyperliquid names (any case; /v1/markets lists them).
"""
import sys
import time

from stray import StrayError, get, usd

coins = sys.argv[1:] or ["BTC", "ETH", "HYPE"]
hour = time.gmtime().tm_hour

print(f"Depth within 1% of mid, now vs the median at {hour:02d}:00 UTC over the last 7 days\n")
print(f"{'':12}{'now':>10}{'typical':>10}{'vs typical':>12}{'crowding pct':>14}")
for coin in coins:
    try:
        book = get(f"depth/{coin}")
    except StrayError as e:                                    # a name Stray doesn't know, or a delisted market
        print(f"{coin:12}{e}")
        continue
    coin, now = book["coin"], book["usd_within"].get("1%") or {}   # the API answers with the exact name
    try:
        hours = get(f"profile/{coin}", days=7)["hours_utc"]
        typical = next((h["depth_1pct_usd"] for h in hours if h["hour"] == hour), None)
    except StrayError:                                         # no hourly profile for this market yet
        typical = None
    try:
        crowd = get(f"crowding/{coin}").get("latest") or {}
    except StrayError:
        crowd = {}
    bids, asks = now.get("bids"), now.get("asks")
    total = bids + asks if bids is not None and asks is not None else None
    change = f"{total / typical - 1:+.0%}" if total and typical else "n/a"
    pct = crowd.get("percentile")
    print(f"{coin:12}{usd(total):>10}{usd(typical):>10}{change:>12}{pct if pct is not None else 'n/a':>14}")

print("\nCrowding percentile: where open interest per dollar of book sits in the last 7 days (100 = most crowded).")
print("A high percentile means more dollars of open positions per dollar resting near the price than usual this week.")
print(f"\nTry it: python3 {sys.argv[0]} SOL kPEPE    (any markets; run it again at another hour and compare)")
