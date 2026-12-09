/* Paper Trade Bot — volledig gesimuleerd in de browser. Er worden GEEN echte orders geplaatst.
 *
 * v3 (actief): SCHAKELAAR LONG / SHORT / WAIT op de 1-uurskaart (EMA20 vs EMA50 met 0,15% marge, op de laatst
 * afgesloten 1u-kaars); de agents rekenen op 30m-kaarsen. LONG → long vasthouden, SHORT → short vasthouden, WAIT → geen positie. Stop en
 * meeschuivende stop op 5× de 1u-ATR (maar altijd vóór de liquidatieprijs); wisselt de schakelaar, dan gaat
 * de positie dicht. 10× hefboom, grootte zo dat een stop 5% van de balans kost.
 * Getest sept 2020 – dec 2026: ca. +60%, grootste daling ca. 26%, ~54 trades per jaar.
 * De agents bepalen mee of er ingestapt wordt: alleen als hun totaalscore in de richting van de schakelaar wijst
 * (long: score ≥ 0, short: score ≤ 0). Uitstappen gebeurt door de stop of door de schakelaar.
 *
 * 1 hoofdagent + 5 subagenten op 1-uurskaarsen van Bybit BTCUSDT.P:
 *   1. Trend      EMA 20/50/200, EMA-helling, Supertrend, ADX
 *   2. Momentum   RSI, MACD-histogram, Stoch RSI, ROC
 *   3. Volume     OBV, volumepieken, 4d-VWAP, koop/verkoop-delta
 *   4. Liquidaties geschatte liquidatieclusters (uit OI-opbouw) + live liquidaties (websocket)
 *   5. Funding/OI  funding rate (contrair) en OI-verandering t.o.v. prijs
 * Elke subagent geeft een score van −100 (bearish) tot +100 (bullish). De hoofdagent weegt ze,
 * beslist LONG / SHORT / WAIT en kiest 3×, 5× of 7× hefboom op basis van de sterkte van de score.
 * Filters (v2, getest op 9 marktfases 2022–2026): alleen in de richting van een duidelijke dagtrend
 * (EMA20 vs EMA50 op de dagkaars, >2% uit elkaar) en alleen bij ADX(1h) ≥ 20.
 * Risico: 2,5% van de balans per trade, stop op 3× ATR. TP1 = 1,5R (33% sluiten, stop naar break-even),
 * TP2 = 3R (25% sluiten), rest met trailing stop (3× ATR). Kosten: 0,055% taker fee + funding.
 * De status staat in localStorage; bij het openen speelt de bot de gemiste kaarsen na.
 */
"use strict";
(function () {
  const TF = 30, TFMS = TF * 60000, KEY = "btc-paperbot-v3"; // 30m-kaarsen: de agents beslissen elk half uur
  const DAYN = Math.round(864e5 / TFMS), hrs = (n) => String((n * TF) / 60).replace(".", ",") + "u"; // kaarsen per dag; n kaarsen als uren
  const START_BAL = 1000, RISK = 0.05, FEE = 0.00055, MM = 0.005, WARMUP = 300;
  // Orders: instap met een limietorder (maker-fee) op een pullback van PULL × ATR onder (long) / boven (short) de slotkoers,
  // TTL uur geldig. TP1/TP2 zijn ook limietorders (maker). Stops blijven stop-market (taker). PULL < 0 = market-instap.
  // Getest (9 fases): pullback-instap (0–1,5× ATR, met/zonder market-terugval) was gemiddeld níet beter dan market,
  // omdat de sterkste bewegingen vaak niet terugkomen en dus gemist worden. TP-limietorders helpen wel een beetje.
  const MAKER = 0.0002, PULL = -1, TTL = 4, LIMIT_TP = true, FALLBACK = false;
  // Range-modus: als de dagtrend neutraal is (zijwaartse markt) handelt de bot terug naar het midden (mean reversion):
  // long onder de onderste / short boven de bovenste 1u-Bollinger-band (n, k) met RSI-uiterste. Kleiner risico, vaste doelen, tijdstop.
  // Getest sept 2020 – dec 2026 (1u-Bollinger en 20-dagen-range, diverse instellingen): verliesgevend in elke variant → uit.
  // type "bb" = Bollinger + RSI; type "liq" = handelen tussen de twee grootste geschatte liquidatieclusters:
  // de prijs veegt een cluster weg en sluit er weer voorbij (liquidity sweep) → instap richting het grootste cluster aan de overkant.
  const SWITCH = { on: true, hours: 1, margin: 0.0015, mult: 5, lev: 10, mMin: 0, mMax: 1, agT: 0, agN: 0 }; // 1u-kaart, 0,15% drempel, stop 5× ATR; agents op 30m-kaarsen, 10× hefboom; grootte puur uit 5% risico
  // Getest (sept 2020 – dec 2026): 12u/1%/2,5× +144% (daling 41%); 6u/0,5%/3× +217% (daling 46%, ~65 trades/jaar, sinds 2023 +188% vs +50%).
  // Let op: 6u is gevoeliger voor de instellingen (0,7% drempel: +50%; stop 2,5×: +88%).
  // 2u/0,3%/4× (1u-agents): +77%, daling 65%, ~150 trades/jaar; 2u met stop 3× verliest (−29% tot −55%).
  // 1u-trend + 30m-agents (actief), raster stop 2–8× × drempel 0–2%: beste 5×/0,15% +333% (daling 61%, ~295 trades/jaar);
  //   buren 4,5×/0,15% +367%, 5×/0,2% +339%, 6×/0,15% +240%; stop 3× verliest overal (3×/0,5%: −95%); rustiger: 6×/1,25% +100% (daling 37%).
  const SWH = SWITCH.hours + "u", SWM = String(SWITCH.margin * 100).replace(".", ",") + "%";
  // agT: instap alleen als de agents-score in de richting van de schakelaar minstens agT is (null = agents beslissen niet mee);
  // agN: en minstens agN agents in die richting. Sluiten gebeurt altijd door stop of schakelaar.
  // schakelaar-kaarsen (SWITCH.hours) uit de basiskaarsen (TF); per kaars EMA20/EMA50, ATR(14) en de stand van de schakelaar
  function switchBars(C) {
    const P = SWITCH.hours * 36e5, bars = [], idx = new Map();
    for (const k of C) { const t = Math.floor(k.t / P) * P, j = idx.get(t);
      if (j == null) { idx.set(t, bars.length); bars.push({ t, o: k.o, h: k.h, l: k.l, c: k.c }); } else { const x = bars[j]; x.h = Math.max(x.h, k.h); x.l = Math.min(x.l, k.l); x.c = k.c; } }
    let e20, e50, atr;
    bars.forEach((b, i) => {
      e20 = e20 == null ? b.c : b.c * 2 / 21 + e20 * 19 / 21; e50 = e50 == null ? b.c : b.c * 2 / 51 + e50 * 49 / 51;
      const pc = i ? bars[i - 1].c : b.c, tr = Math.max(b.h - b.l, Math.abs(b.h - pc), Math.abs(b.l - pc)); atr = atr == null ? tr : (atr * 13 + tr) / 14;
      const sp = e20 / e50 - 1; Object.assign(b, { e20, e50, atr, sp, reg: sp > SWITCH.margin && b.c > e50 ? 1 : sp < -SWITCH.margin && b.c < e50 ? -1 : 0 });
    });
    return { P, bars, at: (t) => { const j = idx.get(Math.floor(t / P) * P); return j ? bars[j - 1] : null; } }; // laatst áfgesloten schakelaar-kaars
  }
  const RG = { on: false, type: "bb", n: 20, k: 2, lo: 30, hi: 70, risk: 0.5, stop: 2, ttl: 24, lev: 3, lstop: 1, rr: 1.5, rel: 2, lttl: 72 };
  const W = { trend: 0.3, mom: 0.2, vol: 0.15, liq: 0.15, fund: 0.2 };
  const NAMES = { trend: "Trend-agent", mom: "Momentum-agent", vol: "Volume-agent", liq: "Liquidatie-agent", fund: "Funding/OI-agent" };
  const API = "https://api.bybit.com/v5/market/";
  const clip = (v, a = 100) => Math.max(-a, Math.min(a, v));
  const B = { st: null, C: [], oi: new Map(), daily: new Map(), fund: [], fundV: {}, liqLive: [], live: null, busy: false, err: null, timer: null };
  const $b = (id) => document.getElementById(id);
  const nfU = new Intl.NumberFormat("nl-BE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const usdt = (v) => nfU.format(v) + " USDT";
  const fp = (p) => (typeof usd === "function" ? usd(Math.round(p * 10) / 10) : "$" + p.toFixed(1));
  const usdM = (v) => "$" + (v >= 1e9 ? (v / 1e9).toFixed(2).replace(".", ",") + " mld" : v >= 1e6 ? (v / 1e6).toFixed(1).replace(".", ",") + " mln" : v >= 1e3 ? Math.round(v / 1e3) + "k" : Math.round(v));
  const sg = (v, d = 2) => (v >= 0 ? "+" : "−") + Math.abs(v).toFixed(d).replace(".", ",");
  const hm = (t) => new Date(t).toLocaleString("nl-BE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

  /* ------------------------------------------------------------ status */
  const fresh = () => ({ v: 1, bal: START_BAL, pos: null, trades: [], eq: [], lastTs: 0, paused: false, start: Date.now(), peak: START_BAL, maxDD: 0, lastDec: null, log: [], cool: null });
  function load() { try { B.st = JSON.parse(localStorage.getItem(KEY)) || fresh(); } catch (e) { B.st = fresh(); } }
  function save() { if (B.remote) return; try { localStorage.setItem(KEY, JSON.stringify(B.st)); } catch (e) {} }
  // De bot draait elk half uur op de server (GitHub Actions, server/run.js); de app toont die status. Lukt dat niet (nog geen run), dan rekent de app zelf.
  const REMOTE = "https://raw.githubusercontent.com/alicetin1905-ux/BTCTOPSANDBOTTOMS/bot-state/bot.json", RKEY = "btc-paperbot-remote";
  function useRemote(st, cached) {
    if (!st || !st.bal || !Array.isArray(st.trades)) return false;
    if (!B.remote) { B.seen = null; B.lastReg = null; B.chart?.destroy(); B.chart = null; } // overstap van de app-bot naar de server-bot: geen valse meldingen
    B.remote = true; B.st = st; B.rCached = !!cached;
    if (st.src === "okx") VENUES.bybit = "OKX USDT";
    return true;
  }
  async function fetchRemote() {
    try {
      const r = await fetch(REMOTE + "?t=" + Date.now(), { cache: "no-store" });
      if (r.status === 404) return; // server heeft nog niet gedraaid
      if (!r.ok) throw new Error("HTTP " + r.status);
      const st = await r.json();
      if (B.st && B.remote && st.srv && B.st.srv && st.srv.ran < B.st.srv.ran) return; // oudere kopie uit de cache van GitHub
      if (useRemote(st)) { B.rErr = null; try { localStorage.setItem(RKEY, JSON.stringify(st)); } catch (e) {} render(true); }
    } catch (e) { B.rErr = String(e.message || e); if (B.remote) render(false); }
  }
  function logE(t, msg) { B.st.log.unshift({ t, msg }); B.st.log = B.st.log.slice(0, 60); }

  /* ------------------------------------------------------------ data (Bybit) */
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  async function getJ(u, tries = 3) {
    for (let k = 1; ; k++) {
      try {
        const r = await fetch(u, { cache: "no-store" });
        if (!r.ok) throw new Error("HTTP " + r.status);
        const j = await r.json();
        if (j.retCode && j.retCode !== 0) throw new Error("Bybit: " + (j.retMsg || j.retCode));
        return j;
      } catch (e) { if (k >= tries) throw e; await wait(1500 * k); }
    }
  }
  async function fetchKlines(minStart) {
    const out = new Map(); let end = Date.now();
    for (let p = 0; p < 3; p++) { // max 3000 kaarsen (~31 dagen)
      const L = (await getJ(`${API}kline?category=linear&symbol=BTCUSDT&interval=${TF}&limit=1000&end=${end}`)).result.list;
      if (!L || !L.length) break;
      for (const r of L) out.set(+r[0], { t: +r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[5] });
      const oldest = +L[L.length - 1][0];
      if (oldest <= minStart || L.length < 1000) break;
      end = oldest - 1;
    }
    const now = Date.now();
    return [...out.values()].filter((k) => k.t + TFMS <= now).sort((a, b) => a.t - b.t); // enkel gesloten kaarsen
  }
  async function fetchOI(fromTs) {
    let cursor = "";
    for (let n = 0; n < 16; n++) {
      const j = await getJ(`${API}open-interest?category=linear&symbol=BTCUSDT&intervalTime=${TF === 30 ? "30min" : "1h"}&limit=200${cursor ? "&cursor=" + encodeURIComponent(cursor) : ""}`);
      const L = (j.result && j.result.list) || [];
      for (const x of L) B.oi.set(+x.timestamp, +x.openInterest);
      cursor = j.result && j.result.nextPageCursor;
      if (!L.length || !cursor || +L[L.length - 1].timestamp <= fromTs) break;
    }
  }
  // dagkaarsen voor het dagtrend-filter: per UTC-dag het slot + EMA20/EMA50
  async function fetchDaily() {
    const L = (await getJ(`${API}kline?category=linear&symbol=BTCUSDT&interval=D&limit=200`)).result.list.map((r) => [+r[0], +r[4]]).sort((a, b) => a[0] - b[0]);
    const m = new Map(); let e20, e50;
    for (const [t, c] of L) { if (t + 864e5 > Date.now()) break; e20 = e20 == null ? c : c * 2 / 21 + e20 * 19 / 21; e50 = e50 == null ? c : c * 2 / 51 + e50 * 49 / 51; m.set(t, { c, e20, e50 }); }
    if (m.size > 60) B.daily = m;
  }
  const dailyAt = (t) => B.daily.get(Math.floor(t / 864e5) * 864e5 - 864e5); // laatst afgesloten dag
  // Funding op andere contracten: de bot kiest per trade het contract met de goedkoopste funding voor zijn kant
  const VENUES = { bybit: "Bybit USDT", usdc: "Bybit USDC", binance: "Binance" };
  async function fetchFundV() {
    const srt = (A) => A.sort((a, b) => a[0] - b[0]);
    const [u, b] = await Promise.all([
      getJ(`${API}funding/history?category=linear&symbol=BTCPERP&limit=200`).then((j) => srt(j.result.list.map((x) => [+x.fundingRateTimestamp, +x.fundingRate]))).catch(() => null),
      getJ("https://fapi.binance.com/fapi/v1/fundingRate?symbol=BTCUSDT&limit=200").then((L) => srt(L.map((x) => [Math.floor(+x.fundingTime / 1000) * 1000, +x.fundingRate]))).catch(() => null)]);
    if (u && u.length) B.fundV.usdc = u; if (b && b.length) B.fundV.binance = b;
  }
  // laatst afgerekende funding van een contract op tijdstip t (null als onbekend of ouder dan 9 u)
  function fundAtV(v, t) {
    const A = v === "bybit" ? B.fund : B.fundV[v]; if (!A || !A.length) return null;
    let f = null, ft = 0; for (const [ts, x] of A) { if (ts <= t) { f = x; ft = ts; } else break; }
    return f != null && t - ft <= 9 * 3600e3 ? f : null;
  }
  function pickVenue(side, t) {
    let best = "bybit", bc = Infinity, r0 = null;
    for (const v of Object.keys(VENUES)) { const r = fundAtV(v, t); if (r == null) continue; const c = side === "LONG" ? r : -r; if (c < bc - 1e-12) { bc = c; best = v; r0 = r; } }
    return { v: best, r: r0 };
  }
  async function fetchFunding() {
    const j = await getJ(`${API}funding/history?category=linear&symbol=BTCUSDT&limit=200`);
    B.fund = j.result.list.map((x) => [+x.fundingRateTimestamp, +x.fundingRate]).sort((a, b) => a[0] - b[0]);
  }
  async function fetchTicker() {
    const t = (await getJ(`${API}tickers?category=linear&symbol=BTCUSDT`)).result.list[0];
    B.live = { f: +t.fundingRate, p: +t.lastPrice };
  }
  const oiAt = (t) => (B.oi.has(t) ? B.oi.get(t) : B.oi.has(t + TFMS) ? B.oi.get(t + TFMS) : null);
  function fundAt(t) { let f = null; for (const [ts, v] of B.fund) { if (ts <= t) f = v; else break; } return f; }

  /* ------------------------------------------------------------ indicatoren */
  function ema(a, n) { const k = 2 / (n + 1), o = new Array(a.length); let e = a[0]; for (let i = 0; i < a.length; i++) { e = i ? a[i] * k + e * (1 - k) : a[0]; o[i] = e; } return o; }
  function sma(a, n) { const o = new Array(a.length); let s = 0; for (let i = 0; i < a.length; i++) { s += a[i]; if (i >= n) s -= a[i - n]; o[i] = s / Math.min(i + 1, n); } return o; }
  function wilder(a, n) { const o = new Array(a.length); let m = a[0]; for (let i = 0; i < a.length; i++) { m = i < n ? (m * i + a[i]) / (i + 1) : (m * (n - 1) + a[i]) / n; o[i] = m; } return o; }
  function rsi(c, n = 14) {
    const up = c.map((x, i) => (i ? Math.max(x - c[i - 1], 0) : 0)), dn = c.map((x, i) => (i ? Math.max(c[i - 1] - x, 0) : 0));
    const U = wilder(up, n), D = wilder(dn, n);
    return U.map((u, i) => (D[i] === 0 ? (u === 0 ? 50 : 100) : 100 - 100 / (1 + u / D[i])));
  }
  function indicators(C) {
    const c = C.map((k) => k.c), v = C.map((k) => k.v), h = C.map((k) => k.h), l = C.map((k) => k.l);
    const tr = C.map((k, i) => (i ? Math.max(k.h - k.l, Math.abs(k.h - c[i - 1]), Math.abs(k.l - c[i - 1])) : k.h - k.l));
    const I = { sw: switchBars(C), c, v, e20: ema(c, 20), e50: ema(c, 50), e200: ema(c, 200), rsi: rsi(c), atr: wilder(tr, 14) };
    // ADX
    const pdm = C.map((k, i) => { if (!i) return 0; const u = h[i] - h[i - 1], d = l[i - 1] - l[i]; return u > d && u > 0 ? u : 0; });
    const ndm = C.map((k, i) => { if (!i) return 0; const u = h[i] - h[i - 1], d = l[i - 1] - l[i]; return d > u && d > 0 ? d : 0; });
    const atr14 = wilder(tr, 14), P = wilder(pdm, 14), N = wilder(ndm, 14);
    const dx = C.map((k, i) => { const pd = atr14[i] ? (100 * P[i]) / atr14[i] : 0, nd = atr14[i] ? (100 * N[i]) / atr14[i] : 0; return pd + nd ? (100 * Math.abs(pd - nd)) / (pd + nd) : 0; });
    I.adx = wilder(dx, 14);
    // Supertrend (10, 3)
    const a10 = wilder(tr, 10), st = new Array(C.length); let fu = 0, fl = 0, dir = 1;
    for (let i = 0; i < C.length; i++) {
      const m = (h[i] + l[i]) / 2, bu = m + 3 * a10[i], bl = m - 3 * a10[i];
      fu = i && (bu < fu || c[i - 1] > fu) ? bu : i ? fu : bu;
      fl = i && (bl > fl || c[i - 1] < fl) ? bl : i ? fl : bl;
      if (dir === 1 && c[i] < fl) dir = -1; else if (dir === -1 && c[i] > fu) dir = 1;
      st[i] = dir;
    }
    I.st = st;
    // MACD (12, 26, 9)
    const m12 = ema(c, 12), m26 = ema(c, 26), macd = c.map((x, i) => m12[i] - m26[i]), sig = ema(macd, 9);
    I.hist = macd.map((x, i) => x - sig[i]);
    // Stoch RSI (14, 3, 3)
    const k = I.rsi.map((x, i) => { let mn = Infinity, mx = -Infinity; for (let j = Math.max(0, i - 13); j <= i; j++) { mn = Math.min(mn, I.rsi[j]); mx = Math.max(mx, I.rsi[j]); } return mx > mn ? ((x - mn) / (mx - mn)) * 100 : 50; });
    I.sk = sma(k, 3); I.sd = sma(I.sk, 3);
    // OBV, volume-gemiddelde, VWAP over 24 u (96 kaarsen)
    let o = 0; I.obv = c.map((x, i) => (o += i ? Math.sign(x - c[i - 1]) * v[i] : 0)); I.obvE = ema(I.obv, 20);
    I.vS = sma(v, 20);
    { const n = RG.n, m = sma(c, n); I.bbM = m; I.bbU = new Array(c.length); I.bbL = new Array(c.length);
      for (let i = 0; i < c.length; i++) { const j0 = Math.max(0, i - n + 1); let q = 0; for (let j = j0; j <= i; j++) q += (c[j] - m[i]) ** 2;
        const sd = Math.sqrt(q / (i - j0 + 1)); I.bbU[i] = m[i] + RG.k * sd; I.bbL[i] = m[i] - RG.k * sd; } }
    let sp = 0, sv = 0; I.vwap = C.map((kk, i) => { const tp = (kk.h + kk.l + kk.c) / 3; sp += tp * kk.v; sv += kk.v; if (i >= 96) { const q = C[i - 96]; sp -= ((q.h + q.l + q.c) / 3) * q.v; sv -= q.v; } return sv ? sp / sv : kk.c; });
    return I;
  }

  /* ------------------------------------------------------------ subagenten */
  function agTrend(I, i) {
    const c = I.c[i], r = []; let s = 0;
    s += c > I.e200[i] ? 25 : -25; r.push(c > I.e200[i] ? "boven EMA200" : "onder EMA200");
    s += I.e20[i] > I.e50[i] ? 20 : -20; r.push(I.e20[i] > I.e50[i] ? "EMA20 > EMA50" : "EMA20 < EMA50");
    s += I.e50[i] > I.e200[i] ? 15 : -15;
    s += clip((I.e50[i] / I.e50[i - 8] - 1) * 100 * 30, 15);
    s += I.st[i] > 0 ? 25 : -25; r.push("Supertrend " + (I.st[i] > 0 ? "↑" : "↓"));
    const adx = I.adx[i], f = adx < 15 ? 0.6 : adx > 25 ? 1 : 0.6 + (adx - 15) * 0.04;
    r.push(`ADX ${adx.toFixed(0)}${adx < 18 ? " (zwakke trend)" : adx > 25 ? " (sterke trend)" : ""}`);
    return { s: Math.round(clip(s * f)), r };
  }
  function agMom(I, i) {
    const R = I.rsi[i], r = [`RSI ${R.toFixed(0)}${R > 75 ? " overgekocht" : R < 25 ? " oververkocht" : ""}`];
    let s = R > 75 ? 40 - (R - 75) * 3 : R < 25 ? -40 + (25 - R) * 3 : clip((R - 50) * 1.6, 40);
    const h = I.hist[i], dh = h - I.hist[i - 3];
    s += h > 0 ? 20 : -20; s += dh > 0 ? 15 : -15; r.push(`MACD-hist ${h > 0 ? "positief" : "negatief"}, ${dh > 0 ? "stijgend" : "dalend"}`);
    const k = I.sk[i], d = I.sd[i];
    s += k > d ? 10 : -10;
    if (k < 20 && k > d) { s += 15; r.push("Stoch RSI draait op uit oversold"); }
    else if (k > 80 && k < d) { s -= 15; r.push("Stoch RSI draait neer uit overbought"); }
    else r.push(`Stoch RSI ${k.toFixed(0)}`);
    s += clip((I.c[i] / I.c[i - 10] - 1) * 100 * 10, 15);
    return { s: Math.round(clip(s)), r };
  }
  function agVol(I, C, i) {
    let s = 0; const r = [];
    const ob = I.obv[i] > I.obvE[i]; s += ob ? 25 : -25; r.push(`OBV ${ob ? "boven" : "onder"} gemiddelde`);
    const rv = I.v[i] / I.vS[i];
    if (rv > 1.8) { const d = Math.sign(C[i].c - C[i].o); s += d * 25; r.push(`volumepiek ${rv.toFixed(1).replace(".", ",")}× (${d > 0 ? "kopers" : "verkopers"})`); }
    const dv = (I.c[i] / I.vwap[i] - 1) * 100; s += clip(dv * 25, 25); r.push(`${dv >= 0 ? "boven" : "onder"} ${String(96 / DAYN).replace(".", ",")}d-VWAP (${sg(dv)}%)`);
    let num = 0, den = 0; for (let k = i - 11; k <= i; k++) { num += I.v[k] * Math.sign(C[k].c - C[k].o); den += I.v[k]; }
    const delta = den ? num / den : 0; s += delta * 25; r.push(`delta ${hrs(12)} ${sg(delta * 100, 0)}%`);
    return { s: Math.round(clip(s)), r };
  }
  const TIERS = [[10, 0.3], [25, 0.3], [50, 0.25], [100, 0.15]];
  function liqClusters(C, i) {
    const from = Math.max(1, i - 288), cl = [], sufMin = [], sufMax = [];
    let mn = Infinity, mx = -Infinity;
    for (let k = i; k >= from; k--) { sufMin[k] = mn; sufMax[k] = mx; mn = Math.min(mn, C[k].l); mx = Math.max(mx, C[k].h); }
    for (let k = from; k <= i; k++) {
      const a = oiAt(C[k].t), b = oiAt(C[k - 1].t);
      if (a == null || b == null || a <= b) continue;
      const d = a - b, e = C[k].c, lf = C[k].c >= C[k].o ? 0.6 : 0.4;
      for (const [L, w] of TIERS) {
        const lp = e * (1 - 1 / L + MM), spx = e * (1 + 1 / L - MM);
        if (lp < sufMin[k]) cl.push({ side: "long", p: lp, q: d * lf * w });     // nog niet geliquideerd
        if (spx > sufMax[k]) cl.push({ side: "short", p: spx, q: d * (1 - lf) * w });
      }
    }
    return cl;
  }
  // grootste long-liq cluster onder en short-liq cluster boven de prijs (bakjes van 0,5%, binnen ±10%)
  function liqLevels(C, i) {
    const p = C[i].c, bw = p * 0.005, bins = new Map();
    for (const x of liqClusters(C, i)) {
      if (Math.abs(x.p / p - 1) > 0.1 || (x.side === "long") !== (x.p < p)) continue;
      const key = Math.round(x.p / bw), b = bins.get(key) || { p: 0, usd: 0, side: x.side }, u = x.q * x.p;
      b.p += x.p * u; b.usd += u; bins.set(key, b);
    }
    let up = null, dn = null, tot = 0;
    for (const b of bins.values()) { b.p /= b.usd || 1; tot += b.usd; if (b.side === "short" && (!up || b.usd > up.usd)) up = b; if (b.side === "long" && (!dn || b.usd > dn.usd)) dn = b; }
    return { up, dn, avg: bins.size ? tot / bins.size : 0 };
  }
  let lvCache = { i: -1, v: null };
  function agLiq(C, i, live) {
    const cl = liqClusters(C, i), p = C[i].c, bins = new Map(); let up = 0, dn = 0;
    for (const x of cl) {
      const dist = (x.p / p - 1) * 100; if (Math.abs(dist) > 8) continue;
      const usdv = x.q * x.p, wgt = usdv / (1 + Math.abs(dist));
      if (x.side === "short") up += wgt; else dn += wgt;
      const key = Math.round(x.p / (p * 0.0025)), bn = bins.get(key) || { p: key * p * 0.0025, usd: 0, side: x.side };
      bn.usd += usdv; bins.set(key, bn);
    }
    let s = up + dn > 0 ? ((up - dn) / (up + dn)) * 60 : 0; // prijs wordt naar de grootste liquiditeit getrokken
    const r = [], top = [...bins.values()].sort((a, b) => b.usd - a.usd);
    const ta = top.find((b) => b.side === "short"), tb = top.find((b) => b.side === "long");
    if (ta) r.push(`short-liq cluster ~${usdM(ta.usd)} op ${fp(ta.p)} (${sg((ta.p / p - 1) * 100, 1)}%)`);
    if (tb) r.push(`long-liq cluster ~${usdM(tb.usd)} op ${fp(tb.p)} (${sg((tb.p / p - 1) * 100, 1)}%)`);
    if (live) {
      const since = Date.now() - 3600e3; let L = 0, Sx = 0;
      for (const x of B.liqLive) if (x.t >= since) { if (x.side === "long") L += x.usd; else Sx += x.usd; }
      if (B.liqWS) r.push(`echte liquidaties 1u: longs ${usdM(L)} · shorts ${usdM(Sx)}`);
      if (L > 2 * Sx && L > 3e6) { s += 20; r.push("long-flush → kans op opvering"); }
      if (Sx > 2 * L && Sx > 3e6) { s -= 20; r.push("short-squeeze → kans op terugval"); }
    }
    return { s: Math.round(clip(s)), r };
  }
  function agFund(C, i, live) {
    const r = []; let s = 0;
    const f = live && B.live ? B.live.f : fundAt(C[i].t);
    if (f != null) { s += f > 0.0005 ? -30 : f < -0.0002 ? 30 : 0; r.push(`funding ${sg(f * 100, 4)}%${f > 0.0005 ? " (extreem veel longs)" : f < -0.0002 ? " (extreem veel shorts)" : " (normaal)"}`); }
    const a = oiAt(C[i].t), b = oiAt(C[i - 16].t);
    if (a != null && b != null) {
      const dOI = (a / b - 1) * 100, dP = (C[i].c / C[i - 16].c - 1) * 100, m = Math.min(1, Math.abs(dOI));
      const [k, txt] = dP >= 0 ? (dOI >= 0 ? [30, "prijs ↑ + OI ↑ = nieuwe longs"] : [10, "prijs ↑ + OI ↓ = shorts sluiten"])
        : dOI >= 0 ? [-30, "prijs ↓ + OI ↑ = nieuwe shorts"] : [-10, "prijs ↓ + OI ↓ = longs sluiten"];
      s += k * (0.4 + 0.6 * m); r.push(`${txt} (OI ${hrs(16)} ${sg(dOI)}%)`);
    }
    return { s: Math.round(clip(s * 1.6)), r };
  }

  /* ------------------------------------------------------------ hoofdagent */
  function decide(I, C, i, live) {
    const ag = { trend: agTrend(I, i), mom: agMom(I, i), vol: agVol(I, C, i), liq: agLiq(C, i, live), fund: agFund(C, i, live) };
    let comp = 0; for (const k in W) comp += W[k] * ag[k].s;
    comp = Math.round(comp);
    const sign = Math.sign(comp), agree = Object.values(ag).filter((a) => Math.sign(a.s) === sign && Math.abs(a.s) >= 10).length;
    if (SWITCH.on) {
      const b = I.sw.at(C[i].t), reg = b ? b.reg : 0, act = reg > 0 ? "LONG" : reg < 0 ? "SHORT" : "WAIT";
      const dirScore = reg * comp, nDir = reg ? Object.values(ag).filter((a) => Math.sign(a.s) === reg && Math.abs(a.s) >= 10).length : 0;
      const enter = reg !== 0 && (SWITCH.agT == null || (dirScore >= SWITCH.agT && nDir >= SWITCH.agN));
      const why = act === "WAIT" ? `schakelaar op WAIT: geen duidelijke trend op de ${SWH}-kaart → geen positie`
        : SWITCH.agT == null ? `schakelaar op ${act} → ${act.toLowerCase()} vasthouden met meeschuivende stop (${String(SWITCH.mult).replace(".", ",")}× ${SWH}-ATR)`
        : enter ? `schakelaar op ${act} en agents bevestigen (${comp > 0 ? "+" : ""}${comp}, ${nDir}/5 mee) → ${act.toLowerCase()}`
        : `schakelaar op ${act}, maar agents bevestigen niet (${comp > 0 ? "+" : ""}${comp}, ${nDir}/5 mee; nodig ${reg > 0 ? "≥ " + (SWITCH.agT ? "+" : "") : "≤ " + (SWITCH.agT ? "−" : "")}${Math.abs(SWITCH.agT)}${SWITCH.agN ? ` en ${SWITCH.agN}/5` : ""}) → wachten`;
      return { t: C[i].t + TFMS, p: C[i].c, atr: b ? b.atr : I.atr[i], ag, comp, agree, act, lev: SWITCH.lev, why, reg, sp: b ? b.sp : null, adx: I.adx[i],
        mode: "hold", enter, nDir, sl: b && reg ? C[i].c - reg * SWITCH.mult * b.atr : null, swT: b ? b.t : null };
    }
    // dagtrend: bull = EMA20 > 2% boven EMA50 en slot boven EMA50; bear = omgekeerd; anders neutraal (niet handelen)
    const dd = dailyAt(C[i].t), sp = dd ? dd.e20 / dd.e50 - 1 : 0;
    const reg = !dd ? 0 : sp > 0.02 && dd.c > dd.e50 ? 1 : sp < -0.02 && dd.c < dd.e50 ? -1 : 0;
    const adx = I.adx[i], adxOk = adx >= 20;
    let act = "WAIT";
    if (comp >= 30 && agree >= 3 && ag.trend.s > -20 && reg === 1 && adxOk) act = "LONG";
    else if (comp <= -30 && agree >= 3 && ag.trend.s < 20 && reg === -1 && adxOk) act = "SHORT";
    let mode = "trend", rTp1 = I.bbM[i], rTp2 = null, rSl = null, rWhy = "";
    if (act === "WAIT" && RG.on && reg === 0 && RG.type === "bb") {
      const R = I.rsi[i], cc = I.c[i];
      if (cc < I.bbL[i] && R < RG.lo && comp > -50) { act = "LONG"; mode = "range"; }
      else if (cc > I.bbU[i] && R > RG.hi && comp < 50) { act = "SHORT"; mode = "range"; }
      if (mode === "range") { rTp2 = act === "LONG" ? I.bbU[i] : I.bbL[i]; rWhy = `koers ${act === "LONG" ? "onder de onderste" : "boven de bovenste"} Bollinger-band en RSI ${R.toFixed(0)} → terug naar het midden`; }
    }
    if (act === "WAIT" && RG.on && reg === 0 && RG.type === "liq") {
      const lv = lvCache.i === i - 1 ? lvCache.v : liqLevels(C, i - 1); // clusters vóór deze kaars
      lvCache = { i, v: liqLevels(C, i) };
      const k = C[i], at = I.atr[i], big = (b) => b && b.usd >= RG.rel * lv.avg;
      if (big(lv.dn) && big(lv.up) && k.l < lv.dn.p && k.c > lv.dn.p) {
        const sl = k.l - RG.lstop * at, rr = (lv.up.p - k.c) / (k.c - sl);
        if (rr >= RG.rr) { act = "LONG"; mode = "range"; rSl = sl; rTp2 = lv.up.p; rTp1 = (k.c + lv.up.p) / 2;
          rWhy = `long-liq cluster ~${usdM(lv.dn.usd)} op ${fp(lv.dn.p)} weggeveegd → doel short-liq cluster ~${usdM(lv.up.usd)} op ${fp(lv.up.p)}`; }
      } else if (big(lv.dn) && big(lv.up) && k.h > lv.up.p && k.c < lv.up.p) {
        const sl = k.h + RG.lstop * at, rr = (k.c - lv.dn.p) / (sl - k.c);
        if (rr >= RG.rr) { act = "SHORT"; mode = "range"; rSl = sl; rTp2 = lv.dn.p; rTp1 = (k.c + lv.dn.p) / 2;
          rWhy = `short-liq cluster ~${usdM(lv.up.usd)} op ${fp(lv.up.p)} weggeveegd → doel long-liq cluster ~${usdM(lv.dn.usd)} op ${fp(lv.dn.p)}`; }
      }
    }
    const a = Math.abs(comp), lev = mode === "range" ? RG.lev : a < 45 ? 3 : a < 60 ? 5 : 7;
    const why = mode === "range" ? `Range-modus: ${rWhy} · ${lev}×`
      : act !== "WAIT" ? `${agree}/5 agents akkoord · met de dagtrend mee · ${lev}× hefboom`
      : a < 30 ? `score ${comp} is te zwak (drempel ±30)` : agree < 3 ? `maar ${agree}/5 agents akkoord (min. 3)`
      : (sign > 0 ? ag.trend.s <= -20 : ag.trend.s >= 20) ? "de trend-agent blokkeert"
      : reg === 0 ? (RG.on ? `geen duidelijke dagtrend → range-modus wacht op ${RG.type === "liq" ? "een sweep van een groot liquidatiecluster" : "een uiterste (Bollinger-band + RSI)"}` : `${sign > 0 ? "long" : "short"}-signaal, maar geen duidelijke dagtrend`)
      : reg !== sign ? `${sign > 0 ? "long" : "short"} tegen de dagtrend in is niet toegestaan` : `ADX ${adx.toFixed(0)} < 20: te weinig trend`;
    return { t: C[i].t + TFMS, p: C[i].c, atr: I.atr[i], ag, comp, agree, act, lev, why, reg, sp, adx, mode,
      tp1: rTp1, tp2: rTp2, sl: rSl };
  }

  /* ------------------------------------------------------------ positiebeheer */
  const upnl = (pos, p) => (pos.side === "LONG" ? p - pos.entry : pos.entry - p) * pos.qty;
  const equity = (p) => B.st.bal + (B.st.pos && p ? upnl(B.st.pos, p) : 0);
  function place(d) {
    const s = B.st, dir = d.act === "LONG" ? 1 : -1;
    const o = { side: d.act, atr: d.atr, lev: d.lev, score: d.comp, mode: d.mode, tp1: d.tp1, tp2: d.tp2, sl: d.sl };
    if (PULL < 0) return openAt(o, d.p, d.t, false);
    s.order = { ...o, lim: d.p - dir * PULL * d.atr, t: d.t, exp: d.t + TTL * TFMS, p0: d.p };
    logE(d.t, `Limietorder ${d.act} ${d.lev}× @ ${fp(s.order.lim)} (pullback ${String(PULL).replace(".", ",")}× ATR, koers ${fp(d.p)}) · ${TTL} u geldig · score ${d.comp}`);
  }
  function cancelOrder(t, why, expired) { const o = B.st.order; if (!o) return; B.st.order = null; B.st.oexp = (B.st.oexp || 0) + (expired ? 1 : 0); B.st.lastExp = expired ? o.side : null; logE(t, `Limietorder ${o.side} @ ${fp(o.lim)} geannuleerd (${why})`); }
  // limietorder gevuld? (kaars: hi/lo, live: hi = lo = prijs). Gevuld pas als de prijs er dóór gaat, niet bij aanraken.
  function checkOrder(k, t) {
    const s = B.st, o = s.order; if (!o) return false;
    const L = o.side === "LONG";
    if (!(L ? k.l < o.lim : k.h > o.lim)) return false;
    const e = k.o != null ? (L ? Math.min(o.lim, k.o) : Math.max(o.lim, k.o)) : o.lim;
    s.order = null; s.ofill = (s.ofill || 0) + 1; openAt(o, e, t, true);
    const pos = s.pos; // voorzichtig: raakt dezelfde kaars ook de stop, dan telt die (TP's pas vanaf de volgende kaars)
    if (pos && (L ? k.l <= pos.sl : k.h >= pos.sl)) closePart(1, pos.sl, t, "stop loss");
    return true;
  }
  function openAt(o, e, t, maker) {
    const s = B.st, d = { act: o.side, atr: o.atr, lev: o.lev, comp: o.score, t }, dir = d.act === "LONG" ? 1 : -1;
    const rg = o.mode === "range", hd = o.mode === "hold";
    let dist = hd ? Math.max(Math.abs(e - o.sl), e * 0.004) : rg ? (o.sl != null ? Math.max(Math.abs(e - o.sl), e * 0.004) : Math.max(RG.stop * d.atr, e * 0.006)) : Math.max(3 * d.atr, e * 0.008);
    const liqDist = e * (1 / d.lev - MM); if (dist > liqDist * 0.8) dist = liqDist * 0.8;
    let qty = (s.bal * RISK * (rg ? RG.risk : 1)) / dist;
    const maxN = s.bal * d.lev * (hd ? 1 : 0.95); if (qty * e > maxN) qty = maxN / e;
    if (hd) { // marge (= positiewaarde / hefboom) tussen mMin en mMax × balans
      const mg = Math.min(Math.max((qty * e) / d.lev, SWITCH.mMin * s.bal), SWITCH.mMax * s.bal); qty = (mg * d.lev) / e; }
    const fee = qty * e * (maker ? MAKER : FEE);
    s.bal -= fee;
    s.pos = { side: d.act, entry: e, qty, q0: qty, lev: d.lev, margin: (qty * e) / d.lev, sl: e - dir * dist, R: dist,
      tp1: hd ? null : rg ? (dir * (o.tp1 - e) > 0 ? o.tp1 : e + dir * 0.5 * dist) : e + dir * 1.5 * dist,
      tp2: hd ? null : rg ? (dir * (o.tp2 - e) > dir * (o.tp1 - e) && dir * (o.tp2 - e) > 0 ? o.tp2 : e + dir * 1.5 * dist) : e + dir * 3 * dist,
      mode: hd ? "hold" : rg ? "range" : "trend", tstop: rg ? t + (RG.type === "liq" ? RG.lttl : RG.ttl) * TFMS : null, tp1Hit: false, tp2Hit: false, trail: false, best: e, atr: d.atr,
      t: d.t, score: d.comp, pnl: -fee, fund: 0, venue: pickVenue(d.act, t).v, liq: e * (1 - dir * (1 / d.lev - MM)), limit: maker };
    s.pos.mPct = s.pos.margin / (s.bal + fee); // marge als % van de balans bij instap
    const pv = pickVenue(d.act, t);
    logE(d.t, `${rg ? "Range-" : ""}${d.act} ${maker ? "limietorder gevuld" : "geopend"} @ ${fp(e)} · funding via ${VENUES[pv.v]}${pv.r != null ? ` (${sg(pv.r * 100, 4)}%)` : ""} · ${d.lev}× · ${(qty).toFixed(4).replace(".", ",")} BTC · stop ${fp(s.pos.sl)} · score ${d.comp}`);
  }
  function closePart(frac, price, t, reason, maker) {
    const s = B.st, pos = s.pos, dir = pos.side === "LONG" ? 1 : -1;
    const q = Math.min(frac >= 1 ? pos.qty : pos.q0 * frac, pos.qty);
    const g = (price - pos.entry) * dir * q, fee = q * price * (maker ? MAKER : FEE);
    s.bal += g - fee; pos.qty -= q; pos.pnl += g - fee;
    if (pos.qty <= pos.q0 * 1e-6) finish(t, reason, price);
  }
  function finish(t, reason, price) {
    const s = B.st, pos = s.pos, R = pos.pnl / (pos.R * pos.q0);
    const how = [pos.tp1Hit && "TP1", pos.tp2Hit && "TP2", reason].filter(Boolean).join(" + ");
    s.trades.unshift({ side: pos.side, entry: pos.entry, exit: price, lev: pos.lev, t0: pos.t, t1: t, pnl: pos.pnl, R, how, score: pos.score, venue: pos.venue, fund: pos.fund, mode: pos.mode || "trend" });
    s.trades = s.trades.slice(0, 200);
    if (pos.pnl < 0) s.cool = { side: pos.side, until: t + 2 * TFMS }; // even niet opnieuw dezelfde kant op na verlies
    s.pos = null;
    logE(t, `${pos.side} gesloten (${how}) · ${sg(pos.pnl)} USDT · ${sg(R)}R`);
  }
  // Stops en doelen controleren met een prijsbereik (kaars) of één prijs (live)
  function stepPrice(hi, lo, t, op) {
    const s = B.st, pos = s.pos; if (!pos) return false;
    const L = pos.side === "LONG";
    // stop geraakt; opent de kaars al voorbij de stop (gat), dan tegen de openingsprijs
    if (L ? lo <= pos.sl : hi >= pos.sl) { closePart(1, op == null ? pos.sl : L ? Math.min(pos.sl, op) : Math.max(pos.sl, op), t, pos.trail ? "trailing stop" : pos.tp1Hit ? "break-even" : "stop loss"); return true; }
    let changed = false;
    const rg = pos.mode === "range";
    if (pos.tp1 != null && !pos.tp1Hit && (L ? hi >= pos.tp1 : lo <= pos.tp1)) {
      pos.tp1Hit = true; closePart(rg ? 0.5 : 0.33, pos.tp1, t, "TP1", LIMIT_TP); if (!s.pos) return true;
      pos.sl = pos.entry * (1 + (L ? 1 : -1) * 2 * FEE); logE(t, `TP1 geraakt @ ${fp(pos.tp1)} → ${rg ? 50 : 33}% gesloten, stop naar break-even`); changed = true;
    }
    if (pos.tp1Hit && !pos.tp2Hit && (L ? hi >= pos.tp2 : lo <= pos.tp2)) {
      pos.tp2Hit = true; closePart(rg ? 1 : 0.25, pos.tp2, t, "TP2", LIMIT_TP); if (!s.pos) return true;
      logE(t, `TP2 geraakt @ ${fp(pos.tp2)} → 25% gesloten, trailing stop voor de rest`); changed = true;
    }
    pos.best = L ? Math.max(pos.best, hi) : Math.min(pos.best, lo);
    if ((pos.tp1Hit && !rg) || pos.mode === "hold") {
      const m = pos.mode === "hold" ? SWITCH.mult : 3, tr = L ? pos.best - m * pos.atr : pos.best + m * pos.atr;
      if (L ? tr > pos.sl : tr < pos.sl) { pos.sl = tr; pos.trail = true; changed = true; }
    }
    return changed;
  }
  function payFunding(k) {
    const s = B.st, pos = s.pos;
    if (!pos || k.t % (8 * 3600e3) !== 0) return;
    const f = fundAtV(pos.venue || "bybit", k.t); if (f == null) return;
    const amt = (pos.side === "LONG" ? -1 : 1) * pos.qty * k.o * f;
    s.bal += amt; pos.pnl += amt; pos.fund += amt;
  }
  function act(d) {
    const s = B.st;
    if (s.pos && s.pos.mode === "hold" && d.act !== s.pos.side) closePart(1, d.p, d.t, d.act === "WAIT" ? "schakelaar naar WAIT" : "schakelaar draait");
    if (s.pos && d.act !== "WAIT" && d.act !== s.pos.side) closePart(1, d.p, d.t, "signaal draait");
    if (s.order && d.act !== "WAIT" && d.act !== s.order.side) cancelOrder(d.t, "signaal draait");
    if (d.act === "WAIT") s.lastExp = null;
    if (s.pos || s.order || d.act === "WAIT" || s.bal < 50) return;
    if (d.mode === "hold" && !d.enter) return; // agents bevestigen (nog) niet
    if (d.mode !== "hold" && s.cool && d.t < s.cool.until && s.cool.side === d.act) return;
    const fb = FALLBACK && s.lastExp === d.act; s.lastExp = null;
    if (fb) { logE(d.t, "Limietorder niet gevuld en signaal geldt nog → market-instap"); return openAt({ side: d.act, atr: d.atr, lev: d.lev, score: d.comp, mode: d.mode, tp1: d.tp1, tp2: d.tp2, sl: d.sl }, d.p, d.t, false); }
    place(d);
  }
  function mark(t, p) {
    const s = B.st, e = equity(p);
    s.eq.push([t, Math.round(e * 100) / 100]); if (s.eq.length > 3000) s.eq = s.eq.slice(-3000);
    s.peak = Math.max(s.peak, e); s.maxDD = Math.max(s.maxDD, (1 - e / s.peak) * 100);
  }
  const slim = (d) => ({ t: d.t, p: d.p, comp: d.comp, agree: d.agree, act: d.act, lev: d.lev, why: d.why, reg: d.reg, sp: d.sp, adx: d.adx, mode: d.mode, swT: d.swT, enter: d.enter, nDir: d.nDir, ag: Object.fromEntries(Object.entries(d.ag).map(([k, v]) => [k, { s: v.s, r: v.r }])) });

  function processCandles() {
    const s = B.st, C = B.C;
    if (C.length < WARMUP + 20) return;
    const I = indicators(C);
    B.sw = I.sw; B.ttKey = null;
    const viewOnly = !!B.remote;
    try { // verloop van elke agent over de laatste 24 uur (voor de grafiekjes op het schakelbord)
      const H = { trend: [], mom: [], vol: [], liq: [], fund: [] };
      for (let i = Math.max(WARMUP, C.length - DAYN); i < C.length; i++) { H.trend.push(agTrend(I, i).s); H.mom.push(agMom(I, i).s); H.vol.push(agVol(I, C, i).s); H.liq.push(agLiq(C, i, false).s); H.fund.push(agFund(C, i, false).s); }
      B.agH = H;
    } catch (e) { B.agH = null; }
    if (viewOnly) return; // de server beslist; de app gebruikt de kaarsen alleen voor de weergave
    let first = C.findIndex((k) => k.t > s.lastTs);
    if (first < 0) return;
    if (!s.lastTs) { first = C.length - 1; logE(Date.now(), "Bot gestart met 1.000 USDT (papiergeld)"); }
    else if (first === 0 || C[first].t - s.lastTs > TFMS) logE(Date.now(), "Let op: gat in de data, een deel van de gemiste periode kon niet nagespeeld worden");
    first = Math.max(first, WARMUP);
    const caught = C.length - first;
    for (let i = first; i < C.length; i++) {
      const k = C[i];
      if (s.pos) { payFunding(k); if (s.pos.mode === "hold") { const b = I.sw.at(k.t); if (b) s.pos.atr = b.atr; } stepPrice(k.h, k.l, k.t + TFMS, k.o);
        if (s.pos && s.pos.mode === "range" && !s.pos.tp1Hit && k.t + TFMS >= s.pos.tstop) closePart(1, k.c, k.t + TFMS, "tijdstop"); }
      else if (s.order) { if (k.t >= s.order.exp) cancelOrder(k.t, "niet gevuld binnen " + TTL + " u", true); else checkOrder(k, k.t + TFMS); }
      const d = decide(I, C, i, i === C.length - 1);
      s.lastDec = slim(d);
      if (!s.paused) act(d);
      s.lastTs = k.t;
      mark(k.t + TFMS, k.c);
    }
    if (caught > 1) logE(Date.now(), `${caught} gemiste kaarsen nagespeeld`);
    save();
  }

  /* ------------------------------------------------------------ planning */
  async function cycle() {
    if (B.busy) return; B.busy = true;
    try {
      const now = Date.now(), from = (B.st.lastTs || now) - (WARMUP + 120) * TFMS;
      // genoeg basiskaarsen, zodat de EMA50 op de schakelaar-kaart goed ingelopen is
      let C;
      try {
        [C] = await Promise.all([fetchKlines(Math.min(from, now - 2900 * TFMS)), fetchOI(from).catch(() => {}), fetchFunding().catch(() => {}), fetchFundV().catch(() => {}), fetchTicker().catch(() => {})]);
      } catch (e) { throw Object.assign(e, { net: true }); }
      B.C = C; processCandles(); B.err = null; B.fails = 0;
    } catch (e) {
      B.fails = (B.fails || 0) + 1;
      const why = e.net ? (navigator.onLine === false ? "geen internetverbinding" : String(e.message || e).replace(/^TypeError: /, "")) : "fout in de bot: " + (e.message || e);
      B.err = (e.net ? "Bybit tijdelijk niet bereikbaar" : "De analyse liep fout") + ` (${why})`;
      if (B.fails === 1 || !e.net) { logE(Date.now(), B.err); save(); }
      if (!e.net) console.error(e);
    }
    B.busy = false; schedule(); render(true);
  }
  function schedule() {
    clearTimeout(B.timer);
    // na een fout: snel opnieuw proberen (20 s, 1 min, 3 min, 5 min …), anders bij de volgende kaars
    const now = Date.now(), hour = Math.ceil((now + 1000) / TFMS) * TFMS + 8000;
    const next = B.err ? Math.min(hour, now + [20e3, 60e3, 180e3][Math.min((B.fails || 1) - 1, 2)] + Math.max(0, (B.fails || 1) - 3) * 120e3) : hour;
    B.next = next; B.timer = setTimeout(cycle, next - now);
  }
  function liqWS() {
    let ws, ping;
    const open = () => {
      try { ws = new WebSocket("wss://stream.bybit.com/v5/public/linear"); } catch (e) { return; }
      ws.onopen = () => { B.liqWS = true; ws.send(JSON.stringify({ op: "subscribe", args: ["allLiquidation.BTCUSDT"] })); ping = setInterval(() => ws.readyState === 1 && ws.send('{"op":"ping"}'), 20000); };
      ws.onmessage = (e) => {
        let m; try { m = JSON.parse(e.data); } catch (x) { return; }
        if (!m.topic || !Array.isArray(m.data)) return;
        for (const x of m.data) B.liqLive.push({ t: +x.T, side: x.S === "Buy" ? "long" : "short", usd: +x.v * +x.p }); // Buy = long geliquideerd
        const cut = Date.now() - 3 * 3600e3;
        if (B.liqLive.length && B.liqLive[0].t < cut) B.liqLive = B.liqLive.filter((x) => x.t >= cut);
      };
      ws.onclose = () => { B.liqWS = false; clearInterval(ping); setTimeout(open, 10000); };
      ws.onerror = () => { try { ws.close(); } catch (e) {} };
    };
    open();
  }
  let lastSave = 0, lastDraw = 0;
  function onPrice(p) {
    B.price = p;
    if (!B.st || B.busy) return;
    if (B.remote) { const now = Date.now(); if (now - lastDraw > 1000 && document.visibilityState === "visible") { lastDraw = now; render(false); } return; }
    if (B.st.pos && stepPrice(p, p, Date.now())) { save(); render(true); return; }
    if (!B.st.pos && B.st.order && Date.now() < B.st.order.exp && checkOrder({ h: p, l: p }, Date.now())) { save(); render(true); return; }
    const now = Date.now();
    if (B.st.pos && now - lastSave > 10000) { lastSave = now; save(); }
    if (now - lastDraw > 1000 && document.visibilityState === "visible") { lastDraw = now; render(false); }
  }

  /* ------------------------------------------------------------ weergave */
  const ACT_TXT = { LONG: "LONG", SHORT: "SHORT", WAIT: "WAIT" };
  function bar(s) {
    const w = Math.abs(s) / 2, left = s >= 0 ? 50 : 50 - w;
    return `<div class="bbar"><i style="left:${left}%;width:${w}%;background:${s >= 0 ? "var(--pos)" : "var(--neg)"}"></i></div>`;
  }
  function stats() {
    const T = B.st.trades, wins = T.filter((t) => t.pnl > 0), gp = wins.reduce((a, t) => a + t.pnl, 0), gl = -T.filter((t) => t.pnl <= 0).reduce((a, t) => a + t.pnl, 0);
    return { n: T.length, wr: T.length ? (wins.length / T.length) * 100 : null, pf: gl ? gp / gl : gp ? Infinity : null, avgR: T.length ? T.reduce((a, t) => a + t.R, 0) / T.length : null };
  }
  const tm = (t) => new Date(t).toLocaleTimeString("nl-BE", { hour: "2-digit", minute: "2-digit" });
  const srvNext = () => { const n = B.st && B.st.srv && B.st.srv.next; return n && n > Date.now() - 20 * 60e3 ? n : Math.ceil(Date.now() / TFMS) * TFMS + 6 * 60e3; };
  const swHours = () => { const d = new Date(); return Array.from({ length: 24 / SWITCH.hours }, (_, i) => i * SWITCH.hours).map((h) => tm(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h))).join(" en "); };
  const sideCls = (a) => (a === "LONG" ? "l" : a === "SHORT" ? "s" : "w");
  // één zin: wat doet de bot nu?
  function nowLine(s, d, u) {
    if (B.err) return { c: "w", i: "⚠️", t: B.err, sub: `Nieuwe poging om ${tm(B.next || Date.now())}${s.pos ? " · de open positie blijft gewoon staan" : ""}` };
    const p = B.price, hit = s.pos && p && B.remote && (s.pos.side === "LONG" ? p <= s.pos.sl : p >= s.pos.sl);
    if (s.pos) return { c: sideCls(s.pos.side), i: s.pos.side === "LONG" ? "▲" : "▼", t: `In een <b>${s.pos.side} ${s.pos.lev}×</b> sinds ${hm(s.pos.t)}`,
      sub: hit ? `De prijs zit voorbij de stop; de server sluit de positie bij de volgende run (~${tm(srvNext())})` : "Sluit bij de stop of als de schakelaar wisselt" };
    if (s.paused) return { c: "w", i: "⏸", t: "<b>Gepauzeerd</b> — geen nieuwe trades" };
    if (!d) return { c: "w", i: "…", t: "Eerste analyse wordt geladen" };
    if (d.mode === "hold") {
      if (!d.reg) return { c: "w", i: "⏸", t: "<b>Geen positie</b> — schakelaar staat op WAIT", sub: `Geen duidelijke trend op de ${SWH}-kaart` };
      if (!d.enter) return { c: "w", i: "⏳", t: `<b>Wacht op de agents</b> om ${d.act} te bevestigen`, sub: `Agents ${d.comp > 0 ? "+" : ""}${d.comp}, nodig ${d.reg > 0 ? "0 of hoger" : "0 of lager"}` };
      return { c: sideCls(d.act), i: "→", t: `<b>Klaar om ${d.act} te openen</b>` };
    }
    return d.act === "WAIT" ? { c: "w", i: "⏸", t: "<b>Geen positie</b> — wacht op een signaal" } : { c: sideCls(d.act), i: "→", t: `Signaal <b>${d.act}</b>` };
  }
  /* ------------------------------------------------------------ live tegels */
  const cd = (ms) => { ms = Math.max(0, ms); const h = Math.floor(ms / 36e5), m = Math.floor(ms / 6e4) % 60, x = Math.floor(ms / 1e3) % 60;
    return (h ? h + "u " : "") + String(m).padStart(h ? 2 : 1, "0") + "m " + String(x).padStart(2, "0") + "s"; };
  const pct = (v, d = 2) => sg(v * 100, d) + "%";
  // schakelaar-kaarsen + de lopende kaars met de live prijs (voorlopige EMA's en stand)
  function swLive(p) {
    const S = B.sw; if (!S || !S.bars.length) return null;
    const now = Date.now(), cur = Math.floor(now / S.P) * S.P, last = S.bars[S.bars.length - 1];
    const closed = last.t === cur ? S.bars.slice(0, -1) : S.bars, prev = closed[closed.length - 1]; if (!prev) return null;
    const fb = last.t === cur ? { t: cur, o: last.o, h: last.h, l: last.l, c: last.c } : { t: cur, o: prev.c, h: prev.c, l: prev.c, c: prev.c };
    if (p) {
      if (!B.hl || B.hl.t !== cur) B.hl = { t: cur, h: p, l: p };
      B.hl.h = Math.max(B.hl.h, p); B.hl.l = Math.min(B.hl.l, p);
      fb.c = p; fb.h = Math.max(fb.h, B.hl.h); fb.l = Math.min(fb.l, B.hl.l);
    }
    fb.e20 = fb.c * 2 / 21 + prev.e20 * 19 / 21; fb.e50 = fb.c * 2 / 51 + prev.e50 * 49 / 51; fb.sp = fb.e20 / fb.e50 - 1;
    fb.reg = fb.sp > SWITCH.margin && fb.c > fb.e50 ? 1 : fb.sp < -SWITCH.margin && fb.c < fb.e50 ? -1 : 0;
    return { closed, prev, fb, end: cur + S.P, P: S.P };
  }
  const regTxt = (r) => (r > 0 ? "LONG" : r < 0 ? "SHORT" : "WAIT");
  const spPos = (sp) => 50 + Math.max(-3, Math.min(3, sp * 100)) / 6 * 100; // −3% … +3% op de meter
  function candle(b, i, sc, cls) {
    const x = sc.X(i), w = sc.dx * 0.62, up = b.c >= b.o, y1 = sc.Y(Math.max(b.o, b.c)), y2 = sc.Y(Math.min(b.o, b.c));
    return `<g class="${cls || (up ? "cu" : "cd")}"><line x1="${x}" x2="${x}" y1="${sc.Y(b.h)}" y2="${sc.Y(b.l)}"/><rect x="${x - w / 2}" y="${y1}" width="${w}" height="${Math.max(1, y2 - y1)}" rx="1"/></g>`;
  }
  function trendTile(L, d) {
    const N = 34, cl = L.closed.slice(-N), n = cl.length + 1, W = 320, H = 122, top = 6, bot = 104;
    let lo = Infinity, hi = -Infinity;
    for (const b of [...cl, L.fb]) { lo = Math.min(lo, b.l, b.e20, b.e50); hi = Math.max(hi, b.h, b.e20, b.e50); }
    const pad = (hi - lo) * 0.12; lo -= pad; hi += pad;
    const dx = W / n, sc = { lo, hi, dx, n, W, H, X: (i) => +(i * dx + dx / 2).toFixed(1), Y: (v) => +(top + ((hi - v) / (hi - lo)) * (bot - top)).toFixed(1) };
    B.ttSc = sc;
    const line = (k) => cl.map((b, i) => `${sc.X(i)},${sc.Y(b[k])}`).join(" ");
    const rib = cl.map((b, i) => `<rect class="rg${b.reg}" x="${(i * dx).toFixed(1)}" y="${H - 9}" width="${(dx - 1).toFixed(1)}" height="5" rx="1"/>`).join("");
    const st = regTxt(d.reg), c = sideCls(st);
    const mp = d.sp != null ? spPos(d.sp) : 50, zl = spPos(-SWITCH.margin).toFixed(2), zr = spPos(SWITCH.margin).toFixed(2);
    return `<div class="tile-h"><span class="tnum">1</span><div><b>Richting</b><div class="s">${SWH}-trendfilter · EMA20 vs EMA50</div></div>
        <span class="tstate ${c}"><i class="ldot"></i>${st}</span></div>
      <div class="ttc"><svg viewBox="0 0 ${W} ${H}" class="ttsvg" aria-label="${SWITCH.hours}-uurskaarsen met EMA20 en EMA50">
        <polyline class="e50" points="${line("e50")}"/><polyline class="e20" points="${line("e20")}"/>
        ${cl.map((b, i) => candle(b, i, sc)).join("")}<g id="tt-live"></g>${rib}<rect id="tt-rl" y="${H - 9}" height="5" rx="1"/></svg>
        <i class="ttdot" id="tt-dot"></i></div>
      <div class="ttlg"><span><i class="e20"></i>EMA20</span><span><i class="e50"></i>EMA50</span><span><i class="rb"></i>stand per kaars</span><span class="ttlv">gestippeld = lopende kaars</span></div>
      <div class="tmeter"><div class="tm-z"><span>SHORT</span><span>WAIT</span><span>LONG</span></div>
        <div class="tm-bar" style="--zl:${zl}%;--zr:${zr}%"><i class="tm-c" style="left:${mp}%"><em style="${mp < 12 ? "left:-2px;transform:none" : mp > 88 ? "left:auto;right:-2px;transform:none" : ""}">${d.sp != null ? (Math.abs(d.sp) > 0.03 ? (d.sp < 0 ? "◂ " : "") + pct(d.sp, 1) + (d.sp > 0 ? " ▸" : "") : pct(d.sp, 1)) : "–"}</em></i><i class="tm-l" id="tt-ml"></i></div>
        <div class="tm-t"><span>−3%</span><span style="left:${zl}%">−${SWM}</span><span style="left:50%">0</span><span style="left:${zr}%">+${SWM}</span><span>+3%</span></div></div>
      <div class="s">Afstand EMA20 tot EMA50 bij het laatste slot: <b class="${d.reg > 0 ? "up" : d.reg < 0 ? "down" : ""}">${d.sp != null ? pct(d.sp, 2) : "–"}</b> → <b>${st}</b>. Boven +${SWM}: LONG, onder −${SWM}: SHORT.</div>
      <div class="tlive"><div class="tl-r"><span>Lopende kaars sluit over <b id="tt-cd">…</b></span><span id="tt-pv"></span></div><div class="tl-p"><i id="tt-pg"></i></div></div>`;
  }
  function trendLive(L) {
    const sc = B.ttSc, g = $b("tt-live"); if (!sc || !g) return;
    const f = L.fb, i = sc.n - 1, last = L.closed[L.closed.length - 1];
    if (f.h > sc.hi || f.l < sc.lo) { B.ttKey = null; return; } // buiten beeld → volledig opnieuw tekenen
    g.innerHTML = candle(f, i, sc, "cl " + (f.c >= f.o ? "cu" : "cd")) +
      `<line class="e20 dsh" x1="${sc.X(i - 1)}" y1="${sc.Y(last.e20)}" x2="${sc.X(i)}" y2="${sc.Y(f.e20)}"/><line class="e50 dsh" x1="${sc.X(i - 1)}" y1="${sc.Y(last.e50)}" x2="${sc.X(i)}" y2="${sc.Y(f.e50)}"/>`;
    const rl = $b("tt-rl"); rl.setAttribute("x", (i * sc.dx).toFixed(1)); rl.setAttribute("width", (sc.dx - 1).toFixed(1)); rl.setAttribute("class", "rgl rg" + f.reg);
    const dot = $b("tt-dot"); dot.style.left = (sc.X(i) / sc.W) * 100 + "%"; dot.style.top = (sc.Y(f.c) / sc.H) * 100 + "%"; dot.className = "ttdot " + (f.c >= f.o ? "u" : "d");
    $b("tt-ml").style.left = spPos(f.sp) + "%";
    const left = L.end - Date.now();
    $b("tt-cd").textContent = cd(left);
    $b("tt-pg").style.width = (100 - (left / L.P) * 100).toFixed(2) + "%";
    $b("tt-pv").innerHTML = `Nu: ${pct(f.sp, 2)} → <b class="${f.reg > 0 ? "up" : f.reg < 0 ? "down" : ""}">${regTxt(f.reg)}</b>`;
  }
  // netwerk: 5 subagenten sturen datapulsen naar de hoofdagent
  const NODES = [["mom", 42, 150], ["vol", 80, 74], ["trend", 170, 42], ["liq", 260, 74], ["fund", 298, 150]];
  const SHORTN = { trend: "Trend", mom: "Momentum", vol: "Volume", liq: "Liquidatie", fund: "Funding/OI" };
  const HUB = [170, 150];
  function netTile(d, pos) {
    const sgn = (v) => (v >= 10 ? "p" : v <= -10 ? "n" : "z");
    const edges = NODES.map(([k, x, y]) => {
      const v = d.ag[k].s, c = sgn(v), path = `M${x} ${y} L${HUB[0]} ${HUB[1]}`, a = Math.abs(v), dur = (3.4 - Math.min(a, 100) / 100 * 2.2).toFixed(2);
      const np = c === "z" ? 1 : a >= 60 ? 4 : a >= 30 ? 3 : 2, r = (2.2 + W[k] * 7).toFixed(1);
      const pulses = Array.from({ length: np }, (_, j) => `<circle class="pl ${c}" r="${r}"><animateMotion dur="${dur}s" begin="-${(dur * j / np).toFixed(2)}s" repeatCount="indefinite" path="${path}"/>
          <animate attributeName="opacity" values="0;1;1;0" keyTimes="0;.15;.8;1" dur="${dur}s" begin="-${(dur * j / np).toFixed(2)}s" repeatCount="indefinite"/></circle>`).join("");
      const mee = d.reg && Math.sign(v) === d.reg && a >= 10, tegen = d.reg && Math.sign(v) === -d.reg && a >= 10;
      return `<path class="ed ${c}${tegen ? " tg" : ""}" d="${path}" style="stroke-width:${(1 + W[k] * 6).toFixed(1)}"/>${pulses}`;
    }).join("");
    const nodes = NODES.map(([k, x, y]) => { const v = d.ag[k].s, c = sgn(v);
      return `<g class="nn ${c}${B.nSel === k ? " sel" : ""}" data-k="${k}" tabindex="0" role="button" aria-label="${NAMES[k]} ${v}"><circle cx="${x}" cy="${y}" r="24"/>
        <text x="${x}" y="${y + 5}" class="nv">${v > 0 ? "+" : ""}${v}</text><text x="${x}" y="${y + 38}" class="nl">${SHORTN[k]}</text><text x="${x}" y="${y + 50}" class="nw">${Math.round(W[k] * 100)}%</text></g>`; }).join("");
    const cmp = d.comp, hc = sgn(cmp), C = 2 * Math.PI * 47, arc = (Math.min(Math.abs(cmp), 100) / 100) * C;
    const ok = !!(d.reg && d.enter), wish = !d.comp ? null : d.comp > 0 ? "LONG" : "SHORT";
    const out = pos ? { c: sideCls(pos.side), t: `${pos.side} loopt` } : ok ? { c: sideCls(d.act), t: `✓ ${d.act} bevestigd` }
      : wish ? { c: "x", t: `🔒 wil ${wish} · trend ${regTxt(d.reg)}` } : { c: "w", t: "geen trade" };
    const flow = out.c === "l" || out.c === "s";
    const outPulse = flow ? [0, 1].map((j) => `<circle class="pl ${out.c === "l" ? "p" : "n"}" r="3.5"><animateMotion dur="1.4s" begin="-${j * 0.7}s" repeatCount="indefinite" path="M170 197 L170 226"/></circle>`).join("") : "";
    return `<div class="tile-h"><span class="tnum">2</span><div><b>Bevestiging</b><div class="s">Hoofdagent + 5 subagents · elk ${TF === 30 ? "half uur" : "uur"} nieuwe data</div></div>
        <span class="tstate ${ok || pos ? sideCls(pos ? pos.side : d.act) : "w"}"><i class="ldot"></i>${pos ? "in trade" : !d.reg ? "n.v.t." : ok ? "akkoord" : "wacht"}</span></div>
      <svg viewBox="0 0 340 262" class="ntsvg" id="bot-net">
        <defs><radialGradient id="hubg"><stop offset="0" class="hg0"/><stop offset="1" class="hg1"/></radialGradient></defs>
        ${edges}
        <path class="ed ${flow ? (out.c === "l" ? "p" : "n") : "z"}" d="M170 197 L170 226" style="stroke-width:2"/>${outPulse}
        <circle class="hubglow ${hc}" cx="170" cy="150" r="58"/>
        <circle class="hubbg" cx="170" cy="150" r="44"/>
        <circle class="hubtrack" cx="170" cy="150" r="47"/>
        <circle class="hubarc ${hc}" cx="170" cy="150" r="47" stroke-dasharray="${arc.toFixed(1)} ${C.toFixed(1)}" transform="${cmp < 0 ? "translate(340 0) scale(-1 1) " : ""}rotate(-90 170 150)"/>
        <text x="170" y="134" class="hk">HOOFDAGENT</text><text x="170" y="160" class="hv ${hc}">${cmp > 0 ? "+" : ""}${cmp}</text>
        <text x="170" y="176" class="hs">${d.reg ? `${d.nDir}/5 richting ${d.act}` : "totaalscore"}</text>
        ${nodes}
        <g class="nout ${out.c}"><rect x="70" y="227" width="200" height="28" rx="14"/><text x="170" y="245.5">${out.t}</text></g>
      </svg>
      <div class="nsel" id="bot-nsel"></div>
      <div class="s">${pos ? "De positie loopt; de agents tellen pas weer bij de volgende instap. " : d.reg ? `Nodig om ${d.act} te openen: totaalscore ${d.reg > 0 ? "0 of hoger" : "0 of lager"}. ` : ""}Groene pulsen = koopdruk, rode = verkoopdruk; hoe sneller en voller, hoe sterker het signaal. Tik op een agent voor de details.</div>
      <div class="tlive"><div class="tl-r"><span>Analyse ${tm(d.t)} · volgende over <b id="nt-cd">…</b></span></div><div class="tl-p"><i id="nt-pg"></i></div></div>`;
  }
  function netSel(d) {
    const el = $b("bot-nsel"); if (!el) return;
    document.querySelectorAll("#bot-net .nn").forEach((g) => g.classList.toggle("sel", g.dataset.k === B.nSel));
    const a = B.nSel && d && d.ag[B.nSel];
    el.innerHTML = a ? `<div class="bag"><div class="bag-h"><span>${NAMES[B.nSel]} <span class="muted">weegt ${Math.round(W[B.nSel] * 100)}%</span></span><b class="${a.s > 0 ? "up" : a.s < 0 ? "down" : ""}">${a.s > 0 ? "+" : ""}${a.s}</b></div>${bar(a.s)}<div class="bag-r">${a.r.join(" · ")}</div></div>` : "";
  }
  function tilesLive(p) {
    const L = $b("bot-tt") && swLive(p);
    if (L) { if (B.ttKey !== `${L.closed.length}|${L.prev.t}`) return render(true); trendLive(L); }
    const ncd = $b("nt-cd");
    const nx = B.remote ? srvNext() : B.next;
    if (ncd && nx) { const left = nx - Date.now(); ncd.textContent = cd(left); $b("nt-pg").style.width = Math.max(0, Math.min(100, 100 - (left / TFMS) * 100)).toFixed(2) + "%"; }
  }
  /* ------------------------------------------------------------ schakelbord: compacte live tegels met draden */
  const AGK = ["trend", "mom", "vol", "liq", "fund"], AGS = { trend: "Trend", mom: "Mom.", vol: "Volume", liq: "Liq.", fund: "Funding" };
  const WIRES = ["s0", "s1", "s2", "s3", "s4", "ssw", "a0", "a1", "a2", "a3", "a4", "swh", "hp", "pb"];
  function boardInit() {
    const el = $b("bot-board"); if (!el || el.dataset.ok) return; el.dataset.ok = 1;
    const t = (id, cls = "", key = "") => `<div class="bt ${cls}" id="${id}" data-go="${key}"><span class="btk"></span><b class="btv"></b><span class="bts"></span><div class="btx"></div></div>`;
    el.innerHTML = `<svg class="bwires" aria-hidden="true"><defs><filter id="wglow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="2" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>
        ${WIRES.map((w) => `<path class="wb" id="w-${w}-b"/><path class="wp off" id="w-${w}" filter="url(#wglow)"/><path class="ww" id="ww-${w}" filter="url(#wglow)"/>`).join("")}
        ${AGK.map((k, i) => `<text class="wl" id="wl-${i}"></text>`).join("")}</svg>
      <div class="brow r1">${t("bt-src", "src", "hero")}</div>
      <div class="brow r2">${AGK.map((k) => t("bt-" + k, "ag", "ag:" + k)).join("")}</div>
      <div class="brow r3">${t("bt-sw", "", "trend")}${t("bt-hub", "hub", "net")}${t("bt-pos", "", "pos")}</div>
      <div class="brow r4">${t("bt-bal", "", "eq")}</div>
      <div class="bhint" id="bt-hint"></div>`;
    $b("bt-sw").insertAdjacentHTML("beforeend", `<svg class="btring" aria-hidden="true"><rect x="0" y="0" width="100%" height="100%" rx="11"/></svg>`);
    $b("bt-pos").querySelector(".btx").innerHTML = `<div class="bsb"><i class="en"></i><i class="pr"></i></div>`;
    if (window.ResizeObserver) new ResizeObserver(() => wiresLayout()).observe(el);
  }
  // printplaat-banen: recht omlaag, met afgeronde hoek opzij, weer omlaag
  function ortho(x1, y1, x2, y2, ym, r = 6) {
    const f = (v) => v.toFixed(1);
    if (Math.abs(x2 - x1) < 2 * r) return `M${f(x1)} ${f(y1)} V${f(ym)} L${f(x2)} ${f(ym + 1)} V${f(y2)}`;
    const s = Math.sign(x2 - x1);
    return `M${f(x1)} ${f(y1)} V${f(ym - r)} Q${f(x1)} ${f(ym)} ${f(x1 + s * r)} ${f(ym)} H${f(x2 - s * r)} Q${f(x2)} ${f(ym)} ${f(x2)} ${f(ym + r)} V${f(y2)}`;
  }
  function wiresLayout() {
    const el = $b("bot-board"); if (!el || !el.offsetWidth || !$b("bt-src")) return;
    const o = el.getBoundingClientRect(), R = (id) => { const r = $b(id).getBoundingClientRect(), l = r.left - o.left, t = r.top - o.top;
      return { l, t, r: l + r.width, b: t + r.height, w: r.width, cx: l + r.width / 2, cy: t + r.height / 2 }; };
    const src = R("bt-src"), sw = R("bt-sw"), hub = R("bt-hub"), pos = R("bt-pos"), bal = R("bt-bal"), f = (v) => v.toFixed(1);
    const d = {};
    AGK.forEach((k, i) => { const a = R("bt-" + k), inner = (2 - Math.abs(i - 2)) / 2; // 0 = buitenste, 1 = midden
      d["s" + i] = ortho(src.cx + (i - 2) * 14, src.b, a.cx, a.t, src.b + (a.t - src.b) * (0.28 + 0.44 * inner));
      d["a" + i] = ortho(a.cx, a.b, hub.l + (hub.w * (i + 1)) / 6, hub.t, a.b + (hub.t - a.b) * (0.72 - 0.44 * inner));
      const lb = $b("wl-" + i); lb.setAttribute("x", f(a.cx + 3)); lb.setAttribute("y", f(a.b + 12)); });
    const x0 = 5, rr = 6;
    d.ssw = `M${f(src.l)} ${f(src.cy)} H${f(x0 + rr)} Q${x0} ${f(src.cy)} ${x0} ${f(src.cy + rr)} V${f(sw.cy - rr)} Q${x0} ${f(sw.cy)} ${f(x0 + rr)} ${f(sw.cy)} H${f(sw.l)}`;
    d.swh = `M${f(sw.r)} ${f(sw.cy)} H${f(hub.l)}`;
    d.hp = `M${f(hub.r)} ${f(hub.cy)} H${f(pos.l)}`;
    d.pb = `M${f(pos.cx)} ${f(pos.b)} V${f(bal.cy - rr)} Q${f(pos.cx)} ${f(bal.cy)} ${f(pos.cx - rr)} ${f(bal.cy)} H${f(bal.r)}`;
    for (const w of WIRES) for (const id of ["w-" + w, "w-" + w + "-b", "ww-" + w]) $b(id).setAttribute("d", d[w]);
  }
  // c: a (data) / p (koop) / n (verkoop) / z (neutraal) / off · v: sterkte 0..100 → snelheid · sw: dikte
  function wire(w, c, v = 50, sw) {
    const el = $b("w-" + w); if (!el) return;
    const cls = "wp " + c; if (el.getAttribute("class") !== cls) el.setAttribute("class", cls);
    const dur = (1.9 - (Math.min(Math.abs(v), 100) / 100) * 1.4).toFixed(2) + "s"; if (el.style.animationDuration !== dur) el.style.animationDuration = dur;
    const b = $b("w-" + w + "-b"), bc = "wb " + (c === "off" ? "" : c); if (b.getAttribute("class") !== bc) b.setAttribute("class", bc);
    if (sw) { const px = sw.toFixed(1) + "px"; if (el.style.strokeWidth !== px) { el.style.strokeWidth = px; b.style.strokeWidth = px; } }
  }
  function tile(id, k, v, s, cls) {
    const el = $b(id); if (!el) return;
    const keep = ["ag", "hub", "src", "flash", "flip", "boom"].filter((x) => el.classList.contains(x)).join(" ");
    const c = "bt " + keep + " " + (cls || ""); if (el.className !== c) el.className = c;
    const [a, b, d] = el.children;
    if (a.textContent !== k) a.textContent = k;
    if (b.innerHTML !== v && !(+b.dataset.roll > Date.now())) b.innerHTML = v;
    if (d.textContent !== (s || "")) d.textContent = s || "";
  }
  const extra = (id, html) => { const x = $b(id) && $b(id).querySelector(".btx"); if (x && x.innerHTML !== html) x.innerHTML = html; };
  function spark(vals, zero) {
    if (!vals || vals.length < 2) return "";
    let lo = Math.min(...vals), hi = Math.max(...vals); if (zero) { lo = Math.min(lo, -10); hi = Math.max(hi, 10); } if (hi === lo) { hi += 1; lo -= 1; }
    const n = vals.length, y = (v) => (15 - ((v - lo) / (hi - lo)) * 14).toFixed(1), last = vals[n - 1];
    const c = zero ? (last >= 10 ? "p" : last <= -10 ? "n" : "z") : last >= vals[0] ? "p" : "n";
    return `<svg viewBox="0 0 60 16" preserveAspectRatio="none" class="bsp ${c}">${zero ? `<line x1="0" x2="60" y1="${y(0)}" y2="${y(0)}"/>` : ""}<polyline points="${vals.map((v, i) => `${((i / (n - 1)) * 60).toFixed(1)},${y(v)}`).join(" ")}"/></svg>`;
  }
  const sc3 = (v) => (v >= 10 ? "p" : v <= -10 ? "n" : "z");
  const fmtS = (v) => (v > 0 ? "+" : "") + Math.round(v);
  function flash(id, delay, cls = "flash") { setTimeout(() => { const el = $b(id); if (!el) return; el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); setTimeout(() => el.classList.remove(cls), 900); }, delay); }
  function roll(id, from, to, delay, fmt = fmtS) {
    const b = $b(id) && $b(id).children[1]; if (!b || from === to) return;
    b.dataset.roll = Date.now() + delay + 950;
    setTimeout(() => { const t0 = performance.now();
      const step = (now) => { const k = Math.min(1, (now - t0) / 900), e = 1 - Math.pow(1 - k, 3); b.innerHTML = fmt(from + (to - from) * e); if (k < 1) requestAnimationFrame(step); };
      requestAnimationFrame(step); }, delay);
  }
  // één stroomstoot door het hele bord bij elke nieuwe analyse
  function wave(d, pos, prev) {
    const go = (w, delay) => { const el = $b("ww-" + w); if (!el || !el.animate) return; let L = 0; try { L = el.getTotalLength(); } catch (e) { return; } if (!L) return;
      el.style.strokeDasharray = `28 ${L + 40}`;
      el.animate([{ strokeDashoffset: 28, opacity: 1 }, { strokeDashoffset: -L, opacity: 1 }], { duration: 420 + L * 2.2, delay, easing: "ease-in" }); };
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    [0, 1, 2, 3, 4].forEach((i) => { go("s" + i, 0); go("a" + i, 650); });
    go("ssw", 0); go("swh", 650);
    AGK.forEach((k, i) => { flash("bt-" + k, 600); roll("bt-" + k, prev ? prev[k] : 0, d.ag[k].s, 600); });
    flash("bt-sw", 600); flash("bt-hub", 1250); roll("bt-hub", prev ? prev.comp : 0, d.comp, 1250);
    if (pos || (d.reg && d.enter)) { go("hp", 1300); flash("bt-pos", 1700); if (pos) { go("pb", 1750); flash("bt-bal", 2150); } }
  }
  let toastT;
  function toast(html, c) {
    let el = document.getElementById("btoast");
    if (!el) { el = document.createElement("div"); el.id = "btoast"; el.setAttribute("role", "status"); el.addEventListener("click", () => el.classList.remove("on")); document.body.appendChild(el); }
    el.className = "btoast " + (c || ""); el.innerHTML = html; void el.offsetWidth; el.classList.add("on");
    clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove("on"), 5000);
    try { navigator.vibrate && navigator.vibrate(c === "s" || c === "n" ? [40, 60, 40] : 60); } catch (e) {}
  }
  function boardRender(p, e, ret, pos, u, d) {
    boardInit(); if (!$b("bt-src")) return;
    const s = B.st, off = !!B.err;
    // bron: prijs + 24u-grafiekje
    const C = B.C, h24 = C.length ? C.slice(-DAYN).map((k) => k.c) : [];
    if (p && h24.length) h24.push(p);
    const chg = h24.length > 1 ? (h24[h24.length - 1] / h24[0] - 1) * 100 : null;
    tile("bt-src", off ? "BYBIT · OFFLINE" : "BYBIT · LIVE", p ? fp(p) : "…", off ? "nieuwe poging " + tm(B.next || Date.now()) : chg != null ? `${sg(chg)}% in 24u` : "BTCUSDT.P", off ? "x" : "a");
    extra("bt-src", spark(h24));
    if (p && B.lastP && p !== B.lastP && !off) { const el = $b("bt-src"); el.classList.remove("tick", "dn"); void el.offsetWidth; el.classList.add("tick"); if (p < B.lastP) el.classList.add("dn"); }
    B.lastP = p;
    // subagenten: score, 24u-verloop, draaddikte = gewicht, label = bijdrage aan de totaalscore
    AGK.forEach((k, i) => { const v = d && d.ag[k] ? d.ag[k].s : null, c = v == null ? "z" : sc3(v);
      tile("bt-" + k, AGS[k], v == null ? "…" : fmtS(v), "", c);
      extra("bt-" + k, B.agH && v != null ? spark([...B.agH[k].slice(0, -1), v], true) : "");
      wire("s" + i, off ? "off" : "a", 60); wire("a" + i, off || v == null ? "off" : c, v || 0, 1.4 + W[k] * 8);
      const lb = $b("wl-" + i), ct = v == null ? "" : fmtS(W[k] * v), lc = "wl " + (v == null ? "" : sc3(W[k] * v * 3));
      if (lb.textContent !== ct) lb.textContent = ct; if (lb.getAttribute("class") !== lc) lb.setAttribute("class", lc); });
    // schakelaar-tegel met aftelring
    const L = d && d.mode === "hold" ? swLive(p) : null, reg = d ? d.reg : 0;
    tile("bt-sw", SWH.toUpperCase() + "-TREND", d ? regTxt(reg) : "…", L ? `nu ${pct(L.fb.sp, 1)}` : "", reg > 0 ? "p" : reg < 0 ? "n" : "z");
    if (L) { const sw = $b("bt-sw"), w = sw.offsetWidth, h = sw.offsetHeight, P = 2 * (w + h) - (8 - 2 * Math.PI) * 11, k = 1 - (L.end - Date.now()) / L.P;
      const rc = sw.querySelector(".btring rect"), da = `${(P * k).toFixed(1)} ${P.toFixed(1)}`; if (rc.getAttribute("stroke-dasharray") !== da) rc.setAttribute("stroke-dasharray", da); }
    if (d && B.lastReg != null && B.lastReg !== reg) { flash("bt-sw", 0, "flip"); toast(`${SWH}-trend wisselt naar <b>${regTxt(reg)}</b>`, reg > 0 ? "l" : reg < 0 ? "s" : ""); }
    if (d) B.lastReg = reg;
    wire("ssw", off ? "off" : "a", 40); wire("swh", off || !d ? "off" : reg > 0 ? "p" : reg < 0 ? "n" : "z", d && d.sp != null ? Math.abs(d.sp) * 1500 : 0, 3);
    // hoofdagent
    // kleur = wat de hoofdagent zelf zou doen (score > 0 → LONG, < 0 → SHORT); gestippeld met slotje = de trendfilter laat het (nog) niet toe
    const ok = d && d.reg && d.enter, wish = !d || !d.comp ? null : d.comp > 0 ? "LONG" : "SHORT";
    const hs = !d ? "" : pos ? "in trade" : ok ? "akkoord ✓" : wish ? `🔒 wil ${wish}` : "neutraal";
    tile("bt-hub", "HOOFDAGENT", d ? fmtS(d.comp) : "…", hs, !d ? "z" : pos ? sideCls(pos.side) : ok ? sideCls(d.act) : wish ? (wish === "LONG" ? "p" : "n") + " blk" : "z");
    $b("bt-hub").title = !d ? "" : pos ? "" : ok ? `De trendfilter staat op ${d.act} en de agents zijn akkoord` : wish ? `De agents willen ${wish}, maar de trendfilter staat op ${regTxt(d.reg)}` : "";
    const fire = pos || ok, side = pos ? pos.side : d && d.act;
    wire("hp", off || !fire ? "off" : side === "LONG" ? "p" : "n", 70, 3);
    // positie met stopbalk: links de stop, streepje = instap, bolletje = prijs (verder naar rechts = veiliger)
    const sb = $b("bt-pos").querySelector(".bsb");
    if (pos) {
      tile("bt-pos", "POSITIE", `${pos.side} ${pos.lev}×`, `${sg(u)} USDT`, sideCls(pos.side) + (u >= 0 ? " win" : " loss"));
      if (p) { const span = Math.max(Math.abs(pos.entry - pos.sl), Math.abs(p - pos.sl)) * 1.15 || 1, x = (v) => Math.max(0, Math.min(100, (Math.abs(v - pos.sl) / span) * 100)).toFixed(1) + "%";
        sb.hidden = false; sb.children[0].style.left = x(pos.entry); sb.children[1].style.left = x(p); sb.className = "bsb " + (u >= 0 ? "p" : "n");
        sb.title = `stop ${fp(pos.sl)} · ${(Math.abs(pos.sl / p - 1) * 100).toFixed(1).replace(".", ",")}% weg`; }
    } else { tile("bt-pos", "POSITIE", "geen", s.paused ? "gepauzeerd" : d && d.reg && !d.enter ? "wacht" : "—", "z"); sb.hidden = true; }
    wire("pb", pos && !off ? (u >= 0 ? "p" : "n") : "off", pos ? Math.min(100, (Math.abs(u) / pos.margin) * 300) : 0, 3);
    // balans + verloop
    tile("bt-bal", "BALANS", usdt(e).replace(" USDT", ""), `${sg(ret)}% · USDT`, ret >= 0 ? "p" : "n");
    const E = s.eq.slice(-7 * DAYN), st = Math.max(1, Math.floor(E.length / 50)), ev = E.filter((x, i) => i % st === 0 || i === E.length - 1).map((x) => x[1]);
    if (ev.length) ev.push(e); extra("bt-bal", spark(ev));
    const hEl = $b("bt-hint"), ht = off ? `⚠️ ${B.err}` : B.open ? "Tik op een tegel voor de details · titel = sluiten" : "Tik op een tegel voor de details ▾";
    if (hEl.textContent !== ht) hEl.textContent = ht;
    if (!B.wired) { B.wired = true; requestAnimationFrame(wiresLayout); }
    // trade-momenten
    const last = s.trades[0], sig = { pos: pos ? pos.t : null, tr: last ? last.t1 : null };
    if (B.seen) {
      if (sig.tr && sig.tr !== B.seen.tr) { toast(`${last.side} gesloten · <b>${sg(last.pnl)} USDT</b> <span>${last.how}</span>`, last.pnl >= 0 ? "l" : "s"); flash("bt-pos", 0, "boom"); flash("bt-bal", 300); }
      if (sig.pos && sig.pos !== B.seen.pos) { toast(`${pos.side} ${pos.lev}× geopend @ <b>${fp(pos.entry)}</b>`, sideCls(pos.side)); flash("bt-pos", 0, "boom"); }
    }
    B.seen = sig;
    // stroomstoot bij een nieuwe analyse (ook bij het openen van de app)
    if (d && B.waveT !== d.t && B.C.length) { const prev = B.prevAg; B.waveT = d.t; B.prevAg = { ...Object.fromEntries(AGK.map((k) => [k, d.ag[k].s])), comp: d.comp };
      requestAnimationFrame(() => requestAnimationFrame(() => { wiresLayout(); wave(d, pos, prev); })); }
  }
  // tik op een tegel: details openen op de juiste plek
  function goTo(key) {
    if (!B.open) setOpen(true);
    let el = $b("bot-more");
    if (key.startsWith("ag:")) { B.nSel = key.slice(3); netSel(B.st.lastDec); el = $b("bot-nt") || $b("bot-main"); }
    else el = { hero: $b("bot-hero"), trend: $b("bot-tt"), net: $b("bot-nt"), pos: B.st.pos ? $b("bot-pos") : $b("bot-hero"), eq: document.querySelector("#bot .beq") }[key] || el;
    if (!el) return;
    setTimeout(() => { el.scrollIntoView({ behavior: "smooth", block: key.startsWith("ag:") ? "center" : "start" }); el.classList.remove("hl"); void el.offsetWidth; el.classList.add("hl"); }, 60);
  }
  function setOpen(v, scroll) {
    B.open = v; try { localStorage.setItem("btc-paperbot-ui", v ? "1" : "0"); } catch (e) {}
    const m = $b("bot-more"), t = $b("bot-toggle"); if (!m) return;
    m.hidden = !v; t.setAttribute("aria-expanded", String(v)); $b("bot").classList.toggle("open", v);
    if (v) { B.chart?.destroy(); B.chart = null; render(true); } else render(false);
    if (scroll) $b("bot").scrollIntoView({ behavior: "smooth", block: "start" });
  }
  function render(full) {
    if (!$b("bot") || !B.st) return;
    const s = B.st, p = B.price || (B.live && B.live.p) || (B.C.length ? B.C[B.C.length - 1].c : null), e = equity(p), st = stats();
    const ret = (e / START_BAL - 1) * 100, d = s.lastDec, pos = s.pos, u = pos && p ? upnl(pos, p) : 0;
    const late = B.remote && s.srv && Date.now() - s.srv.ran > 3 * 36e5;
    $b("bot-status").textContent = B.remote ? (late ? "server traag" : "server " + tm(s.srv ? s.srv.ran : Date.now())) : B.err ? "offline" : s.paused ? "pauze" : B.busy ? "analyseert…" : "actief";
    $b("bot-status").className = "badge" + (B.remote ? (late ? "" : " live") : !B.err && !s.paused ? " live" : "");
    const sub = $b("bot-sub");
    if (sub) sub.innerHTML = B.remote ? `Draait elk ${TF === 30 ? "half uur" : "uur"} op de server (GitHub), ook als de app dicht is · laatste run ${s.srv ? hm(s.srv.ran) : "–"} · volgende ~${tm(srvNext())} · koersdata OKX BTC-USDT-perp${B.rErr ? ` · <span class="down">server-status niet bijgewerkt (${B.rErr})</span>` : ""}<br>Papiergeld · er worden geen echte orders geplaatst`
      : "Papiergeld op BTCUSDT.P · er worden geen echte orders geplaatst · draait in de app (de server heeft nog niet gedraaid)";
    $b("bot-reset").textContent = B.remote ? "↺ Server-bot resetten" : "↺ Reset naar 1.000 USDT";
    $b("bot-pause").hidden = !!B.remote; // pauzeren kan alleen in de app-bot; de server-bot reset je via GitHub (zie de resetknop)
    const nl = nowLine(s, d, u);
    $b("bot-hero").innerHTML = `<div class="bhero"><div><div class="k">Balans</div><div class="bbig">${usdt(e)}</div>
        <div class="s"><b class="${ret >= 0 ? "up" : "down"}">${sg(ret)}%</b> sinds ${new Date(s.start).toLocaleDateString("nl-BE", { day: "numeric", month: "short" })} · start 1.000 USDT</div></div></div>
      ${pos && !B.err ? "" : `<div class="bnow ${nl.c}"><span class="bnow-i">${nl.i}</span><div><div>${nl.t}</div>${nl.sub ? `<div class="s">${nl.sub}</div>` : ""}</div></div>`}`;
    // mini-balk bovenaan de Live-tab
    const mini = document.getElementById("bot-mini");
    if (mini) mini.innerHTML = `<span>🤖 Paper bot</span><span class="bm-st ${nl.c}">${pos ? `${pos.side} ${pos.lev}×` : nl.c === "w" ? (d && d.mode === "hold" && d.reg && !d.enter ? "wacht" : "geen positie") : "—"}</span>
      ${pos ? `<b class="${u >= 0 ? "up" : "down"}">${sg(u)} USDT</b>` : `<b class="${ret >= 0 ? "up" : "down"}">${sg(ret)}%</b>`}<span class="bm-go">›</span>`;
    boardRender(p, e, ret, pos, u, d);
    if (!B.open && !full) return;
    // open positie (live)
    if (pos && p) {
      const roe = (u / pos.margin) * 100, L = pos.side === "LONG", dStop = Math.abs(pos.sl / p - 1) * 100;
      const kv = (k, v, sub) => `<div><div class="k">${k}</div><div class="v">${v}</div>${sub ? `<div class="s">${sub}</div>` : ""}</div>`;
      $b("bot-pos").innerHTML = `<div class="bpos ${L ? "long" : "short"}"><div class="bpos-h"><div><div class="k">Open positie</div><b class="bpos-side ${L ? "up" : "down"}">${L ? "▲" : "▼"} ${pos.side} ${pos.lev}×</b></div>
        <div class="bpnl ${u >= 0 ? "up" : "down"}"><div>${sg(u)} USDT</div><div class="s">${sg(roe, 1)}% op de marge</div></div></div>
        <div class="bpos-g">${kv("Instap", fp(pos.entry), hm(pos.t))}${kv("Nu", fp(p), `${sg((p / pos.entry - 1) * 100 * (L ? 1 : -1), 2)}% in jouw richting`)}
        ${kv("Stop", `<span class="down">${fp(pos.sl)}</span>`, `${dStop.toFixed(1).replace(".", ",")}% weg · ${pos.mode === "hold" ? "schuift mee" : pos.trail ? "trailing" : pos.tp1Hit ? "break-even" : "ATR"}`)}
        ${kv("Liquidatie", fp(pos.liq), `${(Math.abs(pos.liq / p - 1) * 100).toFixed(0)}% weg`)}
        ${kv("Marge", usdt(pos.margin), pos.mPct != null ? `${(pos.mPct * 100).toFixed(0)}% van de balans` : `${pos.qty.toFixed(4).replace(".", ",")} BTC`)}
        ${kv("Funding", `<span class="${pos.fund >= 0 ? "" : "down"}">${sg(pos.fund)} USDT</span>`, `via ${VENUES[pos.venue || "bybit"]}`)}
        ${pos.tp1 != null ? kv("TP1 / TP2", `${fp(pos.tp1)} ${pos.tp1Hit ? "✓" : ""}`, `${fp(pos.tp2)} ${pos.tp2Hit ? "✓" : ""}`) : ""}</div>
        <div class="s bpos-f">Sinds ${hm(pos.t)} · sluit bij de stop of zodra de schakelaar van stand wisselt</div></div>`;
    } else if (s.order && p) {
      const o = s.order;
      $b("bot-pos").innerHTML = `<div class="bpos ${o.side === "LONG" ? "long" : "short"}"><div class="bpos-h"><b>⏳ Limietorder ${o.side} ${o.lev}×</b>
        <span class="muted">vervalt ${hm(o.exp)}</span></div><div class="bpos-g"><div>Limiet <b>${fp(o.lim)}</b></div><div>Nu <b>${fp(p)}</b> (${sg((o.lim / p - 1) * 100)}%)</div></div></div>`;
    } else $b("bot-pos").innerHTML = "";
    if (!full) return tilesLive(p);
    $b("bot-kpis").innerHTML = [
      ["Trades", String(st.n)],
      ["Winrate", st.n ? Math.round(st.wr) + "%" : "–"],
      ["Max daling", "−" + s.maxDD.toFixed(1).replace(".", ",") + "%", s.maxDD > 15 ? "down" : ""],
      ["Winst/verlies", st.pf == null ? "–" : st.pf === Infinity ? "∞" : st.pf.toFixed(2).replace(".", ","), st.pf != null && st.pf < 1 ? "down" : ""],
    ].map(([k, v, c]) => `<div><div class="k">${k}</div><div class="v ${c || ""}">${v}</div></div>`).join("");
    if (d && d.mode === "hold") {
      const main = $b("bot-main");
      if (!$b("bot-tt")) { main.innerHTML = `<div class="tile" id="bot-tt"></div><div class="tile" id="bot-nt"></div>`; B.ttKey = B.ntKey = null; }
      const L = swLive(p);
      if (L && B.ttKey !== `${L.closed.length}|${L.prev.t}`) { B.ttKey = `${L.closed.length}|${L.prev.t}`; $b("bot-tt").innerHTML = trendTile(L, d); }
      else if (!L) { B.ttKey = null; $b("bot-tt").innerHTML = `<div class="muted">${SWH}-kaarsen worden geladen…</div>`; }
      const nk = JSON.stringify([d.t, d.comp, d.enter, d.reg, pos && pos.side, Object.values(d.ag).map((a) => a.s)]);
      if (B.ntKey !== nk) {
        B.ntKey = nk; $b("bot-nt").innerHTML = netTile(d, pos);
        const svg = $b("bot-net"); if (svg && matchMedia("(prefers-reduced-motion: reduce)").matches) svg.pauseAnimations();
      }
      netSel(d);
      $b("bot-agsum").innerHTML = `<span>Alle redenen per agent</span>`;
    } else if (d) {
      const col = d.act === "LONG" ? "var(--pos)" : d.act === "SHORT" ? "var(--neg)" : "var(--muted)";
      $b("bot-main").innerHTML = `<div class="bmain"><div><div class="k">Hoofdagent · analyse ${hm(d.t)}</div><div class="bact" style="color:${col}">${ACT_TXT[d.act]}</div>
        <div class="s">${d.why}</div></div><div class="bscore"><div class="k">Totaalscore</div><div class="v" style="color:${col}">${d.comp > 0 ? "+" : ""}${d.comp}</div></div></div>
        <div class="bgauge">${bar(d.comp)}</div>
        <div class="bot-next">Volgende analyse om ${tm(B.next || Date.now())}</div>`;
      $b("bot-agsum").innerHTML = `<span>5 agents · totaal ${d.comp > 0 ? "+" : ""}${d.comp}</span>`; B.ttKey = B.ntKey = null;
    } else { $b("bot-main").innerHTML = `<div class="muted">${B.err || "Eerste analyse wordt geladen…"}</div>`; B.ttKey = B.ntKey = null; }
    if (d) $b("bot-agents").innerHTML = Object.keys(W).map((k) => { const a = d.ag[k]; return `<div class="bag"><div class="bag-h"><span>${NAMES[k]} <span class="muted">weegt ${Math.round(W[k] * 100)}%</span></span>
        <b class="${a.s > 0 ? "up" : a.s < 0 ? "down" : ""}">${a.s > 0 ? "+" : ""}${a.s}</b></div>${bar(a.s)}<div class="bag-r">${a.r.join(" · ")}</div></div>`; }).join("");
    $b("bot-trades").innerHTML = s.trades.length ? s.trades.slice(0, 12).map((t) =>
      `<div class="btr"><span class="${t.side === "LONG" ? "up" : "down"}">${t.side === "LONG" ? "▲" : "▼"} ${t.side} ${t.lev}×</span><span class="muted">${hm(t.t0)}</span>
       <span>${fp(t.entry)} → ${fp(t.exit)}</span><b class="${t.pnl >= 0 ? "up" : "down"}">${sg(t.pnl)} USDT</b><span class="muted btr-how">${t.how}</span></div>`).join("")
      : `<div class="muted bnone">Nog geen afgesloten trades.</div>`;
    $b("bot-log").innerHTML = s.log.slice(0, 12).map((l) => `<div><span class="muted">${hm(l.t)}</span> ${l.msg}</div>`).join("");
    $b("bot-pause").textContent = s.paused ? "▶ Hervatten" : "⏸ Pauze";
    drawEq();
    tilesLive(p);
  }
  function drawEq() {
    if (!window.Chart || !$b("bot-eq")) return;
    const E = B.st.eq, data = E.map(([t, e]) => ({ x: t, y: e }));
    const C = { line: css("--line"), muted: css("--muted"), accent: css("--accent") };
    const x0 = data.length ? data[0].x : Date.now(), x1 = data.length ? data[data.length - 1].x : x0;
    const xr = { min: x0, max: Math.max(x1, x0 + 24 * 36e5) }, short = xr.max - xr.min < 3 * 864e5;
    const xlab = (v) => short ? new Date(v).toLocaleTimeString("nl-BE", { hour: "2-digit", minute: "2-digit" }) : new Date(v).toLocaleDateString("nl-BE", { day: "numeric", month: "short" });
    if (B.chart) { B.chart.data.datasets[0].data = data; Object.assign(B.chart.options.scales.x, xr); B.chart.options.scales.x.ticks.callback = xlab; B.chart.options.scales.x.ticks.stepSize = short ? 6 * 36e5 : undefined; B.chart.update("none"); return; }
    B.chart = new Chart($b("bot-eq"), {
      type: "line", data: { datasets: [{ data, parsing: false, borderColor: C.accent, borderWidth: 1.5, pointRadius: 0, fill: { target: { value: START_BAL }, above: "rgba(34,197,94,.12)", below: "rgba(239,68,68,.12)" } }] },
      options: { animation: false, maintainAspectRatio: false, events: ["click", "mousemove", "mouseout"], interaction: { mode: "nearest", axis: "x", intersect: false },
        scales: { x: { type: "linear", ...xr, ticks: { color: C.muted, font: { size: 10 }, maxTicksLimit: 5, maxRotation: 0, stepSize: short ? 6 * 36e5 : undefined, callback: xlab }, grid: { color: C.line } },
          y: { position: "right", ticks: { color: C.muted, font: { size: 10 } }, grid: { color: C.line } } },
        plugins: { legend: { display: false }, annotation: { annotations: { base: { type: "line", yMin: START_BAL, yMax: START_BAL, borderColor: C.muted, borderWidth: 1, borderDash: [3, 3] } } },
          tooltip: { displayColors: false, callbacks: { title: (it) => hm(it[0].parsed.x), label: (it) => it.parsed.y.toFixed(2).replace(".", ",") + " USDT" } } } },
    });
  }
  function wireUI() {
    B.open = (() => { try { return localStorage.getItem("btc-paperbot-ui") === "1"; } catch (e) { return false; } })();
    $b("bot-more").hidden = !B.open; $b("bot-toggle").setAttribute("aria-expanded", String(B.open)); $b("bot").classList.toggle("open", B.open);
    $b("bot-toggle").addEventListener("click", () => setOpen(!B.open));
    const boardTap = (e) => { const t = e.target.closest(".bt"); if (t && t.dataset.go) goTo(t.dataset.go); else setOpen(!B.open); };
    $b("bot-board").addEventListener("click", boardTap);
    $b("bot-board").addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); boardTap(e); } });
    const pick = (e) => { const g = e.target.closest && e.target.closest("#bot-net .nn"); if (!g) return; B.nSel = B.nSel === g.dataset.k ? null : g.dataset.k; netSel(B.st.lastDec); };
    $b("bot-main").addEventListener("click", pick);
    $b("bot-main").addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target.closest("#bot-net .nn")) { e.preventDefault(); pick(e); } });
    $b("bot-pause").addEventListener("click", () => { B.st.paused = !B.st.paused; logE(Date.now(), B.st.paused ? "Gepauzeerd: geen nieuwe trades" : "Hervat"); save(); render(true); });
    $b("bot-reset").addEventListener("click", () => {
      if (B.remote) { // de status staat op de server: een reset hier zou bij de volgende ophaalbeurt gewoon terugkomen
        if (confirm("De bot draait op de server, dus resetten gebeurt daar.\n\nOp de GitHub-pagina die nu opent: tik op 'Run workflow', vink 'Bot resetten' aan en tik op de groene knop. Na ±1 minuut start de bot opnieuw met 1.000 USDT.\n\nLet op: staan de trend en de agents dan nog dezelfde kant op, dan opent hij meteen weer een trade (aan de dan geldende prijs).")) window.open("https://github.com/alicetin1905-ux/BTCTOPSANDBOTTOMS/actions/workflows/paperbot.yml", "_blank", "noopener");
        return;
      }
      if (!confirm("Bot resetten naar 1.000 USDT? Alle trades en de open positie worden gewist.")) return;
      B.st = fresh(); save(); B.chart?.destroy(); B.chart = null; cycle();
    });
  }

  window.BOTCORE = { B, fresh, processCandles, VENUES, TF }; // voor de server (server/run.js): dezelfde regels, elk half uur via GitHub Actions
  window.BOT = {
    start() {
      try { localStorage.removeItem("btc-paperbot-v1"); } catch (e) {} // oude versie (15m-regels)
      load();
      try { useRemote(JSON.parse(localStorage.getItem(RKEY)), true); } catch (e) {}
      wireUI(); render(true); liqWS(); cycle(); fetchRemote();
      setInterval(() => { if (document.visibilityState === "visible") fetchRemote(); }, 5 * 60e3);
      // telefoon/tab sliep: timers lopen niet → bij terugkomst meteen de gemiste kaarsen naspelen
      document.addEventListener("visibilitychange", () => { if (document.visibilityState !== "visible") return; fetchRemote(); if (B.next && (Date.now() > B.next || B.err)) setTimeout(cycle, 1500); });
      addEventListener("online", () => { if (B.err) setTimeout(cycle, 1500); });
    },
    onPrice,
    open(scroll) { setOpen(true, scroll); },
    redraw() { B.chart?.destroy(); B.chart = null; render(true); },
  };
})();
