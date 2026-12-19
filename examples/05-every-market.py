"""Every market in one call: the five tensest by the Draw.

/v1/snapshot is the newest recorded minute of every market Stray records, on Hyperliquid's main exchange and its
builder-deployed (HIP-3) exchanges, in one call and metered as one: mark, funding, open interest, the book within
±0.5/1/2% of mid, spread, and the market's Draw where one is published. This asks for it sorted by the Draw and
prints the five most tense, with the book and funding beside each reading.

    python3 examples/05-every-market.py
    python3 examples/05-every-market.py --sort funding           # or oi_usd, vol24, premium, spread_bps, depth_1pct, name
    python3 examples/05-every-market.py --sort spread_bps --asc  # the other end: the tightest spreads
    python3 examples/05-every-market.py --dex xyz                # one HIP-3 exchange ("main" for the main exchange)
"""
import sys
import time

from stray import get, usd

TOP = 5
args = sys.argv[1:]


def option(name, default):
    return args[args.index(name) + 1] if name in args and args.index(name) + 1 < len(args) else default


sort = option("--sort", "draw")
params = {"sort": sort, "limit": TOP, "order": "asc" if "--asc" in args else "desc", "kind": "perp"}   # the snapshot carries a spot row too
if option("--dex", None):
    params["dex"] = option("--dex", None)

snap = get("snapshot", **params)
when = time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime(snap["t"] / 1000))
print(f"{snap['count']} markets in Stray's newest minute ({when}, {snap['age_s']} s old), the first {len(snap['markets'])} by {sort} ({snap['order']})\n")
print(f"{'market':<16}{'Draw':>22}{'mark':>12}{'funding/yr':>12}{'within 1%':>11}{'spread':>9}")
old = False
for m in snap["markets"]:
    d = m.get("draw")
    draw = f"{d['draw']:.0f} {d['band']}" if d and d.get("draw") is not None else "none published yet"
    if d and d.get("t") and snap["t"] - d["t"] > 30 * 60_000:     # a reading over 30 minutes older than the snapshot
        draw, old = draw + "*", True
    funding = f"{m['funding'] * 24 * 365:+.1%}" if m.get("funding") is not None else "n/a"
    spread = f"{m['spread_bps']:.1f} bp" if m.get("spread_bps") is not None else "n/a"
    mark = f"{m['mark']:.6g}" if m.get("mark") is not None else "n/a"
    print(f"{m['coin']:<16}{draw:>22}{mark:>12}{funding:>12}{usd(m.get('depth_1pct_usd')):>11}{spread:>9}")

if old:
    print("* this Draw reading is over 30 minutes older than the snapshot.")
print("\nThe Draw runs 0 (calm) to 100 (stressed), each market against its own history; a market's Draw is published")
print("after 7 days of record. Funding is Hyperliquid's hourly rate, annualized. 'within 1%' is USD resting on both sides.")
print(f"\nTry it: python3 {sys.argv[0]} --sort funding    (then add --asc for the other end, or --dex xyz for one HIP-3 exchange)")
