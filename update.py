#!/usr/bin/env python3
"""
BTC 4-jaren-cyclus — wekelijkse update.

Haalt de volledige dagelijkse BTC-prijshistoriek op (sinds aug. 2010),
berekent cyclus-toppen (ATH), cyclus-bodems (ATL), halving-vensters
(500 dagen voor / 500 dagen na) en de huidige positie in de cyclus,
en schrijft alles naar data/*.json voor de webapp.

Elke run wordt bewaard in:
  logs/update.log            leesbare regel per run
  logs/weekly_history.csv    één rij per run (prijs, ATH, drawdown, fase ...)
  logs/snapshots/DATUM.json  volledige momentopname
  data/log.json              logboek dat de app toont

Alleen de standaardbibliotheek van Python is nodig.
"""
from __future__ import annotations

import csv
import json
import shutil
import subprocess
import sys
import urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
LOGS = ROOT / "logs"
SNAP = LOGS / "snapshots"

PRICE_URL = "https://api.blockchain.info/charts/market-price?timespan=all&format=json&sampled=false"
HEIGHT_URLS = ["https://mempool.space/api/blocks/tip/height", "https://blockchain.info/q/getblockcount"]
DIFF_URL = "https://mempool.space/api/v1/difficulty-adjustment"

HALVINGS = [  # (nummer, blokhoogte, datum, beloning na halving)
    (1, 210_000, date(2012, 11, 28), 25),
    (2, 420_000, date(2016, 7, 9), 12.5),
    (3, 630_000, date(2020, 5, 11), 6.25),
    (4, 840_000, date(2024, 4, 20), 3.125),
]
NEXT_HALVING_BLOCK = 1_050_000
WINDOW = 500                 # dagen voor/na halving
CYCLE_TOP_MIN_DAYS = 365     # een ATH die >= 1 jaar niet gebroken werd = cyclus-top
SECONDARY_DD = 0.25          # tussentijdse ATH: daarna >= 25% gedaald voor nieuwe ATH
BIG_MOVE = 0.15              # weekbeweging >= 15% wordt gelogd als 'grote beweging'
UNEXPLAINED_FROM = date(2024, 1, 1)   # grote bewegingen vanaf hier zonder gebeurtenis = 'onverklaard'
UNEXPLAINED_DAYS = 10        # gebeurtenis binnen zoveel dagen telt als verklaring

UA = {"User-Agent": "btc-cycle-tracker/1.0"}
# Huidige cyclus: echte intraday-top en -bodem van de Bybit perpetual (BTCUSDT.P)
BYBIT_KLINE = "https://api.bybit.com/v5/market/kline?category=linear&symbol=BTCUSDT&interval=D&start={start}&limit=1000"
BYBIT_CACHE = DATA / "bybit_cycle.json"   # laatste geslaagde waarde (Bybit blokkeert o.a. Amerikaanse servers)
# Dagkaarsen (hoog/laag) voor de intraday-waarden bij gebeurtenissen
BYBIT_START = date(2020, 3, 25)            # eerste dag van BTCUSDT.P
BITSTAMP_START = date(2011, 8, 18)         # eerste dag Bitstamp BTC/USD
BITSTAMP_OHLC = "https://www.bitstamp.net/api/v2/ohlc/btcusd/?step=86400&limit=1000&start={start}"
OHLC_CACHE = DATA / "ohlc_daily.json"
CM_URL = ("https://community-api.coinmetrics.io/v4/timeseries/asset-metrics?assets=btc"
          "&metrics=PriceUSD,CapMVRVCur&frequency=1d&page_size=10000&start_time=2010-07-01")
FNG_URL = "https://api.alternative.me/fng/?limit=0"


# ---------------------------------------------------------------- helpers
def _get(url: str, timeout: int) -> str:
    """urllib eerst; bij SSL-/certificaatproblemen terugvallen op curl."""
    try:
        req = urllib.request.Request(url, headers=UA)
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.read().decode()
    except Exception:
        if not shutil.which("curl"):
            raise
        out = subprocess.run(["curl", "-sfL", "--max-time", str(timeout), "-A", UA["User-Agent"], url],
                             capture_output=True, text=True, check=True)
        return out.stdout


def fetch_json(url: str, timeout: int = 60):
    return json.loads(_get(url, timeout))


def fetch_text(url: str, timeout: int = 30) -> str:
    return _get(url, timeout).strip()


def d2s(d: date) -> str:
    return d.isoformat()


def s2d(s: str) -> date:
    return date.fromisoformat(s)


def pct(a: float | None, b: float | None) -> float | None:
    if a is None or b is None or a == 0:
        return None
    return round((b / a - 1) * 100, 1)


def rnd(p: float | None) -> float | None:
    if p is None:
        return None
    if p >= 100:
        return round(p, 0)
    if p >= 1:
        return round(p, 2)
    return round(p, 4)


# ---------------------------------------------------------------- data
def load_prices() -> list[tuple[date, float]]:
    raw = fetch_json(PRICE_URL)["values"]
    out: dict[date, float] = {}
    for p in raw:
        if p["y"] and p["y"] > 0:
            out[datetime.fromtimestamp(p["x"], timezone.utc).date()] = float(p["y"])
    series = sorted(out.items())
    if len(series) < 5000:
        raise RuntimeError(f"te weinig prijspunten ontvangen ({len(series)})")
    return series


def price_on(series, idx: dict, d: date, max_back: int = 4):
    for k in range(max_back + 1):
        dd = d - timedelta(days=k)
        if dd in idx:
            return dd, idx[dd]
    return None, None


def block_info():
    height, avg = None, 600.0
    for u in HEIGHT_URLS:
        try:
            height = int(fetch_text(u))
            break
        except Exception:
            continue
    try:
        avg = fetch_json(DIFF_URL)["timeAvg"] / 1000.0
    except Exception:
        pass
    return height, avg


# ---------------------------------------------------------------- analyse
def find_aths(series):
    """Alle ATH-pieken + classificatie (cyclus / tussentijds)."""
    peaks = []           # (date, price, end_date_of_reign, maxdd_before_break, bottom)
    cur_ath, cur_d = 0.0, None
    low_since, low_d = float("inf"), None
    for d, p in series:
        if p > cur_ath:
            if cur_d is not None:
                peaks.append(dict(date=cur_d, price=cur_ath, broken=d, low=low_since, low_date=low_d))
            cur_ath, cur_d = p, d
            low_since, low_d = float("inf"), None
        elif p < low_since:
            low_since, low_d = p, d
    peaks.append(dict(date=cur_d, price=cur_ath, broken=None, low=low_since, low_date=low_d))
    last_day = series[-1][0]
    res = []
    for pk in peaks:
        end = pk["broken"] or last_day
        reign = (end - pk["date"]).days
        dd = (1 - pk["low"] / pk["price"]) if pk["low"] != float("inf") else 0
        kind = None
        if reign >= CYCLE_TOP_MIN_DAYS:
            kind = "cycle"
        elif dd >= SECONDARY_DD:
            kind = "secondary"
        if pk["broken"] is None and kind is None:
            kind = "current"
        if kind:
            res.append(dict(
                date=d2s(pk["date"]), price=rnd(pk["price"]), kind=kind,
                stood_days=reign, still_standing=pk["broken"] is None,
                max_drawdown=round(dd * 100, 1),
                low=rnd(pk["low"]) if pk["low"] != float("inf") else None,
                low_date=d2s(pk["low_date"]) if pk["low_date"] else None,
            ))
    return res


def find_cycle_bottoms(series, cycle_tops):
    """Laagste punt tussen twee cyclus-toppen (of sinds de laatste top)."""
    bottoms = []
    tops = [s2d(t["date"]) for t in cycle_tops]
    for i, t in enumerate(tops):
        nxt = tops[i + 1] if i + 1 < len(tops) else None
        window = [(d, p) for d, p in series if d > t and (nxt is None or d < nxt)]
        if not window:
            continue
        d, p = min(window, key=lambda x: x[1])
        top_p = cycle_tops[i]["price"]
        confirmed = nxt is not None or (series[-1][0] - d).days >= 180
        bottoms.append(dict(
            date=d2s(d), price=rnd(p), after_top=d2s(t),
            drawdown=round((1 - p / top_p) * 100, 1),
            days_from_top=(d - t).days, confirmed=confirmed,
        ))
    return bottoms


def halving_windows(series, idx, height, avg_block):
    today = series[-1][0]
    out = []
    items = list(HALVINGS)
    if height:
        remaining = NEXT_HALVING_BLOCK - height
        est = today + timedelta(seconds=remaining * 600)
        est_cur = today + timedelta(seconds=remaining * avg_block)
        items.append((5, NEXT_HALVING_BLOCK, est, 1.5625))
    else:
        est_cur, remaining = None, None
    for n, blk, hd, reward in items:
        rec = dict(n=n, block=blk, date=d2s(hd), reward_after=reward,
                   estimated=n == 5, points={})
        for key, off in (("before", -WINDOW), ("halving", 0), ("after", WINDOW)):
            target = hd + timedelta(days=off)
            dd, p = price_on(series, idx, target)
            rec["points"][key] = dict(date=d2s(target), price=rnd(p), future=target > today)
        pb, ph, pa = (rec["points"][k]["price"] for k in ("before", "halving", "after"))
        rec["change_before_to_halving"] = pct(pb, ph)
        rec["change_halving_to_after"] = pct(ph, pa)
        rec["change_total"] = pct(pb, pa)
        # max en min binnen het venster van 1000 dagen
        win = [(d, p) for d, p in series
               if hd - timedelta(days=WINDOW) <= d <= hd + timedelta(days=WINDOW)]
        if win:
            hi = max(win, key=lambda x: x[1]); lo = min(win, key=lambda x: x[1])
            rec["window_high"] = dict(date=d2s(hi[0]), price=rnd(hi[1]))
            rec["window_low"] = dict(date=d2s(lo[0]), price=rnd(lo[1]))
        if n == 5:
            rec["blocks_remaining"] = remaining
            rec["est_date_current_speed"] = d2s(est_cur) if est_cur else None
            rec["avg_block_seconds"] = round(avg_block, 1)
        out.append(rec)
    return out


def cycle_stats(series, idx, halvings, cycle_tops, bottoms):
    """Per cyclus: halving -> top -> bodem, in dagen (voor vergelijking)."""
    rows = []
    hd = [s2d(h["date"]) for h in halvings]
    for i, h in enumerate(halvings[:-1]):
        start, end = hd[i], hd[i + 1]
        top = next((t for t in cycle_tops if start <= s2d(t["date"]) < end), None)
        bot = next((b for b in bottoms if start <= s2d(b["date"]) < end), None)
        _, ph = price_on(series, idx, start)
        rows.append(dict(
            cycle=h["n"], halving=h["date"], halving_price=rnd(ph),
            top_date=top["date"] if top else None, top_price=top["price"] if top else None,
            days_halving_to_top=(s2d(top["date"]) - start).days if top else None,
            gain_halving_to_top=pct(ph, top["price"]) if top else None,
            bottom_date=bot["date"] if bot else None, bottom_price=bot["price"] if bot else None,
            bottom_confirmed=bot["confirmed"] if bot else None,
            days_top_to_bottom=bot["days_from_top"] if bot else None,
            days_halving_to_bottom=(s2d(bot["date"]) - start).days if bot else None,
            drawdown=bot["drawdown"] if bot else None,
        ))
    return rows


def current_position(series, halvings, cycle_tops, bottoms, stats, all_aths):
    today, price = series[-1]
    last_h = max((h for h in halvings if not h["estimated"]), key=lambda h: h["date"])
    next_h = next(h for h in halvings if h["estimated"]) if any(h["estimated"] for h in halvings) else None
    lh = s2d(last_h["date"])
    days_since = (today - lh).days
    cycle_len = (s2d(next_h["date"]) - lh).days if next_h else 1460
    ath = max(all_aths, key=lambda a: a["price"])
    dd = round((1 - price / ath["price"]) * 100, 1)
    last_bottom = bottoms[-1] if bottoms else None

    hist = [s for s in stats if s["days_halving_to_top"] is not None and s["cycle"] < last_h["n"]]
    histb = [s for s in stats if s["days_halving_to_bottom"] is not None and s["bottom_confirmed"]
             and s["cycle"] < last_h["n"]]
    top_rng = [min(s["days_halving_to_top"] for s in hist), max(s["days_halving_to_top"] for s in hist)] if hist else None
    bot_rng = [min(s["days_halving_to_bottom"] for s in histb), max(s["days_halving_to_bottom"] for s in histb)] if histb else None

    # Fase volgens historisch patroon (tijd sinds halving)
    if top_rng and days_since < top_rng[0]:
        phase, phase_txt = "expansie", "Bull-markt na halving (historisch richting top)"
    elif top_rng and days_since <= top_rng[1] + 30:
        phase, phase_txt = "top-zone", "Historische top-zone (dag %d–%d na halving)" % tuple(top_rng)
    elif bot_rng and days_since <= bot_rng[1] + 60:
        phase, phase_txt = "bear", "Bear-markt / correctie richting cyclusbodem"
    elif days_since < cycle_len - 500:
        phase, phase_txt = "accumulatie", "Bodemvorming / accumulatie"
    else:
        phase, phase_txt = "pre-halving", "Opbouw naar de volgende halving (laatste 500 dagen)"

    return dict(
        date=d2s(today), price=rnd(price),
        last_halving=last_h["date"], next_halving_est=next_h["date"] if next_h else None,
        days_since_halving=days_since,
        days_to_next_halving=(s2d(next_h["date"]) - today).days if next_h else None,
        cycle_length_est=cycle_len,
        cycle_progress=round(days_since / cycle_len * 100, 1),
        ath=ath, drawdown_from_ath=dd,
        days_since_ath=(today - s2d(ath["date"])).days,
        last_bottom=last_bottom,
        days_since_last_bottom=(today - s2d(last_bottom["date"])).days if last_bottom else None,
        gain_from_last_bottom=pct(last_bottom["price"], price) if last_bottom else None,
        hist_days_halving_to_top=top_rng, hist_days_halving_to_bottom=bot_rng,
        phase=phase, phase_text=phase_txt,
        in_pre_window=bool(next_h) and (s2d(next_h["date"]) - today).days <= WINDOW,
        in_post_window=days_since <= WINDOW,
    )


def _ts(d: date) -> int:
    return int(datetime(d.year, d.month, d.day, tzinfo=timezone.utc).timestamp())


def _bybit_range(start_day: date, end_day: date):
    """Bybit BTCUSDT.P dagkaarsen {dag: (open, hoog, laag, slot)} tussen start_day en end_day (per 1000 dagen)."""
    out = {}
    d = start_day
    while d <= end_day:
        e = min(d + timedelta(days=999), end_day)
        url = BYBIT_KLINE.format(start=_ts(d) * 1000) + f"&end={_ts(e) * 1000 + 86_399_000}"
        for r in fetch_json(url)["result"]["list"]:
            out[datetime.fromtimestamp(int(r[0]) / 1000, timezone.utc).date()] = tuple(float(x) for x in r[1:5])
        d = e + timedelta(days=1)
    return out


def _bitstamp_range(start_day: date, end_day: date):
    out = {}
    t = _ts(start_day)
    while t <= _ts(end_day):
        rows = fetch_json(BITSTAMP_OHLC.format(start=t))["data"]["ohlc"]
        if not rows:
            break
        for r in rows:
            out[datetime.fromtimestamp(int(r["timestamp"]), timezone.utc).date()] = tuple(float(r[k]) for k in ("open", "high", "low", "close"))
        t = int(rows[-1]["timestamp"]) + 86400
        if len(rows) < 1000:
            break
    return out


def load_ohlc(last_day: date):
    """Dagkaarsen (open/hoog/laag/slot) van Bybit .P (vanaf 2020) en Bitstamp (vanaf 2011), met cache in data/ohlc_daily.json.
    Alleen ontbrekende dagen worden opgehaald; de laatste bewaarde dag wordt altijd ververst (kan onvolledig zijn)."""
    cache = json.loads(OHLC_CACHE.read_text()) if OHLC_CACHE.exists() else {}
    res, status = {}, {}
    for name, first, fetch in (("bybit", BYBIT_START, _bybit_range), ("bitstamp", BITSTAMP_START, _bitstamp_range)):
        rows = {s2d(r[0]): tuple(r[1:]) for r in cache.get(name, []) if len(r) == 5}  # oud formaat (zonder open/slot) = opnieuw ophalen
        start = max(rows) if rows else first
        try:
            rows.update(fetch(start, last_day + timedelta(days=1)))
            status[name] = "live"
        except Exception:
            status[name] = "cache" if rows else "geen"
        res[name] = rows
    OHLC_CACHE.write_text(json.dumps({k: [[d2s(d)] + [round(x, 2) for x in v] for d, v in sorted(rows.items())]
                                      for k, rows in res.items()}, separators=(",", ":")))
    return res, status


def weekly_candles(series, ohlc):
    """Weekkaarsen (maandag-zondag) uit echte dagkaarsen: Bybit .P waar mogelijk, anders Bitstamp,
    en vóór aug. 2011 de gemiddelde dagprijs. Uitvoer: [[dagnummer maandag, open, hoog, laag, slot, bron]]."""
    epoch = date(1970, 1, 1)
    days = {d: (p, p, p, p, "a") for d, p in series}
    for d, v in ohlc.get("bitstamp", {}).items():
        days[d] = (*v, "s")
    for d, v in ohlc.get("bybit", {}).items():
        days[d] = (*v, "b")
    weeks = []
    for d in sorted(days):
        o, h, l, c, src = days[d]
        ws = (d - timedelta(days=d.weekday()) - epoch).days
        if weeks and weeks[-1][0] == ws:
            w = weeks[-1]
            w[2] = max(w[2], h); w[3] = min(w[3], l); w[4] = c
            if src < w[5]:
                w[5] = src
        else:
            if src == "a" and weeks:  # zonder echte open: slot van vorige week
                o = weeks[-1][4]; h = max(h, o); l = min(l, o)
            weeks.append([ws, o, h, l, c, src])
    return [[w[0]] + [rnd(x) for x in w[1:5]] + [w[5]] for w in weeks]


def load_onchain():
    """MVRV en realized price (gemiddelde aankoopprijs van alle BTC) van CoinMetrics (gratis 'community'-API).
    Realized price = prijs / MVRV. Bij een fout blijft het vorige bestand staan."""
    path = DATA / "onchain.json"
    try:
        url = CM_URL
        rows = []
        while url:
            j = fetch_json(url, timeout=90)
            rows += j["data"]
            url = j.get("next_page_url")
        epoch = date(1970, 1, 1)
        out = []
        for r in rows:
            if not r.get("CapMVRVCur") or not r.get("PriceUSD"):
                continue
            m, p = float(r["CapMVRVCur"]), float(r["PriceUSD"])
            out.append([(s2d(r["time"][:10]) - epoch).days, rnd(p / m), round(m, 3)])
        if len(out) > 3000:
            path.write_text(json.dumps(out, separators=(",", ":")))
            return out, "live"
    except Exception:
        pass
    return (json.loads(path.read_text()), "cache") if path.exists() else ([], "geen")


def load_sentiment():
    """Fear & Greed-index (alternative.me), volledige historiek sinds feb. 2018."""
    path = DATA / "sentiment.json"
    try:
        d = fetch_json(FNG_URL)["data"]
        epoch = date(1970, 1, 1)
        fng = sorted([[(datetime.fromtimestamp(int(x["timestamp"]), timezone.utc).date() - epoch).days, int(x["value"])] for x in d])
        if len(fng) > 1000:
            path.write_text(json.dumps(dict(fng=fng), separators=(",", ":")))
            return dict(fng=fng), "live"
    except Exception:
        pass
    return (json.loads(path.read_text()), "cache") if path.exists() else ({"fng": []}, "geen")


def _sma(vals, n):
    return sum(vals[-n:]) / n if len(vals) >= n else None


def indicators(series, onchain, sentiment):
    """Huidige cyclus-indicatoren + zone (voor meldingen bij zonewissel)."""
    p = [x[1] for x in series]
    price = p[-1]
    s111, s200, s350, s1400 = (_sma(p, n) for n in (111, 200, 350, 1400))
    mayer = price / s200
    w200 = price / s1400
    pi = s111 / (2 * s350)
    rp, mvrv = (onchain[-1][1], onchain[-1][2]) if onchain else (None, None)
    fng = sentiment["fng"][-1][1] if sentiment.get("fng") else None
    zone = dict(
        mayer="bodemzone" if mayer < 0.8 else "onder 200D" if mayer < 1 else "neutraal" if mayer <= 2.4 else "oververhit",
        w200="onder 200W" if w200 < 1 else "boven 200W",
        pi="TOP-SIGNAAL" if pi >= 1 else "geen signaal",
        mvrv=None if mvrv is None else "onder realized price" if mvrv < 1 else "neutraal" if mvrv < 3.5 else "oververhit",
        fng=None if fng is None else "extreme angst" if fng <= 20 else "angst" if fng < 45 else "neutraal" if fng <= 55 else "hebzucht" if fng < 80 else "extreme hebzucht",
    )
    return dict(mayer=round(mayer, 3), w200_ratio=round(w200, 3), w200=rnd(s1400), pi=round(pi, 3),
                realized_price=rp, mvrv=mvrv, fng=fng, zone=zone)


# ---------------------------------------------------------------- meldingen (ntfy)
SITE = "https://alicetin1905-ux.github.io/BTCTOPSANDBOTTOMS/"
ZONE_NAMES = dict(mayer="Mayer-multiple", w200="200-weeks gemiddelde", pi="Pi Cycle Top", mvrv="MVRV", fng="Fear & Greed")


def ntfy(title: str, body: str, tags: str = "", priority: str = "default"):
    """Stuur een melding naar de ntfy-app (topic uit de omgevingsvariabele NTFY_TOPIC). Zonder topic: niets."""
    import os
    topic = os.environ.get("NTFY_TOPIC", "").strip()
    if not topic:
        return False
    hdr = {"Title": title.encode("utf-8").decode("latin-1"), "Tags": tags, "Priority": priority, "Click": SITE, **UA}
    try:
        req = urllib.request.Request(f"https://ntfy.sh/{topic}", data=body.encode("utf-8"), headers=hdr, method="POST")
        urllib.request.urlopen(req, timeout=20).read()
    except Exception:
        args = ["curl", "-sf", "--max-time", "20", "-d", body, f"https://ntfy.sh/{topic}"]
        for k, v in hdr.items():
            args[1:1] = ["-H", f"{k}: {v}"]
        subprocess.run(args, capture_output=True)
    return True


def day_range(ohlc, d: date):
    """(hoog, laag, bron) van een dag: Bybit .P als die er is, anders Bitstamp."""
    for name, label in (("bybit", "Bybit .P"), ("bitstamp", "Bitstamp")):
        if d in ohlc.get(name, {}):
            _, h, l, _ = ohlc[name][d]
            return dict(high=round(h, 1), low=round(l, 1), src=label)
    return None


def enrich_events(series, idx, ohlc):
    path = DATA / "events.json"
    events = json.loads(path.read_text(encoding="utf-8"))
    for e in events:
        d = s2d(e["date"])
        _, p0 = price_on(series, idx, d)
        _, p30 = price_on(series, idx, d + timedelta(days=30))
        e["price"] = rnd(p0)
        e["change_30d"] = pct(p0, p30) if d + timedelta(days=30) <= series[-1][0] else None
        e["day"] = day_range(ohlc, d)
    events.sort(key=lambda e: e["date"])
    return events


def unexplained(moves, events):
    """Grote weekbewegingen zonder gebeurtenis in de buurt: hier ontbreekt nog een oorzaak."""
    ed = [s2d(e["date"]) for e in events]
    return [m for m in moves if s2d(m["date"]) >= UNEXPLAINED_FROM
            and not any(abs((s2d(m["date"]) - d).days) <= UNEXPLAINED_DAYS for d in ed)]


def big_moves(series, since: date | None):
    """Weekbewegingen >= BIG_MOVE sinds 'since' (voor het logboek)."""
    idx = dict(series)
    found = []
    for d, p in series:
        if since and d <= since:
            continue
        _, p7 = price_on(series, idx, d - timedelta(days=7))
        ch = pct(p7, p)
        if ch is not None and abs(ch) >= BIG_MOVE * 100:
            found.append(dict(date=d2s(d), change_7d=ch, price=rnd(p)))
    # alleen de sterkste dag per week houden
    out, last = [], None
    for m in found:
        if last and (s2d(m["date"]) - s2d(last["date"])).days < 7:
            if abs(m["change_7d"]) > abs(last["change_7d"]):
                out[-1] = m; last = m
            continue
        out.append(m); last = m
    return out


def bybit_daily(start_day: date):
    """Dagkaarsen van BTCUSDT.P (Bybit) vanaf start_day: [(datum, hoog, laag)], oud -> nieuw."""
    start = int(datetime(start_day.year, start_day.month, start_day.day, tzinfo=timezone.utc).timestamp() * 1000)
    rows = []
    while True:
        lst = fetch_json(BYBIT_KLINE.format(start=start))["result"]["list"]
        rows += lst
        if len(lst) < 1000:
            break
        start = max(int(r[0]) for r in lst) + 86_400_000
    out = {datetime.fromtimestamp(int(r[0]) / 1000, timezone.utc).date(): (float(r[2]), float(r[3])) for r in rows}
    return [(d, h, l) for d, (h, l) in sorted(out.items())]


def apply_bybit(aths, bottoms, last_day):
    """Top en bodem van de huidige cyclus vervangen door de intraday-waarden van Bybit BTCUSDT.P.
    Top = hoogste high vanaf 60 dagen voor de top (daggemiddelde); bodem = laagste low daarna.
    Geeft 'live', 'cache' of None terug."""
    if not bottoms:
        return None
    b = bottoms[-1]
    top = next((a for a in aths if a["date"] == b["after_top"]), None)
    if top is None:
        return None
    avg_top = top["date"]
    data, src = None, None
    try:
        rows = bybit_daily(s2d(avg_top) - timedelta(days=60))
        if rows:
            hi = max(rows, key=lambda r: r[1])
            after = [r for r in rows if r[0] > hi[0]]
            lo = min(after, key=lambda r: r[2]) if after else None
            data = dict(avg_top=avg_top, ath_date=d2s(hi[0]), ath=round(hi[1], 1),
                        low_date=d2s(lo[0]) if lo else None, low=round(lo[2], 1) if lo else None)
            src = "live"
            BYBIT_CACHE.write_text(json.dumps(data))
    except Exception:
        data = None
    if data is None and BYBIT_CACHE.exists():
        c = json.loads(BYBIT_CACHE.read_text())
        if c.get("avg_top") == avg_top:
            data, src = c, "cache"
    if not data:
        return None
    label = "Bybit BTCUSDT.P (intraday)"
    td = s2d(data["ath_date"])
    top.update(date=data["ath_date"], price=data["ath"], source=label,
               stood_days=(last_day - td).days if top["still_standing"] else top["stood_days"])
    b["after_top"] = data["ath_date"]
    if data["low"] is not None and not (src == "cache" and b["price"] < data["low"]):
        b.update(date=data["low_date"], price=data["low"], source=label)
    d = s2d(b["date"])
    b.update(drawdown=round((1 - b["price"] / top["price"]) * 100, 1), days_from_top=(d - td).days,
             confirmed=(last_day - d).days >= 180)
    top.update(low=b["price"], low_date=b["date"], max_drawdown=b["drawdown"])
    return src


# ---------------------------------------------------------------- main
def main() -> int:
    DATA.mkdir(exist_ok=True); LOGS.mkdir(exist_ok=True); SNAP.mkdir(exist_ok=True)
    run_at = datetime.now(timezone.utc).astimezone()
    log_path = DATA / "log.json"
    log = json.loads(log_path.read_text()) if log_path.exists() else []
    prev = log[-1] if log else None

    try:
        series = load_prices()
    except Exception as exc:  # netwerkfout: niets overschrijven, wel loggen
        msg = f"{run_at:%Y-%m-%d %H:%M} FOUT bij ophalen prijzen: {exc}"
        with open(LOGS / "update.log", "a", encoding="utf-8") as f:
            f.write(msg + "\n")
        print(msg, file=sys.stderr)
        return 1

    # zelfde datadag opnieuw gedraaid: vergelijk met de run daarvóór
    if prev and prev["data_date"] == d2s(series[-1][0]):
        log.pop()
        prev = log[-1] if log else None

    idx = dict(series)
    height, avg_block = block_info()
    aths = find_aths(series)
    cycle_tops = [a for a in aths if a["kind"] == "cycle"]
    bottoms = find_cycle_bottoms(series, cycle_tops)
    bybit_src = apply_bybit(aths, bottoms, series[-1][0])
    halvings = halving_windows(series, idx, height, avg_block)
    if bybit_src:  # hoogste/laagste punt in de halvingvensters ook op de Bybit-waarden zetten
        b = bottoms[-1]
        t = next(a for a in aths if a["date"] == b["after_top"])
        for h in halvings:
            hd = s2d(h["date"])
            inwin = lambda ds: hd - timedelta(days=WINDOW) <= s2d(ds) <= hd + timedelta(days=WINDOW)
            if h.get("window_low") and inwin(b["date"]) and b["price"] < h["window_low"]["price"]:
                h["window_low"] = dict(date=b["date"], price=b["price"])
            if h.get("window_high") and inwin(t["date"]) and t["price"] > h["window_high"]["price"]:
                h["window_high"] = dict(date=t["date"], price=t["price"])
    stats = cycle_stats(series, idx, halvings, cycle_tops, bottoms)
    now = current_position(series, halvings, cycle_tops, bottoms, stats, aths)
    ohlc, ohlc_status = load_ohlc(series[-1][0])
    events = enrich_events(series, idx, ohlc)
    open_moves = unexplained(big_moves(series, None), events)
    weeks = weekly_candles(series, ohlc)
    onchain, onchain_src = load_onchain()
    sentiment, sentiment_src = load_sentiment()
    ind = indicators(series, onchain, sentiment)
    atl = min(series, key=lambda x: x[1])

    # 7-daagse verandering
    _, p7 = price_on(series, idx, series[-1][0] - timedelta(days=7))
    now["change_7d"] = pct(p7, series[-1][1])
    now["block_height"] = height

    since = s2d(prev["data_date"]) if prev else series[-1][0] - timedelta(days=7)
    moves = big_moves(series, since)
    new_aths = [a for a in aths if prev and a["date"] > prev["data_date"]]

    summary = dict(
        generated=run_at.isoformat(timespec="seconds"),
        source="blockchain.info — gemiddelde dagprijs (USD) over grote beurzen",
        first_date=d2s(series[0][0]), last_date=d2s(series[-1][0]),
        atl=dict(date=d2s(atl[0]), price=rnd(atl[1])),
        now=now, aths=aths, cycle_bottoms=bottoms, halvings=halvings,
        cycles=stats, window_days=WINDOW,
        bybit_low_source=bybit_src,
        ohlc_source=ohlc_status, onchain_source=onchain_src, sentiment_source=sentiment_src,
        indicators=ind,
        unexplained_moves=open_moves,
        unexplained_rule=dict(min_move=BIG_MOVE * 100, days=UNEXPLAINED_DAYS, since=d2s(UNEXPLAINED_FROM)),
    )

    epoch = date(1970, 1, 1)
    prices_out = [[(d - epoch).days, rnd(p)] for d, p in series]
    (DATA / "prices.json").write_text(json.dumps(prices_out, separators=(",", ":")))
    (DATA / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=1))
    (DATA / "events_enriched.json").write_text(json.dumps(events, ensure_ascii=False, indent=1))
    (DATA / "weekly.json").write_text(json.dumps(weeks, separators=(",", ":")))

    entry = dict(
        run=run_at.isoformat(timespec="seconds"), data_date=now["date"], price=now["price"],
        change_7d=now["change_7d"], change_since_prev=pct(prev["price"], now["price"]) if prev else None,
        ath=now["ath"]["price"], ath_date=now["ath"]["date"], drawdown=now["drawdown_from_ath"],
        days_since_halving=now["days_since_halving"], days_to_next_halving=now["days_to_next_halving"],
        cycle_progress=now["cycle_progress"], phase=now["phase"], block_height=height,
        next_halving_est=now["next_halving_est"],
        big_moves=moves, unexplained=unexplained(moves, events), open_unexplained=len(open_moves),
        new_aths=[dict(date=a["date"], price=a["price"]) for a in new_aths],
        cycle_low=bottoms[-1]["price"] if bottoms else None, cycle_low_date=bottoms[-1]["date"] if bottoms else None,
        cycle_low_source=bottoms[-1].get("source", "daggemiddelde") if bottoms else None,
        ind=ind,
    )
    log.append(entry)
    log_path.write_text(json.dumps(log, ensure_ascii=False, indent=1))
    (SNAP / f"{now['date']}.json").write_text(json.dumps(summary, ensure_ascii=False, indent=1))

    csv_path = LOGS / "weekly_history.csv"
    header = ["run", "data_date", "price", "change_7d", "ath", "drawdown_pct",
              "days_since_halving", "days_to_next_halving", "cycle_progress_pct",
              "phase", "block_height", "next_halving_est", "cycle_low", "cycle_low_date"]
    rows = list(csv.reader(open(csv_path, encoding="utf-8"))) if csv_path.exists() else []
    if not rows or rows[0] != header:  # nieuwe kolommen: oude rijen aanvullen
        rows = [header] + [r + [""] * (len(header) - len(r)) for r in rows[1:]]
    rows.append([entry["run"], entry["data_date"], entry["price"], entry["change_7d"],
                 entry["ath"], entry["drawdown"], entry["days_since_halving"],
                 entry["days_to_next_halving"], entry["cycle_progress"], entry["phase"],
                 height, entry["next_halving_est"], entry["cycle_low"], entry["cycle_low_date"]])
    with open(csv_path, "w", newline="", encoding="utf-8") as f:
        csv.writer(f).writerows(rows)

    line = (f"{run_at:%Y-%m-%d %H:%M} OK  BTC ${now['price']:,.0f}  7d {now['change_7d']:+.1f}%  "
            f"ATH ${now['ath']['price']:,.1f} ({now['ath']['date']})  drawdown -{now['drawdown_from_ath']}%  "
            f"dag {now['days_since_halving']} na halving ({now['cycle_progress']}%)  fase: {now['phase']}  "
            f"volgende halving ~{now['next_halving_est']}")
    if bottoms:
        b = bottoms[-1]
        line += (f"  low ${b['price']:,.1f} ({b['date']}, "
                 f"{'Bybit .P' + (' cache' if bybit_src == 'cache' else '') if b.get('source') else 'daggemiddelde'})")
    if moves:
        line += "  | grote bewegingen: " + ", ".join(f"{m['date']} {m['change_7d']:+.0f}%" for m in moves)
    if open_moves:
        line += f"  | ONVERKLAARD ({len(open_moves)}): " + ", ".join(f"{m['date']} {m['change_7d']:+.0f}%" for m in open_moves)
    if new_aths:
        line += "  | NIEUWE ATH: " + ", ".join(f"{a['date']} ${a['price']:,.0f}" for a in new_aths)
    with open(LOGS / "update.log", "a", encoding="utf-8") as f:
        f.write(line + "\n")
    print(line)
    send_notifications(now, prev, bottoms, ind, unexplained(moves, events), new_aths)
    return 0


def _usd(v, dec=0):
    return "$" + f"{v:,.{dec}f}".replace(",", " ").replace(".", ",").replace(" ", ".")


def _n(v, dec=2):
    return (f"{v:+.{dec}f}" if dec == 1 else f"{v:.{dec}f}").replace(".", ",")


def send_notifications(now, prev, bottoms, ind, new_unexplained, new_aths):
    """Wekelijkse samenvatting + aparte melding bij nieuwe cycluslow, zonewissel van een indicator of onverklaarde beweging."""
    b = bottoms[-1] if bottoms else None
    z = ind["zone"]
    body = [f"{_usd(now['price'])} · 7d {_n(now['change_7d'], 1)}% · {now['drawdown_from_ath']:.0f}% onder ATH".replace("7d -", "7d −"),
            f"Fase: {now['phase']} · dag {now['days_since_halving']} na halving · halving 5 over {now['days_to_next_halving']} d"]
    if b:
        body.append(f"Laagste sinds top: {_usd(b['price'], 1)} ({b['date']})")
    body.append(f"Mayer {_n(ind['mayer'])} ({z['mayer']}) · 200W {_n(ind['w200_ratio'])}x · Pi {_n(ind['pi'])}")
    if ind.get("mvrv"):
        body.append(f"MVRV {_n(ind['mvrv'])} · realized price {_usd(ind['realized_price'])}")
    if ind.get("fng") is not None:
        body.append(f"Fear & Greed {ind['fng']} ({z['fng']})")
    sent = ntfy(f"BTC weekupdate {now['date']}", "\n".join(body), tags="bar_chart")
    if not sent:
        return
    alerts = []
    if prev and prev.get("cycle_low") and b and b["price"] < prev["cycle_low"] - 0.05:
        alerts.append(f"Nieuwe cycluslow: {_usd(b['price'], 1)} op {b['date']} (vorige: {_usd(prev['cycle_low'], 1)})")
    for a in new_aths:
        alerts.append(f"Nieuwe ATH: {_usd(a['price'])} op {a['date']}")
    pz = (prev or {}).get("ind", {}).get("zone", {})
    for k, v in z.items():
        if v and pz.get(k) and pz[k] != v:
            alerts.append(f"{ZONE_NAMES[k]}: {pz[k]} -> {v}")
    if alerts:
        ntfy("BTC: signaal gewijzigd", "\n".join(alerts), tags="rotating_light", priority="high")
    if new_unexplained:
        ntfy("BTC: grote beweging zonder verklaring",
             "\n".join(f"{m['date']}: {m['change_7d']:+.0f}% in 7 dagen ({_usd(m['price'])})" for m in new_unexplained)
             + "\nNog geen gebeurtenis in de tijdlijn. Vraag Claude om de oorzaak toe te voegen.", tags="warning", priority="high")


if __name__ == "__main__":
    sys.exit(main())
