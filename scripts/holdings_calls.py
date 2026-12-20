#!/usr/bin/env python3
"""Turn your positions and their daily prices into plain calls, and write holdings.json for the portal and the alert.

Run by the daily holdings sync (see scripts/HOLDINGS_SYNC.md), which reads the positions from Moomoo and eToro:

    python3 scripts/holdings_calls.py positions.json US.NVDA=/path/nvda_kline.json BMS.5347=/path/tenaga.json ...

positions.json: a list of {"sym": "US.NVDA" | "BMS.5347" | "CRYPTO.BTC", "name", "broker", "qty", "cost", "price", "ccy"}.
Each SYM=file is Moomoo's quote_history_kline answer (data.kline_list, oldest first), about 260 daily bars.

Calls (the same idea as the swing plan: trade with the trend, always know your exit):
  SELL         downtrend: below its 50- and 200-day averages and the 200-day is falling
  TAKE PROFIT  uptrend, but up too far too fast (well above its 21-day average, or RSI 72+): sell part, protect the rest
  HOLD         uptrend intact
  WATCH        trend unclear: hold, but keep the "sell if it closes below" level
Each call has a level: the close that would mean selling (trailing stop for uptrends, recent low otherwise).
"""
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def sma(a, n):
    return sum(a[-n:]) / n if len(a) >= n else None


def ema(a, n):
    k, e = 2 / (n + 1), a[0]
    for x in a[1:]:
        e = x * k + e * (1 - k)
    return e


def rsi(c, n=14):
    if len(c) <= n:
        return None
    g = sum(max(c[i] - c[i - 1], 0) for i in range(1, n + 1)) / n
    l = sum(max(c[i - 1] - c[i], 0) for i in range(1, n + 1)) / n
    for i in range(n + 1, len(c)):
        d = c[i] - c[i - 1]
        g, l = (g * (n - 1) + max(d, 0)) / n, (l * (n - 1) + max(-d, 0)) / n
    return 100.0 if l == 0 else 100 - 100 / (1 + g / l)


def atr(h, l, c, n=14):
    tr = [max(h[i] - l[i], abs(h[i] - c[i - 1]), abs(l[i] - c[i - 1])) for i in range(1, len(c))]
    if not tr:
        return 0
    a = sum(tr[:n]) / min(n, len(tr))
    for t in tr[n:]:
        a = (a * (n - 1) + t) / n
    return a


def r(v):
    if v is None:
        return None
    return round(v, 3 if abs(v) < 10 else 2)


def call_for(p, bars):
    pl = (p["price"] / p["cost"] - 1) * 100 if p.get("cost") else None
    up = f"You're up {pl:.0f}%" if pl is not None and pl > 0 else None
    if not bars:
        return {"call": "HOLD", "why": "Long-term holding (no price history to check).", "level": None}
    c = [b["close"] for b in bars]
    h = [b["high"] for b in bars]
    l = [b["low"] for b in bars]
    C, n = c[-1], len(c)
    if n < 60:
        lo = min(l)
        return {"call": "WATCH", "why": f"New listing ({n} trading days): too new to judge the trend. Sell if it closes below {r(lo)}, its lowest price so far.", "level": r(lo)}
    A = atr(h, l, c)
    e21, s50, s200 = ema(c, 21), sma(c, 50), sma(c, 200)
    s200_prev = sum(c[-220:-20]) / 200 if n >= 220 else None
    falling200 = s200 is not None and s200_prev is not None and s200 < s200_prev
    R = rsi(c)
    trail = max(e21, max(c[-22:]) - 3 * A)
    low10 = min(l[-10:]) - 0.25 * A
    long_ref = s200 if s200 is not None else s50

    if C < s50 and long_ref is not None and C < long_ref and (falling200 or s200 is None):
        why = "Downtrend: below its falling 50- and 200-day averages."
        why += f" {up}: consider locking it in." if up else " Don't wait for a comeback."
        return {"call": "SELL", "why": why, "level": r(s50), "levelText": f"Healthy again only above {r(s50)}."}
    if C > s50 and (long_ref is None or C > long_ref):
        if C > e21 + 2 * A or (R is not None and R >= 72):
            fast = f"{(C / e21 - 1) * 100:.0f}% above its 21-day average" if C > e21 + 2 * A else f"RSI {R:.0f}, overbought"
            return {"call": "TAKE PROFIT", "why": f"Strong uptrend, but up too far too fast ({fast}). Consider selling part, and sell the rest if it closes below {r(trail)}.", "level": r(trail)}
        return {"call": "HOLD", "why": f"Uptrend intact. Sell if it closes below {r(trail)}.", "level": r(trail)}
    return {"call": "WATCH", "why": f"Trend unclear: in between its averages. Hold, but sell if it closes below {r(low10)}.", "level": r(low10)}


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    positions = json.loads(Path(sys.argv[1]).read_text())
    bars = {}
    for arg in sys.argv[2:]:
        sym, _, f = arg.partition("=")
        try:
            d = json.loads(Path(f).read_text())
            bars[sym] = (d.get("data") or {}).get("kline_list") or []
        except Exception as e:
            print(f"{sym}: could not read {f}: {e}", file=sys.stderr)
    order = {"SELL": 0, "TAKE PROFIT": 1, "WATCH": 2, "HOLD": 3}
    items = []
    for p in positions:
        b = bars.get(p["sym"], [])
        if b:
            p["price"] = b[-1]["close"]  # the latest daily close, the same price the call is based on
        # no quantities or buy prices: the repository is public, so only the gain % is kept
        it = {k: p.get(k) for k in ("sym", "name", "broker", "price", "ccy")}
        it["_size"] = (p.get("qty") or 0) * (p.get("price") or 0)
        it["pl"] = round((p["price"] / p["cost"] - 1) * 100, 1) if p.get("cost") else None
        it["asOf"] = str(b[-1]["date"]) if b else None
        it.update(call_for(p, b))
        items.append(it)
    items.sort(key=lambda x: (order[x["call"]], -x.pop("_size")))
    out = {"updated": datetime.now(timezone.utc).isoformat(timespec="seconds"), "items": items}
    (ROOT / "holdings.json").write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n")
    for it in items:
        print(f'{it["call"]:12} {it["sym"]:10} {it["pl"]}%  {it["why"]}')


if __name__ == "__main__":
    main()
