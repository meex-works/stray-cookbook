"""Outcome settlements: what settled on one venue on one day.

Hyperliquid's outcome markets (HIP-4) are two-sided contracts that settle to a fraction between 0 and 1: each
contract of the first side pays that fraction of the quote token (a dollar stablecoin such as USDC), and each
contract of the second side pays the rest. Stray keeps a durable copy of every settlement back to the first
outcome, in order of outcome id (an independent copy: Hyperliquid's API holds them too). This reads one venue's
settlements, 500 to a call, and prints the ones Stray archived on one UTC day. Market data only.

    python3 examples/06-outcome-settlements.py                           # the venues with outcome markets open now
    python3 examples/06-outcome-settlements.py VENUE                     # yesterday (UTC) on that venue
    python3 examples/06-outcome-settlements.py VENUE 2026-12-15          # another day
    python3 examples/06-outcome-settlements.py VENUE 2026-12-15 --all    # every row, not the first 20

It reads the venue's whole archive, one call per 500 settlements and one call a second (inside Builder's 60 a
minute), so a busy venue takes a minute or two. To read less, add --after ID: only outcomes with higher ids.
Outcomes don't settle in id order, though, so one with a lower id that settled that day is left out. The day is
the day Stray archived each settlement: the live collector archives one shortly after it settles; rows from the
backfill (outcome 0 onward, read from 11 December 2026) carry the day the backfill read them, not the day they
settled.
"""
import sys
import time
from collections import Counter
from datetime import datetime, timedelta, timezone

from stray import StrayError, get

SHOW = 20
args = sys.argv[1:]
after = None
if "--after" in args:
    i = args.index("--after")
    after = int(args[i + 1])
    del args[i:i + 2]
show_all = "--all" in args
args = [a for a in args if a != "--all"]

try:
    if not args:                                        # no venue yet: list the venues with markets open now
        open_now = get("outcomes")["outcomes"]
        venues = Counter(o["venue"] for o in open_now if o.get("venue"))
        print("Venues with outcome markets open now, from Stray's newest minute:\n")
        for v, n in venues.most_common():
            print(f"  {v:<8}{n:>5} open")
        if venues:
            print(f"\nTry it: python3 {sys.argv[0]} {venues.most_common(1)[0][0]}")
        sys.exit()

    venue = args[0]
    day = args[1] if len(args) > 1 else (datetime.now(timezone.utc) - timedelta(days=1)).strftime("%Y-%m-%d")
    start = int(datetime.strptime(day, "%Y-%m-%d").replace(tzinfo=timezone.utc).timestamp() * 1000)
    end = start + 86_400_000

    found, pages, seen, cursor = [], 0, 0, after
    while True:
        params = {"venue": venue, "limit": 500}
        if cursor is not None:
            params["after"] = cursor
        page = get("settlements", **params)
        pages, seen = pages + 1, seen + len(page["settlements"])
        found += [s for s in page["settlements"] if start <= (s.get("archived") or 0) < end]
        cursor = page.get("next")
        last = page["settlements"][-1]["outcome"] if page["settlements"] else "-"
        print(f"\r  read {pages} page{'s' if pages > 1 else ''} of {venue}'s archive, up to outcome {last}", end="", flush=True)
        if cursor is None:
            break
        time.sleep(1)
    print()
except StrayError as e:
    sys.exit(f"Stray API: {e}")


def paid(fraction):
    if fraction is None:
        return "no fraction in the archive"
    f = float(fraction)
    if f == 1:
        return "the first side paid 1 (the second side 0)"
    if f == 0:
        return "the second side paid 1 (the first side 0)"
    return f"split: the first side paid {f:g}, the second {1 - f:g}"


print(f"\n{len(found)} settlements on {venue} that Stray archived on {day} (UTC)")
if not seen:
    print(f"  Stray has no settlements for a venue called {venue!r}{' after that id' if after is not None else ''}. "
          f"Run python3 {sys.argv[0]} for the venues with markets open now.")
elif not found:
    print("  None. Try a day from 12 December 2026 on (the live collector's first whole day), or another venue.")
for what, n in Counter(paid(s["settleFraction"]) for s in found).most_common():
    print(f"  {n:>6}  {what}")
if any(s.get("source") == "backfill" for s in found):
    print("  Some came from the backfill: their day is the day it read them, not the day they settled.")

rows = found if show_all else found[:SHOW]
if rows:
    print(f"\n  {'outcome':>8}  {'archived':>9}  {'paid first':>10}  what")
    for s in rows:
        what = " ".join(f"{k}:{v}" for k, v in (s.get("fields") or {}).items()) or s.get("name", "")
        at = time.strftime("%H:%M UTC", time.gmtime(s["archived"] / 1000))
        print(f"  {s['outcome']:>8}  {at:>9}  {'-' if s.get('settleFraction') is None else format(float(s['settleFraction']), 'g'):>10}  {what}")
    if len(found) > len(rows):
        print(f"  ... and {len(found) - len(rows)} more (add --all to list them)")

other = (datetime.strptime(day, "%Y-%m-%d") - timedelta(days=1)).strftime("%Y-%m-%d")
print(f"\nTry it: python3 {sys.argv[0]} {venue} {other}    (the day before; or another venue)")
print("Then look one up in full: /v1/outcomes/<id> gives its spec and settlement, /v1/outcomes/<id>/book its recorded book.")
