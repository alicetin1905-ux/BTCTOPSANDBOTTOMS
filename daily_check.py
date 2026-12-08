#!/usr/bin/env python3
"""
Dagelijkse check (2x per dag via GitHub Actions, zonder commit).
Stuurt alleen een melding naar de ntfy-app als er iets bijzonders gebeurt:
  - nieuwe cycluslow (onder de laagste prijs sinds de top)
  - nieuwe all-time high
  - beweging van >= 7% in 24 uur
De prijs komt van Bitstamp (Bybit blokkeert de servers van GitHub).
Wat al gemeld werd, staat in .daily_state.json (bewaard via de Actions-cache), zodat dezelfde melding niet blijft terugkomen.
"""
from __future__ import annotations

import json
import sys
from datetime import datetime, timezone
from pathlib import Path

from update import DATA, ROOT, _usd, fetch_json, ntfy

TICKER = "https://www.bitstamp.net/api/v2/ticker/btcusd/"
MOVE_24H = 7.0
STATE = ROOT / ".daily_state.json"


def main() -> int:
    s = json.loads((DATA / "summary.json").read_text())
    b = s["cycle_bottoms"][-1]
    ath = s["now"]["ath"]
    state = json.loads(STATE.read_text()) if STATE.exists() else {}
    t = fetch_json(TICKER)
    last, hi, lo, ch = float(t["last"]), float(t["high"]), float(t["low"]), float(t["percent_change_24"])
    today = datetime.now(timezone.utc).date().isoformat()
    msgs = []

    low_ref = min(b["price"], state.get("low_alerted", float("inf")))
    if not b.get("confirmed") and lo < low_ref:
        msgs.append(("BTC: nieuwe cycluslow", f"24u-laag {_usd(lo)} (Bitstamp) ligt onder de vorige laagste prijs sinds de top "
                     f"({_usd(low_ref, 1)}). Nu {_usd(last)}.", "chart_with_downwards_trend", "high"))
        state["low_alerted"] = lo
    high_ref = max(ath["price"], state.get("high_alerted", 0))
    if hi > high_ref:
        msgs.append(("BTC: nieuwe all-time high", f"24u-hoog {_usd(hi)} (Bitstamp), vorige ATH {_usd(high_ref, 1)}.", "tada", "high"))
        state["high_alerted"] = hi
    if abs(ch) >= MOVE_24H and state.get("move_day") != today:
        msgs.append((f"BTC {ch:+.1f}% in 24 uur".replace(".", ","), f"Nu {_usd(last)} · 24u laag {_usd(lo)} · hoog {_usd(hi)}.",
                     "chart_with_upwards_trend" if ch > 0 else "chart_with_downwards_trend", "default"))
        state["move_day"] = today

    for title, body, tags, prio in msgs:
        ntfy(title, body, tags=tags, priority=prio)
    STATE.write_text(json.dumps(state))
    print(f"{today} BTC {last:,.0f}  24u {ch:+.1f}%  laag {lo:,.0f}  hoog {hi:,.0f}  meldingen: {len(msgs)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
