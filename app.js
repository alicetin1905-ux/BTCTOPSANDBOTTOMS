/* BTC Cyclus — mobiele webapp. Leest data/*.json die update.py elke week aanmaakt. */
"use strict";

const DAY = 86400000;
const $ = (s) => document.querySelector(s);
const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const S = { summary: null, prices: [], events: [], log: [], priceByDay: new Map(), charts: {} };

/* ---------------------------------------------------------------- format */
const nf0 = new Intl.NumberFormat("nl-BE", { maximumFractionDigits: 0 });
const nf2 = new Intl.NumberFormat("nl-BE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dfShort = new Intl.DateTimeFormat("nl-BE", { day: "numeric", month: "short", year: "numeric" });
const nf01 = new Intl.NumberFormat("nl-BE", { maximumFractionDigits: 1 });
const usd = (p) => p == null ? "–" : "$" + (p >= 100 ? nf01.format(p) : nf2.format(p));
const usdK = (p) => p == null ? "–" : p >= 10000 ? "$" + new Intl.NumberFormat("nl-BE", { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(Math.round(p / 100) / 10) + "k"
  : p >= 100 ? "$" + nf0.format(p) : "$" + nf2.format(p);
const pct = (v) => v == null ? "–" : (v > 0 ? "+" : v < 0 ? "−" : "") + nf0.format(Math.abs(v) >= 10 ? Math.abs(v) : Math.round(Math.abs(v) * 10) / 10).replace(/^(\d)$/, "$1") + "%";
const pct1 = (v) => v == null ? "–" : (v > 0 ? "+" : v < 0 ? "−" : "") + nf2.format(Math.abs(v)).replace(/0$/, "") + "%";
const n1 = (v) => v == null ? "–" : new Intl.NumberFormat("nl-BE", { maximumFractionDigits: 1 }).format(v);
const dt = (iso) => iso ? dfShort.format(new Date(iso + "T12:00:00Z")) : "–";
const ms = (iso) => Date.parse(iso + "T00:00:00Z");
const daysBetween = (a, b) => Math.round((ms(b) - ms(a)) / DAY);
const cls = (v) => v == null ? "" : v >= 0 ? "up" : "down";
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
function rpAt(day) { // realized price op dagnummer (of de dagen ervoor)
  for (let k = 0; k < 6; k++) if (S.rpByDay.has(day - k)) return S.rpByDay.get(day - k);
  return null;
}
function priceAt(iso) {
  let d = Math.round(ms(iso) / DAY);
  for (let k = 0; k < 5; k++) if (S.priceByDay.has(d - k)) return S.priceByDay.get(d - k);
  return null;
}

/* ---------------------------------------------------------------- load */
async function getJSON(path) {
  const r = await fetch(path + "?t=" + Date.now(), { cache: "no-store" });
  if (!r.ok) throw new Error(path + " " + r.status);
  return r.json();
}
async function load() {
  const [summary, prices, events, log, weekly, onchain, sentiment] = await Promise.all([
    getJSON("data/summary.json"), getJSON("data/prices.json"),
    getJSON("data/events_enriched.json"), getJSON("data/log.json").catch(() => []),
    getJSON("data/weekly.json").catch(() => null), getJSON("data/onchain.json").catch(() => []), getJSON("data/sentiment.json").catch(() => ({ fng: [] })),
  ]);
  Object.assign(S, { summary, prices, events, log, weekly, onchain, sentiment });
  S.rpByDay = new Map(onchain.map(([d, rp]) => [d, rp]));
  for (const [d, p] of prices) S.priceByDay.set(d, p);
}

/* ---------------------------------------------------------------- NU */
const PHASE_COLOR = { expansie: "--exp", "top-zone": "--top", bear: "--bear", accumulatie: "--bot", "pre-halving": "--prez" };

function renderNow() {
  const s = S.summary, n = s.now;
  const gen = new Date(s.generated);
  $("#updated").innerHTML = `data t/m ${dt(s.last_date)}<br>update ${gen.toLocaleDateString("nl-BE")} ${gen.toLocaleTimeString("nl-BE", { hour: "2-digit", minute: "2-digit" })}`;
  setPrice(S.wsAt && Date.now() - S.wsAt < 15000 ? S.wsPrice : n.price);
  setChg(n.change_7d, "7d");
  $("#phase").innerHTML = `<i style="background:var(${PHASE_COLOR[n.phase] || "--neu"})"></i>${esc(n.phase_text)}`;

  const next = s.halvings.find((h) => h.estimated);
  const bottom = n.last_bottom;
  const stats = [
    ["Dagen sinds halving", nf0.format(n.days_since_halving), `Halving 4 · ${dt(n.last_halving)}`],
    ["Volgende halving", n.days_to_next_halving != null ? nf0.format(n.days_to_next_halving) + " d" : "–", next ? `~${dt(next.date)} · blok ${nf0.format(next.block)}` : ""],
    ["All-time high", usd(n.ath.price), `${dt(n.ath.date)} · ${nf0.format(n.days_since_ath)} d geleden${n.ath.source ? " · Bybit .P" : ""}`],
    ["Daling vanaf ATH", "−" + nf2.format(n.drawdown_from_ath).replace(/0$/, "") + "%", "", "neg"],
    [bottom && !bottom.confirmed ? "Laagste sinds top (voorlopig)" : "Laatste cyclusbodem", bottom ? usd(bottom.price) : "–",
      bottom ? `${dt(bottom.date)} · ${pct(n.gain_from_last_bottom)} sindsdien${bottom.source ? " · Bybit .P" : ""}` : ""],
    ["Blokhoogte", n.block_height ? nf0.format(n.block_height) : "–", next && next.blocks_remaining ? `${nf0.format(next.blocks_remaining)} blokken te gaan` : ""],
    ["Absolute ATL", usd(s.atl.price), dt(s.atl.date) + " (eerste data)", "", "wide"],
  ];
  $("#stats").innerHTML = stats.map(([k, v, sub, c, w]) =>
    `<div class="stat ${w || ""}"><div class="k">${k}</div><div class="v ${c || ""}">${v}</div><div class="s">${sub}</div></div>`).join("");

  // vergelijkingstabel
  const rows = s.cycles.map((c) => {
    const cur = c.cycle === s.halvings.filter((h) => !h.estimated).length;
    const prov = c.bottom_confirmed === false ? ' class="prov"' : "";
    return `<tr class="${cur ? "cur" : ""}"><td>${c.cycle}${cur ? " (nu)" : ""}<br><span class="muted" style="font-size:11px">${c.halving.slice(0, 4)}</span></td>
      <td>${c.days_halving_to_top ?? "–"}</td><td>${usdK(c.top_price)}</td>
      <td${prov}>${c.days_top_to_bottom ?? "–"}</td><td${prov}>${c.days_halving_to_bottom ?? "–"}</td>
      <td${prov}>${usdK(c.bottom_price)}</td><td${prov}>${c.drawdown != null ? "−" + Math.round(c.drawdown) + "%" : "–"}</td></tr>`;
  }).join("");
  $("#cmp").innerHTML = `<thead><tr><th>Cyclus</th><th>Halving→<br>top (d)</th><th>Top</th><th>Top→<br>bodem (d)</th><th>Halving→<br>bodem (d)</th><th>Bodem</th><th>Daling</th></tr></thead><tbody>${rows}</tbody>`;

  drawClock();
  renderIndicators();
  renderFromTopInfo();
  renderFng();
  renderRsi();
}

function setChg(v, label) {
  const el = $("#chg7");
  el.textContent = `${label} ${pct1(v)}`;
  el.className = "chg " + (v >= 0 ? "up" : "down");
}

function drawClock() {
  const s = S.summary, n = s.now, L = n.cycle_length_est;
  const tr = n.hist_days_halving_to_top || [372, 547], br = n.hist_days_halving_to_bottom || [778, 925];
  const cx = 150, cy = 150, R = 112;
  const pt = (d, r) => { const a = (d / L) * 2 * Math.PI - Math.PI / 2; return [cx + r * Math.cos(a), cy + r * Math.sin(a)]; };
  const arc = (d0, d1, r, color, w) => {
    const [x0, y0] = pt(d0, r), [x1, y1] = pt(d1, r), large = (d1 - d0) / L > 0.5 ? 1 : 0;
    return `<path d="M${x0} ${y0} A${r} ${r} 0 ${large} 1 ${x1} ${y1}" fill="none" stroke="${color}" stroke-width="${w}" />`;
  };
  const pre0 = L - s.window_days;
  const segs = [[0, tr[0], css("--exp")], [tr[0], tr[1], css("--top")], [tr[1], br[0], css("--bear")],
    [br[0], br[1], css("--bot")], [br[1], pre0, css("--line")], [pre0, L, css("--prez")]];
  let g = `<circle cx="${cx}" cy="${cy}" r="${R}" fill="none" stroke="${css("--card2")}" stroke-width="22"/>`;
  for (const [a, b, c] of segs) if (b > a) g += arc(a, Math.min(b, L), R, c, 22);
  // jaartikken
  for (let y = 1; y <= 3; y++) {
    const [x0, y0] = pt(y * 365, R - 14), [x1, y1] = pt(y * 365, R + 14), [tx, ty] = pt(y * 365, R + 26);
    g += `<line x1="${x0}" y1="${y0}" x2="${x1}" y2="${y1}" stroke="${css("--bg")}" stroke-width="2"/>`;
    g += `<text x="${tx}" y="${ty + 4}" font-size="10" text-anchor="middle" opacity=".6">jaar ${y}</text>`;
  }
  // historische toppen (▲) en bodems (▼) van vorige cycli
  for (const c of s.cycles.slice(0, -1)) {
    if (c.days_halving_to_top) { const [x, y] = pt(c.days_halving_to_top, R - 19); g += `<circle cx="${x}" cy="${y}" r="2.6" fill="${css("--ath")}"/>`; }
    if (c.days_halving_to_bottom) { const [x, y] = pt(c.days_halving_to_bottom, R - 19); g += `<circle cx="${x}" cy="${y}" r="2.6" fill="${css("--atl")}"/>`; }
  }
  // huidige cyclus top
  const cur = s.cycles[s.cycles.length - 1];
  if (cur && cur.days_halving_to_top) { const [x, y] = pt(cur.days_halving_to_top, R); g += `<circle cx="${x}" cy="${y}" r="5" fill="${css("--ath")}" stroke="${css("--card")}" stroke-width="2"/>`; }
  // naald + positie vandaag
  const [nx0, ny0] = pt(n.days_since_halving, R - 36), [nx, ny] = pt(n.days_since_halving, R - 14), [px, py] = pt(n.days_since_halving, R);
  g += `<line x1="${nx0}" y1="${ny0}" x2="${nx}" y2="${ny}" stroke="${css("--accent")}" stroke-width="3" stroke-linecap="round"/>`;
  g += `<circle cx="${px}" cy="${py}" r="9" fill="${css("--accent")}" stroke="${css("--card")}" stroke-width="3"/>`;
  // halving markering bovenaan
  g += `<line x1="${cx}" y1="${cy - R - 14}" x2="${cx}" y2="${cy - R + 14}" stroke="${css("--halving")}" stroke-width="3"/>`;
  g += `<text x="${cx}" y="16" font-size="11" text-anchor="middle" font-weight="700" fill="${css("--halving")}" style="fill:${css("--halving")}">⛏ HALVING</text>`;
  g += `<text x="${cx}" y="${cy - 14}" font-size="12" text-anchor="middle" opacity=".7">dag</text>`;
  g += `<text x="${cx}" y="${cy + 12}" font-size="30" font-weight="800" text-anchor="middle">${nf0.format(n.days_since_halving)}</text>`;
  g += `<text x="${cx}" y="${cy + 27}" font-size="11" text-anchor="middle" opacity=".7">van ~${nf0.format(L)} · ${nf0.format(n.cycle_progress)}%</text>`;
  $("#clock").innerHTML = g;
  $("#clock-cap").textContent = `Halving 4 (${dt(n.last_halving)}) → halving 5 (~${dt(n.next_halving_est)})`;
}

// Live prijs: Bybit BTCUSDT.P (perpetual), met CoinGecko als reserve. Ververst elke 15 s zolang de app open staat.
async function fetchLive() {
  try {
    const r = await fetch("https://api.bybit.com/v5/market/tickers?category=linear&symbol=BTCUSDT", { cache: "no-store" });
    const t = (await r.json()).result.list[0];
    return { src: "Bybit .P", p: +t.lastPrice, ch: +t.price24hPcnt * 100, hi: +t.highPrice24h, lo: +t.lowPrice24h, vol: +t.volume24h };
  } catch (e) {
    const r = await fetch("https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd&include_24hr_change=true", { cache: "no-store" });
    const j = (await r.json()).bitcoin;
    return { src: "CoinGecko", p: j.usd, ch: j.usd_24h_change };
  }
}
let lastChartRefresh = 0;
async function livePrice() {
  let L;
  try { L = await fetchLive(); } catch (e) { return; } // offline: dataprijs blijft staan
  if (!L || !isFinite(L.p)) return;
  S.summary.now.price = L.p; updateNowDerived(); renderNow();
  $("#live-badge").textContent = "live · " + L.src; $("#live-badge").classList.add("live");
  if (isFinite(L.ch)) setChg(L.ch, "24u");
  $("#live-sub").innerHTML = L.hi
    ? `BTCUSDT.P · 24u hoog <b>${usd(L.hi)}</b> · laag <b>${usd(L.lo)}</b> · vol. ${nf0.format(L.vol)} BTC`
    : `BTC/USD via ${L.src}`;
  if (L.lo && applyLiveLow(L.lo)) return; // nieuwe cyclus-low: alles is al opnieuw getekend
  if (S.weeks) {
    const w = S.weeks[S.weeks.length - 1];
    w.c = L.p; w.h = Math.max(w.h, L.p); w.l = Math.min(w.l, L.p);
    liveDay(S.days, L.p);
    if (Date.now() - lastChartRefresh > 120000) { lastChartRefresh = Date.now(); addMAs(S.weeks); if (S.days) addMAs(S.days); buildWeekly(); }
    else renderWkStats();
  }
}
// Top en bodem van de huidige cyclus bijwerken met Bybit BTCUSDT.P-waarden (intraday) en alles wat ervan afhangt herberekenen.
const r1 = (v) => Math.round(v * 10) / 10;
function applyCycle(upd) {
  const s = S.summary, b = s.cycle_bottoms[s.cycle_bottoms.length - 1];
  if (!b) return false;
  const top = s.aths.find((a) => a.date === b.after_top);
  if (!top) return false;
  const src = "Bybit BTCUSDT.P (intraday)";
  let changed = false;
  if (upd.ath && upd.ath > top.price + 0.05) {
    Object.assign(top, { price: r1(upd.ath), date: upd.athDate, source: src });
    b.after_top = top.date; changed = true;
  }
  if (upd.low && !b.confirmed && upd.low < b.price - 0.05) {
    Object.assign(b, { price: r1(upd.low), date: upd.lowDate, source: src }); changed = true;
  }
  if (!changed) return false;
  b.days_from_top = daysBetween(top.date, b.date);
  b.drawdown = r1((1 - b.price / top.price) * 100);
  Object.assign(top, { low: b.price, low_date: b.date, max_drawdown: b.drawdown });
  const c = s.cycles[s.cycles.length - 1];
  Object.assign(c, { top_date: top.date, top_price: top.price, days_halving_to_top: daysBetween(c.halving, top.date),
    gain_halving_to_top: r1((top.price / c.halving_price - 1) * 100), bottom_date: b.date, bottom_price: b.price,
    days_top_to_bottom: b.days_from_top, days_halving_to_bottom: daysBetween(c.halving, b.date), drawdown: b.drawdown });
  const n = s.now;
  n.last_bottom = b;
  n.days_since_last_bottom = Math.max(0, daysBetween(b.date, s.last_date));
  if (top.price >= n.ath.price) { n.ath = top; n.days_since_ath = daysBetween(top.date, s.last_date); }
  updateNowDerived();
  for (const h of s.halvings) {
    const inWin = (d) => Math.abs(daysBetween(h.date, d)) <= s.window_days;
    if (h.window_low && inWin(b.date) && b.price < h.window_low.price) h.window_low = { date: b.date, price: b.price };
    if (h.window_high && inWin(top.date) && top.price > h.window_high.price) h.window_high = { date: top.date, price: top.price };
  }
  S.weeks = null; // weekkaarsen opnieuw opbouwen
  renderNow(); buildWeekly(); renderHalvingCards(); renderTimeline();
  if (S.charts.main) buildMain();
  return true;
}
function updateNowDerived() {
  const n = S.summary.now;
  n.drawdown_from_ath = r1((1 - n.price / n.ath.price) * 100);
  if (n.last_bottom) n.gain_from_last_bottom = r1((n.price / n.last_bottom.price - 1) * 100);
}
const applyLiveLow = (lo) => applyCycle({ low: lo, lowDate: new Date().toISOString().slice(0, 10) });

// Bij het openen: top en bodem uit de Bybit .P-dagkaarsen (vangt ook wat de weekupdate miste; GitHub kan Bybit niet bereiken).
async function syncBybit() {
  try {
    const s = S.summary, b = s.cycle_bottoms[s.cycle_bottoms.length - 1];
    if (!b || b.confirmed) return;
    const start = ms(b.after_top) - 60 * DAY;
    const r = await fetch(`https://api.bybit.com/v5/market/kline?category=linear&symbol=BTCUSDT&interval=D&start=${start}&limit=1000`, { cache: "no-store" });
    const rows = (await r.json()).result.list;
    if (!rows || !rows.length) return;
    const day = (x) => new Date(+x[0]).toISOString().slice(0, 10);
    const byDay = new Map(rows.map((x) => [day(x), x]));
    S.bybitDays = new Map(rows.map((x) => [Math.round(+x[0] / DAY), [+x[1], +x[2], +x[3], +x[4]]]));
    let evUpd = false;
    for (const e of S.events) { const x = byDay.get(e.date); if (x && (!e.day || e.day.src !== "Bybit .P" || e.date === s.last_date)) { e.day = { high: r1(+x[2]), low: r1(+x[3]), src: "Bybit .P" }; evUpd = true; } }
    if (evUpd) renderTimeline(S.tlFilter);
    const hi = rows.reduce((a, x) => (+x[2] > +a[2] ? x : a));
    const after = rows.filter((x) => +x[0] > +hi[0]);
    const lo = after.length ? after.reduce((a, x) => (+x[3] < +a[3] ? x : a)) : null;
    if (!applyCycle({ ath: +hi[2], athDate: day(hi), low: lo ? +lo[3] : null, lowDate: lo ? day(lo) : null })) { S.weeks = null; buildWeekly(); }
  } catch (e) { /* Bybit onbereikbaar: bewaarde waarden blijven */ }
}
function startLive() {
  syncBybit();
  startWS();
  syncFng();
  livePrice();
  if (window.BOT) BOT.start();
  setInterval(() => { if (document.visibilityState === "visible") livePrice(); }, 15000);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") livePrice(); });
}

/* ---------------------------------------------------------------- FLIPKLOK (live prijs) */
const nfPrice = new Intl.NumberFormat("nl-BE", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
function setPrice(p) {
  if (p == null || !isFinite(p)) return;
  const el = $("#price"), str = nfPrice.format(p), mask = (x) => x.replace(/\d/g, "0");
  if (!el._cells || mask(el._str) !== mask(str)) { // (opnieuw) opbouwen als het aantal cijfers verandert
    const decAt = str.indexOf(",");
    el.innerHTML = `<span class="cur">$</span>` + [...str].map((ch, i) => /\d/.test(ch)
      ? `<span class="fd${decAt >= 0 && i > decAt ? " dec" : ""}"><span class="t"><b>${ch}</b></span><span class="b"><b>${ch}</b></span><span class="ft"><b>${ch}</b></span><span class="fb"><b>${ch}</b></span></span>`
      : `<span class="sep">${ch}</span>`).join("");
    el._cells = [...el.children].slice(1); el._str = str; el._p = p;
    el.setAttribute("aria-label", "Bitcoin $" + str);
    return;
  }
  if (str === el._str) return;
  el.classList.toggle("up", p > el._p); el.classList.toggle("down", p < el._p);
  [...str].forEach((ch, i) => {
    const old = el._str[i];
    if (ch === old || !/\d/.test(ch)) return;
    const c = el._cells[i], [t, b, ft, fb] = c.children;
    t.firstChild.textContent = ch; b.firstChild.textContent = old; ft.firstChild.textContent = old; fb.firstChild.textContent = ch;
    c.classList.remove("go"); void c.offsetWidth; c.classList.add("go");
    clearTimeout(c._t); c._t = setTimeout(() => { b.firstChild.textContent = ch; c.classList.remove("go"); }, 540);
  });
  el._str = str; el._p = p;
  el.setAttribute("aria-label", "Bitcoin $" + str);
}
// Realtime prijs via de publieke Bybit-websocket (BTCUSDT.P). Maximaal ~1,4× per seconde getoond zodat de flip zichtbaar blijft.
function startWS() {
  if (!("WebSocket" in window)) return;
  let ws, ping, pending = null, lastShow = 0, timer = null, retry = 2000;
  const show = () => { timer = null; lastShow = Date.now(); if (pending != null) setPrice(pending); };
  const open = () => {
    try { ws = new WebSocket("wss://stream.bybit.com/v5/public/linear"); } catch (e) { return; }
    ws.onopen = () => {
      retry = 2000;
      ws.send(JSON.stringify({ op: "subscribe", args: ["tickers.BTCUSDT"] }));
      ping = setInterval(() => ws.readyState === 1 && ws.send('{"op":"ping"}'), 20000);
    };
    ws.onmessage = (e) => {
      let m; try { m = JSON.parse(e.data); } catch (x) { return; }
      const p = m.data && +m.data.lastPrice;
      if (!p) return;
      S.wsPrice = p; S.wsAt = Date.now(); pending = p;
      if (window.BOT) BOT.onPrice(p);
      $("#pulse").classList.add("on");
      if (document.visibilityState !== "visible") return;
      const wait = 700 - (Date.now() - lastShow);
      if (wait <= 0) show(); else if (!timer) timer = setTimeout(show, wait);
    };
    ws.onclose = () => { clearInterval(ping); $("#pulse").classList.remove("on"); setTimeout(open, retry); retry = Math.min(retry * 2, 60000); };
    ws.onerror = () => { try { ws.close(); } catch (e) {} };
  };
  open();
}

/* ---------------------------------------------------------------- WEEKGRAFIEK */
const WK_RANGES = { "6m": 26, "1j": 52, "2j": 104, "4j": 208, alles: 0 };
const DY_RANGES = { "1m": 30, "3m": 91, "6m": 182, "1j": 365, "2j": 730 };
S.wkTF = "w"; S.wkR = { w: "2j", d: "3m" };
const isDay = () => S.wkTF === "d";
const curCandles = () => (isDay() ? S.days : S.weeks);
function wkChips() {
  const R = isDay() ? DY_RANGES : WK_RANGES, cur = S.wkR[S.wkTF];
  $("#wk-ranges").innerHTML = Object.keys(R).map((k) => `<button data-r="${k}"${k === cur ? ' class="on"' : ""}>${k === "alles" ? "Alles" : k}</button>`).join("");
  document.querySelectorAll("#wk-tf button").forEach((b) => b.classList.toggle("on", b.dataset.tf === S.wkTF));
  document.querySelectorAll(".wk-u").forEach((x, i) => (x.textContent = (i ? "200" : "50") + (isDay() ? "D" : "W")));
}
// dagkaarsen: Bitstamp (vóór 2020) + Bybit .P uit data/ohlc_daily.json, aangevuld met verse Bybit-dagkaarsen en de live prijs
let daysLoading = null;
function loadDays() {
  return daysLoading || (daysLoading = (async () => {
    const m = new Map(), put = (d, o, h, l, c, src) => m.set(Math.round(ms(d) / DAY), { o, h, l, c, src });
    try { const raw = await getJSON("data/ohlc_daily.json"); for (const r of raw.bitstamp || []) put(...r, "s"); for (const r of raw.bybit || []) put(...r, "b"); } catch (e) {}
    try {
      const r = await fetch("https://api.bybit.com/v5/market/kline?category=linear&symbol=BTCUSDT&interval=D&limit=200", { cache: "no-store" });
      for (const x of (await r.json()).result.list || []) m.set(Math.round(+x[0] / DAY), { o: +x[1], h: +x[2], l: +x[3], c: +x[4], src: "b" });
    } catch (e) {}
    if (!m.size) { daysLoading = null; throw new Error("geen dagdata"); }
    const out = [...m.entries()].sort((a, b) => a[0] - b[0]).map(([ws, v]) => ({ ws, ...v }));
    liveDay(out, S.summary.now.price);
    const lastDay = S.prices[S.prices.length - 1][0];
    for (const w of out) w.rp = rpAt(Math.min(w.ws, lastDay + 1));
    addMAs(out);
    return (S.days = out);
  })());
}
function liveDay(D, p) { // lopende dag met de live prijs (nieuwe UTC-dag → nieuwe kaars)
  if (!D || !D.length || !p) return;
  const today = Math.floor(Date.now() / DAY), last = D[D.length - 1];
  if (today > last.ws) D.push({ ws: today, o: last.c, h: Math.max(last.c, p), l: Math.min(last.c, p), c: p, src: "b", rp: last.rp });
  else if (today === last.ws) { last.c = p; last.h = Math.max(last.h, p); last.l = Math.min(last.l, p); }
}
const wkLayers = { ma50: true, ma200: true, rp: true, lvl: true, ev: true };

function weeklyCandles() {
  let out = [];
  if (S.weekly && S.weekly.length) out = S.weekly.map(([ws, o, h, l, c, src]) => ({ ws, o, h, l, c, src }));
  else { // reserve: weekkaarsen uit gemiddelde dagprijzen
    let cur = null;
    for (const [d, p] of S.prices) {
      const ws = d - ((d + 3) % 7); // maandag (1-1-1970 was een donderdag)
      if (!cur || cur.ws !== ws) { const o = cur ? cur.c : p; cur = { ws, o, h: Math.max(o, p), l: Math.min(o, p), c: p, src: "a" }; out.push(cur); }
      else { cur.h = Math.max(cur.h, p); cur.l = Math.min(cur.l, p); cur.c = p; }
    }
  }
  if (S.bybitDays && S.bybitDays.size) { // verse Bybit .P-dagkaarsen uit de app (GitHub kan Bybit niet bereiken)
    const days = [...S.bybitDays.keys()].sort((a, b) => a - b), r = (days[0] + 3) % 7;
    for (let ws = r ? days[0] + 7 - r : days[0]; ws <= days[days.length - 1]; ws += 7) {
      const ds = []; for (let k = 0; k < 7; k++) if (S.bybitDays.has(ws + k)) ds.push(S.bybitDays.get(ws + k));
      if (!ds.length) continue;
      const w = { ws, o: ds[0][0], h: Math.max(...ds.map((x) => x[1])), l: Math.min(...ds.map((x) => x[2])), c: ds[ds.length - 1][3], src: "b" };
      const i = out.findIndex((x) => x.ws === ws);
      if (i >= 0) out[i] = w; else if (ws > out[out.length - 1].ws) out.push(w);
    }
  }
  const lastDay = S.prices[S.prices.length - 1][0];
  for (const w of out) w.rp = rpAt(Math.min(w.ws + 6, lastDay + 1));
  const b = S.summary.cycle_bottoms[S.summary.cycle_bottoms.length - 1];
  const live = S.summary.now.price, lw = out[out.length - 1]; // lopende week: live prijs als slot
  if (live) { lw.c = live; lw.h = Math.max(lw.h, live); lw.l = Math.min(lw.l, live); }
  const weekOf = (iso) => { const d = Math.round(ms(iso) / DAY); return out.find((x) => x.ws === d - ((d + 3) % 7)); };
  if (b && b.source) { const w = weekOf(b.date); if (w) w.l = Math.min(w.l, b.price); } // lont tot de echte Bybit-low
  const t = b && S.summary.aths.find((a) => a.date === b.after_top);
  if (t && t.source) { const w = weekOf(t.date); if (w) w.h = Math.max(w.h, t.price); } // lont tot de echte Bybit-top
  addMAs(out);
  return out;
}
function addMAs(W) {
  for (const k of [50, 200]) {
    let sum = 0;
    W.forEach((w, i) => { sum += w.c; if (i >= k) sum -= W[i - k].c; w["ma" + k] = i + 1 >= k ? sum / k : null; });
  }
}
function wkTicks(axis) {
  const a = new Date(axis.min), b = new Date(axis.max), out = [];
  if (axis.max - axis.min < 50 * DAY) { // korte periode: elke maandag
    for (let d = Math.ceil(axis.min / DAY); d * DAY <= axis.max; d++) if ((d + 3) % 7 === 0) out.push({ value: d * DAY });
    axis.ticks = out; return;
  }
  const months = (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + b.getUTCMonth() - a.getUTCMonth();
  const step = months <= 8 ? 1 : months <= 15 ? 2 : months <= 40 ? 3 : months <= 150 ? 12 : 24;
  for (let y = a.getUTCFullYear(); y <= b.getUTCFullYear(); y++) for (let m = 0; m < 12; m++) {
    if (step >= 12 ? (m !== 0 || y % (step / 12) !== 0) : m % step !== 0) continue;
    const v = Date.UTC(y, m, 1); if (v >= axis.min && v <= axis.max) out.push({ value: v });
  }
  axis.ticks = out;
}
const wkTickLabel = (v) => { const d = new Date(v);
  if (d.getUTCDate() !== 1) return d.toLocaleDateString("nl-BE", { day: "numeric", month: "short", timeZone: "UTC" }).replace(".", "");
  return d.getUTCMonth() === 0 ? String(d.getUTCFullYear()) : d.toLocaleDateString("nl-BE", { month: "short", timeZone: "UTC" }).replace(".", ""); };
const wkDate = (w) => new Date(w.ws * DAY).toISOString().slice(0, 10);

function buildWeekly() {
  if (!S.weeks) S.weeks = weeklyCandles();
  if (!$("#wk-ranges").children.length) wkChips();
  const D = isDay();
  if (D && !S.days) { $("#wk-info").textContent = "Dagkaarsen worden geladen…"; loadDays().then(() => isDay() && buildWeekly()).catch(() => { $("#wk-info").textContent = "Dagkaarsen konden niet geladen worden."; }); renderRsi(); return; }
  const W = curCandles(), s = S.summary, r = S.wkR[S.wkTF];
  const n = (D ? DY_RANGES : WK_RANGES)[r], vis = n ? W.slice(-n) : W;
  const C = { pos: css("--pos"), neg: css("--neg"), neu: css("--neu"), ath: css("--ath"), atl: css("--atl"), hal: css("--halving"),
    ma50: css("--ma50"), ma200: css("--ma200"), rp: css("--rp"), muted: css("--muted"), line: css("--line"), text: css("--text"), card: css("--card"), accent: css("--accent") };
  const X = (w) => (w.ws + (D ? 0.5 : 3.5)) * DAY;
  const span = X(vis[vis.length - 1]) - X(vis[0]);
  const xMin = X(vis[0]) - (D ? 1 : 5) * DAY, xMax = X(vis[vis.length - 1]) + Math.max((D ? 1.5 : 9) * DAY, span * 0.03);
  const logY = D ? false : vis.length > 120;

  // y-bereik: kaarsen + zichtbare gemiddelden
  let lo = Infinity, hi = 0;
  for (const w of vis) {
    lo = Math.min(lo, w.l); hi = Math.max(hi, w.h);
    for (const k of ["ma50", "ma200", "rp"]) if (wkLayers[k] && w[k]) { lo = Math.min(lo, w[k]); hi = Math.max(hi, w[k]); }
  }
  const yMin = logY ? lo / 1.5 : Math.max(0, lo - (hi - lo) * 0.12), yMax = logY ? hi * 1.6 : hi + (hi - lo) * 0.1;

  const data = (key) => vis.filter((w) => w[key]).map((w) => ({ x: X(w), y: w[key] }));
  const datasets = [
    { type: "bar", label: "wick", data: vis.map((w) => ({ x: X(w), y: [w.l, w.h] })), backgroundColor: vis.map((w) => (w.c >= w.o ? C.pos : C.neg)),
      barThickness: 1, grouped: false, order: 3 },
    { type: "bar", label: "week", data: vis.map((w) => ({ x: X(w), y: [Math.min(w.o, w.c), Math.max(w.o, w.c)], w })),
      backgroundColor: vis.map((w) => (w.c >= w.o ? C.pos : C.neg)), barPercentage: 0.78, categoryPercentage: 1, minBarLength: 1.5, grouped: false, order: 2 },
    { type: "line", label: "50-gem.", data: data("ma50"), parsing: false, borderColor: C.ma50, borderWidth: 1.6, pointRadius: 0, hidden: !wkLayers.ma50, order: 1 },
    { type: "line", label: "200-gem.", data: data("ma200"), parsing: false, borderColor: C.ma200, borderWidth: 1.8, pointRadius: 0, hidden: !wkLayers.ma200, order: 1 },
    { type: "line", label: "Realized price", data: data("rp"), parsing: false, borderColor: C.rp, borderWidth: 1.6, borderDash: [6, 3], pointRadius: 0, hidden: !wkLayers.rp, order: 1 },
  ];

  const ann = {};
  const inX = (iso) => ms(iso) >= xMin && ms(iso) <= xMax;
  const last = vis[vis.length - 1];
  ann.now = { type: "line", yMin: last.c, yMax: last.c, borderColor: C.accent, borderWidth: 1, borderDash: [3, 3] };
  // prijslabel op de y-as (zoals bij beursgrafieken), buiten het tekengebied
  ann.nowLbl = { type: "label", xValue: xMax, yValue: last.c, position: { x: "start", y: "center" }, xAdjust: 1, content: usdK(last.c),
    backgroundColor: C.accent, color: "#fff", font: { size: 10, weight: "bold" }, padding: { x: 4, y: 2 }, borderRadius: 4 };
  if (wkLayers.lvl) {
    const ath = s.now.ath;
    if (ath.price <= yMax && ath.price >= yMin) ann.ath = { type: "line", yMin: ath.price, yMax: ath.price, borderColor: C.ath, borderWidth: 1, borderDash: [5, 4],
      label: { display: true, content: "ATH " + usdK(ath.price), position: "start", backgroundColor: "transparent", color: C.ath, font: { size: 10, weight: "bold" }, yAdjust: -8, padding: 0 } };
    s.aths.filter((a) => a.kind !== "secondary" && inX(a.date)).forEach((a, i) => {
      ann["ap" + i] = { type: "point", xValue: ms(a.date), yValue: a.price * (logY ? 1.18 : 1) + (logY ? 0 : (yMax - yMin) * 0.035), pointStyle: "triangle", radius: 5, backgroundColor: C.ath, borderWidth: 0 };
    });
    s.aths.filter((a) => a.kind === "secondary" && inX(a.date)).forEach((a, i) => {
      ann["as" + i] = { type: "point", xValue: ms(a.date), yValue: a.price * (logY ? 1.15 : 1) + (logY ? 0 : (yMax - yMin) * 0.03), pointStyle: "triangle", radius: 3.5, backgroundColor: C.ath, borderWidth: 0 };
    });
    s.cycle_bottoms.filter((b) => inX(b.date)).forEach((b, i) => {
      const nearEnd = ms(b.date) > xMax - (xMax - xMin) * 0.12;
      ann["b" + i] = { type: "label", xValue: ms(b.date), yValue: b.price, yAdjust: 14, xAdjust: nearEnd ? -30 : 0, content: "▼ " + usdK(b.price) + (b.confirmed ? "" : "?"), color: C.atl, font: { size: 10, weight: "bold" } };
    });
    s.halvings.forEach((h) => {
      if (inX(h.date)) ann["h" + h.n] = { type: "line", xMin: ms(h.date), xMax: ms(h.date), borderColor: C.hal, borderWidth: 1.5, borderDash: h.estimated ? [4, 3] : [],
        label: { display: true, content: "H" + h.n, position: "end", backgroundColor: C.hal, color: "#fff", font: { size: 9, weight: "bold" }, padding: 2, borderRadius: 3 } };
      const pre = h.points.before.date;
      if (h.estimated && inX(pre)) ann["pre" + h.n] = { type: "line", xMin: ms(pre), xMax: ms(pre), borderColor: C.hal, borderWidth: 1, borderDash: [2, 3],
        label: { display: true, content: "−500d H" + h.n, position: "end", xAdjust: -22, backgroundColor: "transparent", color: C.hal, font: { size: 9, weight: "bold" }, padding: 0 } };
    });
  }
  if (wkLayers.ev) S.events.filter((e) => e.price && inX(e.date)).forEach((e, i) => {
    ann["e" + i] = { type: "point", xValue: ms(e.date), yValue: (c) => c.chart.scales.y.min, yAdjust: -6, radius: 4.5, borderWidth: 1.5, borderColor: C.card,
      backgroundColor: ({ pos: C.pos, neg: C.neg }[e.type] || C.neu), click: () => { showWkEvent(e); return true; } };
  });

  S.charts.weekly?.destroy();
  S.charts.weekly = new Chart($("#weekly"), {
    data: { datasets },
    options: {
      animation: false, maintainAspectRatio: false, responsive: true,
      interaction: { mode: "nearest", axis: "x", intersect: false },
      layout: { padding: { top: 6, right: 2 } },
      scales: {
        x: { type: "linear", offset: false, min: xMin, max: xMax, afterBuildTicks: wkTicks, ticks: { callback: wkTickLabel, color: C.muted, maxRotation: 0, font: { size: 10 } }, grid: { color: C.line } },
        y: { type: logY ? "logarithmic" : "linear", min: yMin, max: yMax, position: "right", grace: 0,
          afterBuildTicks: logY ? logTicks : undefined,
          ticks: { callback: tickLabel, color: C.muted, font: { size: 10 }, maxTicksLimit: 7 }, grid: { color: C.line } },
      },
      plugins: {
        legend: { display: false },
        annotation: { clip: false, annotations: ann },
        zoom: { pan: { enabled: false }, zoom: { pinch: { enabled: false }, wheel: { enabled: false } } },
        tooltip: { enabled: false },
      },
      onClick: (e, els, chart) => wkPick(e, chart),
      onHover: (e, els, chart) => { if (e.native && e.native.pointerType === "mouse") wkPick(e, chart); },
    },
  });
  renderWkStats();
  if (!S.wkPicked) showWk(last);
  renderRsi();
}

function wkPick(e, chart) {
  const hit = chart.getElementsAtEventForMode(e, "nearest", { intersect: false, axis: "x" }, false).find((h) => h.datasetIndex === 1);
  if (hit) { S.wkPicked = true; showWk(chart.data.datasets[1].data[hit.index].w); }
}
function showWk(w) {
  const A = curCandles() || S.weeks, D = isDay(), u = D ? "D" : "W";
  const i = A.indexOf(w), prev = A[i - 1], ch = prev ? (w.c / prev.c - 1) * 100 : null;
  const cur = i === A.length - 1;
  $("#wk-info").innerHTML = `<b>${D ? new Date(w.ws * DAY).toLocaleDateString("nl-BE", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "Week van " + dt(wkDate(w))}</b>${cur ? (D ? " (vandaag, lopend)" : " (lopend)") : ""} · <span class="${cls(ch)}"><b>${pct1(ch)}</b></span><br>
    Open ${usd(w.o)} · Hoog ${usd(w.h)} · Laag ${usd(w.l)} · Slot ${usd(w.c)}` +
    (w.ma50 ? ` · <span style="color:var(--ma50)">50${u} ${usdK(w.ma50)}</span>` : "") + (w.ma200 ? ` · <span style="color:var(--ma200)">200${u} ${usdK(w.ma200)}</span>` : "") + (w.rp ? ` · <span style="color:var(--rp)">Realized ${usdK(w.rp)}</span>` : "") +
    (w.src === "b" ? ' · <span class="muted">Bybit .P</span>' : w.src === "s" ? ' · <span class="muted">Bitstamp</span>' : ' · <span class="muted">daggemiddelden</span>');
}
function showWkEvent(e) {
  S.wkPicked = true;
  const col = { pos: "var(--pos)", neg: "var(--neg)" }[e.type] || "var(--neu)";
  $("#wk-info").innerHTML = `<b style="color:${col}">${e.type === "pos" ? "▲" : e.type === "neg" ? "▼" : "●"} ${esc(e.title)}</b> · ${dt(e.date)} · ${usd(e.price)}${dayRange(e)}` +
    (e.change_30d != null ? ` · 30d <span class="${cls(e.change_30d)}">${pct(e.change_30d)}</span>` : "") + `<br>${esc(e.text)}`;
}
function renderWkStats() {
  const D = isDay() && S.days, W = D ? S.days : S.weeks, w = W[W.length - 1], p = W[W.length - 2], u = D ? "D" : "W";
  const streak = (() => { let n = 0; const dir = Math.sign(w.c - p.c); for (let i = W.length - 1; i > 0 && Math.sign(W[i].c - W[i - 1].c) === dir; i--) n++; return dir * n; })();
  const rel = (m) => (m ? (w.c / m - 1) * 100 : null);
  const items = [
    [D ? "Vandaag (lopend)" : "Deze week (lopend)", pct1((w.c / p.c - 1) * 100), `${usdK(p.c)} → ${usdK(w.c)}`, cls(w.c - p.c)],
    ["Reeks", `${Math.abs(streak)} ${D ? (Math.abs(streak) === 1 ? "dag" : "dagen") : Math.abs(streak) === 1 ? "week" : "weken"} ${streak >= 0 ? "▲" : "▼"}`, "op rij hoger/lager", streak >= 0 ? "up" : "down"],
    [`t.o.v. 50${u}-gem.`, pct(rel(w.ma50)), w.ma50 ? usd(Math.round(w.ma50)) : "–", cls(rel(w.ma50))],
    [`t.o.v. 200${u}-gem.`, pct(rel(w.ma200)), (w.ma200 ? usd(Math.round(w.ma200)) : "–") + (D ? " · trendgrens bij traders" : " · bodems raakten dit vaak"), cls(rel(w.ma200))],
    ["t.o.v. realized price", pct(rel(w.rp)), (w.rp ? usd(Math.round(w.rp)) : "–") + " · gem. aankoopprijs", cls(rel(w.rp))],
    [D ? "Dagbereik" : "Weekbereik", nf2.format((w.h / w.l - 1) * 100) + "%", `laag ${usdK(w.l)} · hoog ${usdK(w.h)}`, ""],
  ];
  $("#wk-stats").innerHTML = items.map(([k, v, sub, c]) => `<div><div class="k">${k}</div><div class="v ${c}">${v}</div><div class="s">${sub}</div></div>`).join("");
}

/* ---------------------------------------------------------------- INDICATOREN */
function sma(a, n) {
  const out = new Array(a.length).fill(null); let s = 0;
  for (let i = 0; i < a.length; i++) { s += a[i]; if (i >= n) s -= a[i - n]; if (i >= n - 1) out[i] = s / n; }
  return out;
}
function calcInd() {
  const d = S.prices.map((x) => x[0]), p = S.prices.map((x) => x[1]);
  const s111 = sma(p, 111), s200 = sma(p, 200), s350 = sma(p, 350), s1400 = sma(p, 1400);
  const pi = s111.map((v, i) => (v && s350[i] ? v / (2 * s350[i]) : null));
  const crosses = [];
  for (let i = 1; i < pi.length; i++)
    if (pi[i - 1] != null && pi[i - 1] < 1 && pi[i] >= 1 && (!crosses.length || d[i] - d[crosses[crosses.length - 1]] > 60)) crosses.push(i);
  S.ind = { d, p, s111, s200, s350, s1400, pi, crosses };
}
const isoOfDay = (d) => new Date(d * DAY).toISOString().slice(0, 10);
const monYr = (iso) => new Date(iso + "T12:00:00Z").toLocaleDateString("nl-BE", { month: "short", year: "numeric", timeZone: "UTC" }).replace(".", "");
function idxOf(iso) { // index in S.prices op (of vlak vóór) die datum
  const t = Math.round(ms(iso) / DAY), d = S.ind.d;
  let lo = 0, hi = d.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (d[m] <= t) lo = m; else hi = m - 1; }
  return lo;
}
const n2 = (v) => (v == null || !isFinite(v) ? "–" : nf2.format(v));
function span(vals, f) {
  vals = vals.filter((v) => v != null && isFinite(v));
  if (!vals.length) return "–";
  const a = Math.min(...vals), b = Math.max(...vals);
  return f(a) === f(b) ? f(a) : f(a) + "–" + f(b);
}
function mvrvAt(iso) { const d = Math.round(ms(iso) / DAY), rp = rpAt(d), p = priceAt(iso); return rp && p ? p / rp : null; }
function indContext() {
  const I = S.ind, s = S.summary;
  // 2011 niet meetellen: toen was er nog te weinig historiek voor betrouwbare gemiddelden
  const bots = s.cycle_bottoms.filter((b) => b.confirmed && b.date >= "2012").map((b) => idxOf(b.date));
  const tops = s.aths.filter((a) => a.kind === "cycle" && a.date >= "2012").map((a) => idxOf(a.date));
  const lastH = ms(s.now.last_halving) / DAY;
  return {
    botMayer: bots.map((i) => I.p[i] / I.s200[i]), topMayer: tops.map((i) => I.p[i] / I.s200[i]),
    botW: bots.map((i) => (I.s1400[i] ? I.p[i] / I.s1400[i] : null)),
    crossIso: I.crosses.map((i) => isoOfDay(I.d[i])),
    crossThisCycle: I.crosses.some((i) => I.d[i] >= lastH - 500),
    botMvrv: s.cycle_bottoms.filter((b) => b.confirmed && b.date >= "2012").map((b) => mvrvAt(b.date)),
    topMvrv: s.aths.filter((a) => a.kind === "cycle" && a.date >= "2012").map((a) => mvrvAt(a.date)),
  };
}
function renderIndicators() {
  if (!S.ind) calcInd();
  const I = S.ind, s = S.summary, L = I.p.length - 1, price = s.now.price, X = indContext();
  const mayer = price / I.s200[L], w200 = I.s1400[L], rw = price / w200, pi = I.pi[L];
  const mz = mayer < 0.8 ? ["bodemzone (< 0,8)", "up"] : mayer < 1 ? ["onder 200-daags gem.", "mid"] : mayer <= 2.4 ? ["neutraal", ""] : ["oververhit (> 2,4)", "down"];
  const wz = rw < 1 ? ["onder het 200W-gem.: zeldzaam", "up"] : rw < 1.25 ? ["dicht bij het 200W-gem.", "mid"] : ["", ""];
  const pz = pi >= 1 ? ["TOP-SIGNAAL", "down"] : pi >= 0.9 ? ["nadert het signaal", "mid"] : ["geen signaal", ""];
  const lastX = X.crossIso[X.crossIso.length - 1];
  const rp = rpAt(I.d[L] + 1), mvrv = rp ? price / rp : null;
  const vz = mvrv == null ? ["", ""] : mvrv < 1 ? ["onder 1: bodemzone", "up"] : mvrv < 3.5 ? ["neutraal", ""] : ["oververhit (> 3,5)", "down"];
  const items = [
    ["Mayer-multiple", n2(mayer), `${mz[0]} · bodems ${span(X.botMayer, n2)} · toppen ${span(X.topMayer, n2)}`, mz[1]],
    ["MVRV", n2(mvrv), `${vz[0]} · bodems ${span(X.botMvrv, n2)} · toppen ${span(X.topMvrv, n2)}`, vz[1]],
    ["Realized price", rp ? usdK(rp) : "–", rp ? `prijs ${pct((price / rp - 1) * 100)} · gem. aankoopprijs van alle BTC` : "", rp ? cls(price - rp) : ""],
    ["Prijs ÷ 200W-gem.", n2(rw) + "×", `200W-gem. ${usdK(w200)}${wz[0] ? " · " + wz[0] : ""} · bodems ${span(X.botW, n2)}×`, wz[1]],
    ["Pi Cycle Top", n2(pi), `${pz[0]} · 1,00 = signaal`, pz[1]],
    ["Pi Cycle-signalen", lastX ? monYr(lastX) : "–", X.crossIso.map(monYr).join(" · ") + (X.crossThisCycle ? "" : " · deze cyclus: geen"), ""],
  ];
  $("#ind").innerHTML = items.map(([k, v, sub, c]) => `<div><div class="k">${k}</div><div class="v ${c}">${v}</div><div class="s">${sub}</div></div>`).join("");
}

const IND_INFO = {
  mvrv: "MVRV = prijs ÷ realized price (de gemiddelde aankoopprijs van alle bitcoins, CoinMetrics). Onder 1 (groene zone) zit de gemiddelde houder met verlies: historisch de bodemzone. Boven 3,5 (rode zone) was het oververhit.",
  mayer: "Mayer-multiple = prijs ÷ 200-daags gemiddelde. Onder 0,8 (groene zone) viel historisch samen met bodemzones, boven 2,4 (rode zone) met oververhitting.",
  w200: "Prijs ÷ 200-weeks (1400-daags) gemiddelde. Onder 1× kwam zelden voor en markeerde meestal de laatste fase van een bear-markt.",
  pi: "Pi Cycle Top = 111-daags gem. ÷ (2 × 350-daags gem.). Kruist hij 1,00 (◆), dan viel dat historisch vlak bij een cyclustop.",
};
function buildIndChart(kind) {
  if (!S.ind) calcInd();
  S.indKind = kind = kind || S.indKind || "mayer";
  const I = S.ind, s = S.summary, X = indContext();
  const C = { muted: css("--muted"), line: css("--line"), pos: css("--pos"), neg: css("--neg"), ath: css("--ath"), atl: css("--atl"), accent: css("--accent"), card: css("--card") };
  const valM = (i) => { const rp = rpAt(I.d[i]); return rp ? I.p[i] / rp : null; };
  const val = (i) => kind === "mvrv" ? valM(i) : kind === "mayer" ? (I.s200[i] ? I.p[i] / I.s200[i] : null) : kind === "w200" ? (I.s1400[i] ? I.p[i] / I.s1400[i] : null) : I.pi[i];
  const L = I.p.length - 1, data = [];
  for (let i = 0; i <= L; i++) { const v = val(i); if (v != null && (i % 2 === 0 || i === L)) data.push({ x: I.d[i] * DAY, y: v }); }
  if (kind !== "pi") { const rp = rpAt(I.d[L] + 1); data[data.length - 1].y = kind === "mayer" ? s.now.price / I.s200[L] : kind === "mvrv" ? (rp ? s.now.price / rp : null) : s.now.price / I.s1400[L]; } // live
  const mark = (isoList, color, rot) => isoList.map((iso) => { const i = idxOf(iso); return { x: I.d[i] * DAY, y: val(i), color, rot }; }).filter((p) => p.y != null);
  const pts = kind === "pi" ? mark(X.crossIso, "#f59e0b", 0)
    : [...mark(s.aths.filter((a) => a.kind === "cycle").map((a) => a.date), C.ath, 0), ...mark(s.cycle_bottoms.map((b) => b.date), C.atl, 180)];
  const ann = {};
  if (kind === "mvrv") {
    ann.lo = { type: "box", yMin: 0.01, yMax: 1, backgroundColor: "rgba(34,197,94,.12)", borderWidth: 0 };
    ann.hi = { type: "box", yMin: 3.5, yMax: 100, backgroundColor: "rgba(239,68,68,.12)", borderWidth: 0 };
  }
  if (kind === "mayer") {
    ann.lo = { type: "box", yMin: 0.01, yMax: 0.8, backgroundColor: "rgba(34,197,94,.12)", borderWidth: 0 };
    ann.hi = { type: "box", yMin: 2.4, yMax: 100, backgroundColor: "rgba(239,68,68,.12)", borderWidth: 0 };
  }
  ann.one = { type: "line", yMin: 1, yMax: 1, borderColor: kind === "pi" ? C.neg : C.muted, borderWidth: 1, borderDash: [4, 3],
    label: { display: true, content: kind === "pi" ? "1,00 = top-signaal" : kind === "w200" ? "= 200W-gem." : kind === "mvrv" ? "= realized price" : "= 200D-gem.", position: "start", backgroundColor: "transparent", color: kind === "pi" ? C.neg : C.muted, font: { size: 10 }, yAdjust: -8, padding: 0 } };
  const last = data[data.length - 1];
  ann.now = { type: "point", xValue: last.x, yValue: last.y, radius: 5, backgroundColor: C.accent, borderColor: C.card, borderWidth: 2 };
  const ticks = { mayer: [0.3, 0.5, 0.8, 1, 1.5, 2.4, 4, 8], mvrv: [0.4, 0.6, 0.8, 1, 1.5, 2, 3.5, 6], w200: [0.5, 0.8, 1, 2, 4, 8, 16, 32] }[kind];
  S.charts.ind?.destroy();
  S.charts.ind = new Chart($("#indchart"), {
    data: { datasets: [
      { type: "line", label: { mayer: "Mayer", mvrv: "MVRV", w200: "÷ 200W", pi: "Pi" }[kind], data, parsing: false, borderColor: C.accent, borderWidth: 1.3, pointRadius: 0, tension: 0 },
      { type: "scatter", label: "markers", data: pts, parsing: false, pointStyle: "triangle", rotation: pts.map((p) => p.rot), pointRadius: 5,
        backgroundColor: pts.map((p) => p.color), borderColor: C.card, borderWidth: 1 },
    ] },
    options: {
      animation: false, maintainAspectRatio: false, events: ["click", "mousemove", "mouseout"],
      interaction: { mode: "nearest", axis: "x", intersect: false },
      layout: { padding: { top: 4, right: 2 } },
      scales: {
        x: { type: "linear", min: Date.UTC(2011, 6, 1), max: last.x + 60 * DAY, afterBuildTicks: yearTicks, ticks: { callback: xTickLabel, color: C.muted, maxRotation: 0, font: { size: 10 } }, grid: { color: C.line } },
        y: kind === "pi" ? { type: "linear", min: 0.2, max: 1.3, position: "right", ticks: { color: C.muted, font: { size: 10 }, callback: (v) => n2(v) }, grid: { color: C.line } }
          : { type: "logarithmic", min: kind === "mayer" ? 0.3 : 0.4, max: kind === "mayer" || kind === "mvrv" ? 8 : 40, position: "right", afterBuildTicks: (a) => { a.ticks = ticks.filter((v) => v >= a.min && v <= a.max).map((value) => ({ value })); },
            ticks: { color: C.muted, font: { size: 10 }, callback: (v) => String(v).replace(".", ",") + (kind === "w200" ? "×" : "") }, grid: { color: C.line } },
      },
      plugins: { legend: { display: false }, annotation: { annotations: ann },
        tooltip: { displayColors: false, filter: (it) => it.datasetIndex === 0,
          callbacks: { title: (it) => dt(new Date(it[0].parsed.x).toISOString().slice(0, 10)), label: (it) => n2(it.parsed.y) + (kind === "w200" ? "×" : "") } } },
    },
  });
  $("#ind-note").textContent = IND_INFO[kind] + (kind === "pi" ? ` Signalen: ${X.crossIso.map(monYr).join(", ")}.${X.crossThisCycle ? "" : " Bij de top van deze cyclus kwam er géén signaal."}`
    : " ▲ = cyclustop, ▼ = cyclusbodem.");
  document.querySelectorAll("#ind-tabs button").forEach((b) => b.classList.toggle("on", b.dataset.i === kind));
}

/* ---------------------------------------------------------------- DALING VANAF DE TOP */
function fromTopLines() {
  if (!S.ind) calcInd();
  const I = S.ind, s = S.summary, N = I.p.length;
  const tops = s.aths.filter((a) => a.kind === "cycle");
  const pal = ["#94a3b8", "#7aa2c7", "#2bb3a3", "#a78bfa"];
  return tops.map((t, ti) => {
    const i0 = idxOf(t.date); let best = i0;
    for (let i = Math.max(0, i0 - 60); i <= Math.min(N - 1, i0 + 60); i++) if (I.p[i] > I.p[best]) best = i; // top op daggemiddelde
    const base = I.p[best], d0 = I.d[best], data = [];
    let bi = best, regained = null;
    for (let i = best; i < N; i++) {
      const k = I.d[i] - d0; if (k > 1300) break;
      if (k > 30 && I.p[i] >= base) { data.push({ x: k, y: 0 }); regained = k; break; }
      if (I.p[i] < I.p[bi]) bi = i;
      if (k % 2 === 0 || i === N - 1) data.push({ x: k, y: (I.p[i] / base - 1) * 100 });
    }
    const cur = ti === tops.length - 1;
    return { year: isoOfDay(d0).slice(0, 4), base, d0, bi, kb: I.d[bi] - d0, ddb: (I.p[bi] / base - 1) * 100, data, regained, cur,
      color: cur ? css("--accent") : pal[(ti + pal.length - (tops.length - 1)) % pal.length] };
  });
}
function buildFromTop() {
  const lines = (S.ft = fromTopLines());
  const C = { muted: css("--muted"), line: css("--line"), text: css("--text"), card: css("--card") };
  const datasets = lines.map((l) => ({ type: "line", label: "Top " + l.year, data: l.data, parsing: false, borderColor: l.color,
    borderWidth: l.cur ? 2.6 : 1.4, pointRadius: 0, tension: 0, order: l.cur ? 0 : 1 }));
  const bots = lines.filter((l) => !l.cur || l.kb > 0).map((l) => ({ x: l.kb, y: l.ddb, l }));
  datasets.push({ type: "scatter", label: "bodems", data: bots, parsing: false, pointStyle: "triangle", rotation: 180, pointRadius: 6,
    backgroundColor: bots.map((b) => (b.l.cur ? C.card : b.l.color)), borderColor: bots.map((b) => b.l.color), borderWidth: 2 });
  const cur = lines[lines.length - 1], last = cur.data[cur.data.length - 1];
  const ann = {
    zero: { type: "line", yMin: 0, yMax: 0, borderColor: C.muted, borderWidth: 1 },
    now: { type: "point", xValue: last.x, yValue: last.y, radius: 6, backgroundColor: cur.color, borderColor: C.card, borderWidth: 2 },
    nowl: { type: "label", xValue: last.x, yValue: last.y, xAdjust: 26, content: "nu", color: cur.color, font: { size: 11, weight: "bold" } },
  };
  S.charts.ft?.destroy();
  S.charts.ft = new Chart($("#fromtop"), {
    data: { datasets },
    options: {
      animation: false, maintainAspectRatio: false, events: ["click", "mousemove", "mouseout"],
      interaction: { mode: "nearest", axis: "x", intersect: false },
      scales: {
        x: { type: "linear", min: 0, max: 1250, afterBuildTicks: (a) => { a.ticks = [0, 250, 500, 750, 1000, 1250].map((value) => ({ value })); },
          ticks: { color: C.muted, font: { size: 10 }, callback: (v) => (v ? "+" + v + " d" : "top") }, grid: { color: C.line } },
        y: { type: "linear", min: -100, max: 10, afterBuildTicks: (a) => { a.ticks = [0, -20, -40, -60, -80, -100].map((value) => ({ value })); },
          ticks: { color: C.muted, font: { size: 10 }, callback: (v) => (v < 0 ? "−" + Math.abs(v) : v) + "%" }, grid: { color: C.line } },
      },
      plugins: {
        legend: { position: "bottom", labels: { filter: (it) => it.datasetIndex < lines.length, color: C.text, boxWidth: 12, boxHeight: 3, font: { size: 11 } } },
        annotation: { annotations: ann },
        tooltip: { displayColors: false, callbacks: {
          title: (it) => `Dag ${it[0].parsed.x} na de top`,
          label: (it) => it.datasetIndex < lines.length ? `${it.dataset.label}: ${pct(it.parsed.y)}` : `Bodem ${it.raw.l.year}: ${pct(it.parsed.y)}` } },
      },
    },
  });
  renderFromTopInfo();
}
function renderFromTopInfo() {
  if (!S.ft || !S.ind) return;
  const s = S.summary, I = S.ind, lines = S.ft, cur = lines[lines.length - 1], prev = lines.slice(0, -1);
  const k = Math.round(ms(s.last_date) / DAY) - cur.d0, dd = (s.now.price / cur.base - 1) * 100;
  const same = prev.map((l) => {
    if (l.regained != null && k >= l.regained) return `${l.year} <b>top heroverd</b>`;
    const i = idxOf(isoOfDay(l.d0 + k));
    return `${l.year} <b>${pct((I.p[i] / l.base - 1) * 100)}</b>`;
  });
  const deeper = prev.filter((l) => l.ddb < dd).length;
  $("#ft-info").innerHTML = `<p><b>Nu: dag ${nf0.format(k)}</b> na de top (${dt(isoOfDay(cur.d0))}, daggemiddelde ${usdK(cur.base)}): <b class="down">${pct(dd)}</b>.</p>
    <p>Op dag ${nf0.format(k)} stonden vorige cycli op: ${same.join(" · ")}.</p>
    <p>Hun bodem: ${prev.map((l) => `${l.year} dag ${l.kb} (<span class="down">${pct(l.ddb)}</span>)`).join(" · ")}. ${deeper} van de ${prev.length} vorige cycli zakten dieper dan nu.
    Laagste daggemiddelde deze cyclus tot nu: <b>${usdK(I.p[cur.bi])}</b> op dag ${cur.kb} (${pct(cur.ddb)}, voorlopig).</p>`;
}

/* ---------------------------------------------------------------- FEAR & GREED */
const fngLabel = (v) => (v <= 20 ? "extreme angst" : v < 45 ? "angst" : v <= 55 ? "neutraal" : v < 80 ? "hebzucht" : "extreme hebzucht");
const fngColor = (v) => (v <= 20 ? "#dc2626" : v < 45 ? "#f97316" : v <= 55 ? "#94a3b8" : v < 80 ? "#65a30d" : "#16a34a");
const fngPill = (v) => (v == null ? "–" : `<span class="fngpill" style="background:${fngColor(v)}">${v}</span>`);
function fngData() {
  const F = (S.sentiment && S.sentiment.fng) || [];
  if (!S.fngMap) S.fngMap = new Map(F.map(([d, v]) => [d, v]));
  return F;
}
const fngAt = (day) => { for (let k = 0; k < 3; k++) if (S.fngMap.has(day - k)) return S.fngMap.get(day - k); return null; };
function fngMoments() { // toppen en bodems binnen de F&G-historiek
  const F = fngData(), s = S.summary;
  if (!F.length) return [];
  const first = F[0][0], out = [];
  for (const a of s.aths) if (a.kind !== "current" && Math.round(ms(a.date) / DAY) >= first) out.push({ t: "top", big: a.kind === "cycle", date: a.date, price: a.price });
  for (const b of s.cycle_bottoms) if (Math.round(ms(b.date) / DAY) >= first) out.push({ t: "bot", big: true, date: b.date, price: b.price, prov: !b.confirmed });
  for (const m of out) {
    const d = Math.round(ms(m.date) / DAY);
    m.v = fngAt(d);
    const win = []; for (let k = -14; k <= 14; k++) { const v = S.fngMap.get(d + k); if (v != null) win.push(v); }
    m.ext = win.length ? (m.t === "top" ? Math.max(...win) : Math.min(...win)) : null;
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}
function renderFng() {
  const F = fngData();
  if (!F.length) { $("#fng-stats").innerHTML = `<div><div class="k">Fear &amp; Greed</div><div class="v">–</div><div class="s">geen data</div></div>`; return; }
  const last = S.fngLive ?? F[F.length - 1][1];
  const avg = (n) => Math.round(F.slice(-n).reduce((a, x) => a + x[1], 0) / Math.min(n, F.length));
  let streak = 0; for (let i = F.length - 1; i >= 0 && F[i][1] <= 20; i--) streak++;
  const M = fngMoments(), tops = M.filter((m) => m.t === "top" && m.v != null), bots = M.filter((m) => m.t === "bot" && !m.prov && m.v != null);
  const rng = (arr) => arr.length ? `${Math.min(...arr.map((m) => m.v))}–${Math.max(...arr.map((m) => m.v))}` : "–";
  const low = F.reduce((a, x) => (x[1] < a[1] ? x : a));
  const items = [
    ["Nu", `${last} · ${fngLabel(last)}`, `gem. 7 d ${avg(7)} · 30 d ${avg(30)}${streak > 1 ? ` · ${streak} d extreme angst op rij` : ""}`, last <= 45 ? "down" : last > 55 ? "up" : "mid"],
    ["Op de dag van een top", rng(tops), `${tops.length} toppen sinds 2018 · cyclustoppen: ${tops.filter((m) => m.big).map((m) => m.v).join(" en ")}`, "up"],
    ["Op de dag van een bodem", rng(bots), `bevestigde bodems ${bots.map((m) => m.date.slice(0, 4)).join(" en ")}`, "down"],
    ["Laagste ooit", String(low[1]), dt(isoOfDay(low[0])), ""],
  ];
  $("#fng-stats").innerHTML = items.map(([k, v, sub, c]) => `<div><div class="k">${k}</div><div class="v ${c}">${v}</div><div class="s">${sub}</div></div>`).join("");
  $("#fng-table").innerHTML = `<thead><tr><th>Moment</th><th>Datum</th><th>Prijs</th><th>F&amp;G</th></tr></thead><tbody>` +
    [...M].reverse().filter((m) => m.big || m.date >= "2020").map((m) => `<tr><td>${m.t === "top" ? (m.big ? "▲ Cyclustop" : "▲ Tussentop") : m.prov ? "▼ Laagste (voorl.)" : "▼ Cyclusbodem"}</td>
      <td>${dt(m.date)}</td><td>${usdK(m.price)}</td><td>${fngPill(m.v)}${m.ext != null && m.ext !== m.v ? ` <span class="muted">${m.t === "top" ? "↑" : "↓"}${m.ext}</span>` : ""}</td></tr>`).join("") +
    `<tr class="cur"><td>● Nu</td><td>${dt(S.summary.last_date)}</td><td>${usdK(S.summary.now.price)}</td><td>${fngPill(last)}</td></tr></tbody>`;
}
function buildFngChart() {
  const F = fngData();
  if (!F.length) return;
  const C = { muted: css("--muted"), line: css("--line"), accent: css("--accent"), ath: css("--ath"), atl: css("--atl"), card: css("--card") };
  const sm = F.map(([d], i) => { const a = F.slice(Math.max(0, i - 6), i + 1); return { x: d * DAY, y: Math.round(a.reduce((t, x) => t + x[1], 0) / a.length) }; });
  const x0 = F[0][0] * DAY, x1 = F[F.length - 1][0] * DAY;
  const M = fngMoments().filter((m) => m.v != null);
  const pts = M.map((m) => ({ x: ms(m.date), y: m.v, m }));
  S.charts.fng?.destroy();
  S.charts.fng = new Chart($("#fngchart"), {
    data: { datasets: [
      { type: "line", label: "F&G", data: sm, parsing: false, borderColor: C.accent, borderWidth: 1.3, pointRadius: 0, order: 2 },
      { type: "line", label: "Prijs", data: S.prices.filter(([d]) => d * DAY >= x0).map(([d, p]) => ({ x: d * DAY, y: p })), parsing: false, borderColor: C.muted, borderWidth: 1, pointRadius: 0, yAxisID: "y1", order: 3 },
      { type: "scatter", label: "momenten", data: pts, parsing: false, pointStyle: "triangle", rotation: pts.map((p) => (p.m.t === "top" ? 0 : 180)),
        pointRadius: pts.map((p) => (p.m.big ? 7 : 4.5)), backgroundColor: pts.map((p) => (p.m.t === "top" ? C.ath : C.atl)), borderColor: C.card, borderWidth: 1.5, order: 0 },
    ] },
    options: {
      animation: false, maintainAspectRatio: false, events: ["click", "mousemove", "mouseout"],
      interaction: { mode: "nearest", axis: "x", intersect: false },
      scales: {
        x: { type: "linear", min: x0, max: x1 + 40 * DAY, afterBuildTicks: yearTicks, ticks: { callback: xTickLabel, color: C.muted, maxRotation: 0, font: { size: 10 } }, grid: { color: C.line } },
        y: { type: "linear", min: 0, max: 100, position: "right", ticks: { color: C.muted, font: { size: 10 }, stepSize: 20 }, grid: { color: C.line } },
        y1: { type: "logarithmic", position: "left", grid: { display: false }, afterBuildTicks: logTicks, ticks: { color: C.muted, font: { size: 9 }, callback: tickLabel } },
      },
      plugins: { legend: { display: false },
        annotation: { annotations: {
          lo: { type: "box", yMin: 0, yMax: 20, backgroundColor: "rgba(239,68,68,.12)", borderWidth: 0, drawTime: "beforeDatasetsDraw" },
          hi: { type: "box", yMin: 80, yMax: 100, backgroundColor: "rgba(34,197,94,.12)", borderWidth: 0, drawTime: "beforeDatasetsDraw" } } },
        tooltip: { displayColors: false, callbacks: { title: (it) => dt(new Date(it[0].parsed.x).toISOString().slice(0, 10)),
          label: (it) => it.datasetIndex === 1 ? "Prijs " + usd(it.parsed.y) : it.datasetIndex === 2 ? `${it.raw.m.t === "top" ? "Top" : "Bodem"} ${usdK(it.raw.m.price)} · F&G ${it.parsed.y}` : `gem. 7 d: ${it.parsed.y} · ${fngLabel(it.parsed.y)}` } } },
    },
  });
}
async function syncFng() {
  try { const j = await (await fetch("https://api.alternative.me/fng/?limit=1", { cache: "no-store" })).json(); S.fngLive = +j.data[0].value; renderFng(); } catch (e) {}
}

/* ---------------------------------------------------------------- WEKELIJKSE RSI */
function rsiSeries(W, n = 14) {
  const out = new Array(W.length).fill(null); let g = 0, l = 0;
  const val = () => (l === 0 ? 100 : 100 - 100 / (1 + g / l));
  for (let i = 1; i < W.length; i++) {
    const ch = W[i].c - W[i - 1].c, up = Math.max(ch, 0), dn = Math.max(-ch, 0);
    if (i <= n) { g += up; l += dn; if (i === n) { g /= n; l /= n; out[i] = val(); } }
    else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n; out[i] = val(); }
  }
  return out;
}
const rsiLabel = (v) => (v >= 70 ? "overgekocht" : v <= 30 ? "oververkocht" : v >= 55 ? "sterk" : v <= 45 ? "zwak" : "neutraal");
const rsiColor = (v) => (v <= 30 ? "#dc2626" : v < 45 ? "#f97316" : v <= 55 ? "#94a3b8" : v < 70 ? "#65a30d" : "#16a34a");
const rsiPill = (v) => (v == null ? "–" : `<span class="fngpill" style="background:${rsiColor(v)}">${Math.round(v)}</span>`);
function rsiMoments(W, R) {
  const s = S.summary, out = [];
  const wi = (iso) => { const d = Math.round(ms(iso) / DAY), ws = d - ((d + 3) % 7); return W.findIndex((w) => w.ws === ws); };
  for (const a of s.aths) if ((a.kind === "cycle" || a.kind === "secondary") && a.date >= "2011") out.push({ t: "top", big: a.kind === "cycle", date: a.date, price: a.price, i: wi(a.date) });
  for (const b of s.cycle_bottoms) out.push({ t: "bot", big: true, date: b.date, price: b.price, prov: !b.confirmed, i: wi(b.date) });
  for (const m of out) {
    m.v = m.i >= 0 ? R[m.i] : null;
    const win = []; for (let k = -4; k <= 4; k++) { const v = R[m.i + k]; if (m.i >= 0 && v != null) win.push(v); }
    m.ext = win.length ? (m.t === "top" ? Math.max(...win) : Math.min(...win)) : null;
  }
  return out.filter((m) => m.v != null).sort((a, b) => a.date.localeCompare(b.date));
}
function renderRsi() {
  const W = S.weeks; if (!W) return;
  const R = rsiSeries(W), last = R[R.length - 1], M = rsiMoments(W, R);
  S.rsi = { R, M };
  const ct = M.filter((m) => m.t === "top" && m.big), cb = M.filter((m) => m.t === "bot" && !m.prov);
  const rng = (arr) => (arr.length ? `${Math.round(Math.min(...arr.map((m) => m.ext)))}–${Math.round(Math.max(...arr.map((m) => m.ext)))}` : "–");
  let lo = null; R.forEach((v, i) => { if (v != null && (lo == null || v < R[lo])) lo = i; });
  let under = 0; for (let i = R.length - 1; i >= 0 && R[i] != null && R[i] <= 30; i--) under++;
  const prev = R[R.length - 2];
  const items = [
    ["Nu (lopende week)", n1(last), `${rsiLabel(last)} · vorige week ${n1(prev)}${under > 1 ? ` · ${under} weken onder 30` : ""}`, last <= 45 ? "down" : last >= 55 ? "up" : "mid"],
    ["Piek rond cyclustoppen", rng(ct), ct.map((m) => m.date.slice(0, 4) + " " + Math.round(m.ext)).join(" · "), "up"],
    ["Dal rond cyclusbodems", rng(cb), cb.map((m) => m.date.slice(0, 4) + " " + Math.round(m.ext)).join(" · "), "down"],
    ["Laagste ooit", lo != null ? n1(R[lo]) : "–", lo != null ? "week van " + dt(wkDate(W[lo])) : "", ""],
  ];
  $("#rsi-stats").innerHTML = items.map(([k, v, sub, c]) => `<div><div class="k">${k}</div><div class="v ${c}">${v}</div><div class="s">${sub}</div></div>`).join("");
  $("#rsi-table").innerHTML = `<thead><tr><th>Moment</th><th>Datum</th><th>Prijs</th><th>RSI</th></tr></thead><tbody>` +
    [...M].reverse().filter((m) => m.big || m.date >= "2020").map((m) => `<tr><td>${m.t === "top" ? (m.big ? "▲ Cyclustop" : "▲ Tussentop") : m.prov ? "▼ Laagste (voorl.)" : "▼ Cyclusbodem"}</td>
      <td>${dt(m.date)}</td><td>${usdK(m.price)}</td><td>${rsiPill(m.v)}${m.ext != null && Math.round(m.ext) !== Math.round(m.v) ? ` <span class="muted">${m.t === "top" ? "↑" : "↓"}${Math.round(m.ext)}</span>` : ""}</td></tr>`).join("") +
    `<tr class="cur"><td>● Nu</td><td>${dt(S.summary.last_date)}</td><td>${usdK(W[W.length - 1].c)}</td><td>${rsiPill(last)}</td></tr></tbody>`;
}
function buildRsiChart() {
  if (!S.weeks) return;
  renderRsi();
  const W = S.weeks, { R, M } = S.rsi;
  const C = { muted: css("--muted"), line: css("--line"), accent: css("--accent"), ath: css("--ath"), atl: css("--atl"), card: css("--card") };
  const X = (i) => (W[i].ws + 3.5) * DAY;
  const line = R.map((v, i) => (v == null ? null : { x: X(i), y: v })).filter(Boolean);
  const pts = M.map((m) => ({ x: X(m.i), y: m.v, m }));
  S.charts.rsi?.destroy();
  S.charts.rsi = new Chart($("#rsichart"), {
    data: { datasets: [
      { type: "line", label: "RSI", data: line, parsing: false, borderColor: C.accent, borderWidth: 1.3, pointRadius: 0, order: 2 },
      { type: "line", label: "Prijs", data: W.map((w, i) => ({ x: X(i), y: w.c })).filter((p) => p.x >= line[0].x), parsing: false, borderColor: C.muted, borderWidth: 1, pointRadius: 0, yAxisID: "y1", order: 3 },
      { type: "scatter", label: "momenten", data: pts, parsing: false, pointStyle: "triangle", rotation: pts.map((p) => (p.m.t === "top" ? 0 : 180)),
        pointRadius: pts.map((p) => (p.m.big ? 7 : 4.5)), backgroundColor: pts.map((p) => (p.m.t === "top" ? C.ath : C.atl)), borderColor: C.card, borderWidth: 1.5, order: 0 },
    ] },
    options: {
      animation: false, maintainAspectRatio: false, events: ["click", "mousemove", "mouseout"],
      interaction: { mode: "nearest", axis: "x", intersect: false },
      scales: {
        x: { type: "linear", min: line[0].x, max: line[line.length - 1].x + 60 * DAY, afterBuildTicks: yearTicks, ticks: { callback: xTickLabel, color: C.muted, maxRotation: 0, font: { size: 10 } }, grid: { color: C.line } },
        y: { type: "linear", min: 10, max: 100, position: "right", afterBuildTicks: (a) => { a.ticks = [10, 30, 50, 70, 90].map((value) => ({ value })); }, ticks: { color: C.muted, font: { size: 10 } }, grid: { color: C.line } },
        y1: { type: "logarithmic", position: "left", grid: { display: false }, afterBuildTicks: logTicks, ticks: { color: C.muted, font: { size: 9 }, callback: tickLabel } },
      },
      plugins: { legend: { display: false },
        annotation: { annotations: {
          lo: { type: "box", yMin: 0, yMax: 30, backgroundColor: "rgba(239,68,68,.12)", borderWidth: 0, drawTime: "beforeDatasetsDraw" },
          hi: { type: "box", yMin: 70, yMax: 100, backgroundColor: "rgba(34,197,94,.12)", borderWidth: 0, drawTime: "beforeDatasetsDraw" },
          mid: { type: "line", yMin: 50, yMax: 50, borderColor: C.muted, borderWidth: 1, borderDash: [3, 3], drawTime: "beforeDatasetsDraw" } } },
        tooltip: { displayColors: false, callbacks: { title: (it) => "Week van " + dt(new Date(it[0].parsed.x - 3.5 * DAY).toISOString().slice(0, 10)),
          label: (it) => it.datasetIndex === 1 ? "Slot " + usd(it.parsed.y) : it.datasetIndex === 2 ? `${it.raw.m.t === "top" ? "Top" : "Bodem"} ${usdK(it.raw.m.price)} · RSI ${n1(it.parsed.y)}` : `RSI ${n1(it.parsed.y)} · ${rsiLabel(it.parsed.y)}` } } },
    },
  });
}

/* ---------------------------------------------------------------- GRAFIEK */
const LOG_TICKS = [0.01, 0.1, 1, 10, 100, 1000, 10000, 100000, 1000000];
const tickLabel = (v) => (v >= 1000 ? "$" + nf0.format(v / 1000) + "k" : "$" + String(v).replace(".", ","));
function logTicks(a) { // decades; bij inzoomen ook 2× en 5×
  const fine = a.max / a.min < 300, out = [];
  for (const d of LOG_TICKS) for (const m of fine ? [1, 2, 5] : [1]) { const v = +(d * m).toPrecision(2); if (v >= a.min && v <= a.max) out.push({ value: v }); }
  a.ticks = out;
}
function yearTicks(axis) {
  const a = new Date(axis.min).getUTCFullYear(), b = new Date(axis.max).getUTCFullYear();
  const span = b - a, step = span > 12 ? 2 : 1, out = [];
  for (let y = a; y <= b + 1; y++) if (y % step === 0) { const v = Date.UTC(y, 0, 1); if (v >= axis.min && v <= axis.max) out.push({ value: v }); }
  if (span < 3) { // per kwartaal bij inzoomen
    out.length = 0;
    for (let y = a; y <= b; y++) for (const m of [0, 3, 6, 9]) { const v = Date.UTC(y, m, 1); if (v >= axis.min && v <= axis.max) out.push({ value: v }); }
  }
  axis.ticks = out;
}
const xTickLabel = (v) => { const d = new Date(v); return d.getUTCMonth() === 0 ? String(d.getUTCFullYear()) : d.toLocaleDateString("nl-BE", { month: "short", timeZone: "UTC" }); };

const layerOn = { ath: true, atl: true, halving: true, win: true, ev: true, w200: true, rp: true, pi: false };

function buildMain() {
  const s = S.summary;
  const C = { price: css("--price"), ath: css("--ath"), atl: css("--atl"), hal: css("--halving"), pos: css("--pos"), neg: css("--neg"),
    neu: css("--neu"), pre: css("--pre"), post: css("--post"), text: css("--text"), muted: css("--muted"), line: css("--line"), card: css("--card") };
  const priceData = S.prices.map(([d, p]) => ({ x: d * DAY, y: p }));
  const P = (iso, y, meta) => ({ x: ms(iso), y, meta });

  const cycleAth = s.aths.filter((a) => a.kind === "cycle" || a.kind === "current").map((a) => P(a.date, a.price, { t: "ath", a }));
  const secAth = s.aths.filter((a) => a.kind === "secondary").map((a) => P(a.date, a.price, { t: "ath2", a }));
  const bottoms = s.cycle_bottoms.map((b) => P(b.date, b.price, { t: "atl", b }));
  const halvPts = s.halvings.filter((h) => h.points.halving.price).map((h) => P(h.date, h.points.halving.price, { t: "halving", h }));
  const winPts = [];
  for (const h of s.halvings) for (const k of ["before", "after"]) {
    const pt = h.points[k]; if (pt.price) winPts.push(P(pt.date, pt.price, { t: "win", h, k }));
  }
  const evs = S.events.filter((e) => e.price).map((e) => P(e.date, e.price, { t: "ev", e }));
  const evColor = evs.map((p) => ({ pos: C.pos, neg: C.neg }[p.meta.e.type] || C.neu));

  const ann = {};
  const lastMs = ms(s.last_date);
  s.halvings.forEach((h) => {
    const x = ms(h.date);
    ann["hb" + h.n] = { type: "box", xMin: x - 500 * DAY, xMax: x, backgroundColor: C.pre, borderWidth: 0, drawTime: "beforeDatasetsDraw", _layer: "win" };
    ann["ha" + h.n] = { type: "box", xMin: x, xMax: x + 500 * DAY, backgroundColor: C.post, borderWidth: 0, drawTime: "beforeDatasetsDraw", _layer: "win" };
    ann["hl" + h.n] = { type: "line", xMin: x, xMax: x, borderColor: C.hal, borderWidth: 2, borderDash: h.estimated ? [5, 4] : [], _layer: "halving",
      label: { display: true, content: (h.estimated ? "H" + h.n + "?" : "H" + h.n), position: "start", backgroundColor: C.hal, color: "#fff", font: { size: 10, weight: "bold" }, padding: 3, borderRadius: 4 } };
  });
  ann.today = { type: "line", xMin: lastMs, xMax: lastMs, borderColor: C.muted, borderWidth: 1, borderDash: [2, 3],
    label: { display: true, content: "nu", position: "end", backgroundColor: "transparent", color: C.muted, font: { size: 10 } } };
  cycleAth.forEach((p, i) => ann["athl" + i] = { type: "label", xValue: p.x, yValue: p.y, yAdjust: -16, content: [usdK(p.y)], color: C.ath, font: { size: 10, weight: "bold" }, _layer: "ath" });
  bottoms.forEach((p, i) => ann["atll" + i] = { type: "label", xValue: p.x, yValue: p.y, yAdjust: 15, content: [usdK(p.y) + (p.meta.b.confirmed ? "" : "?")], color: C.atl, font: { size: 10, weight: "bold" }, _layer: "atl" });
  for (const k in ann) if (ann[k]._layer) ann[k].display = layerOn[ann[k]._layer];

  const ds = (label, data, o) => Object.assign({ label, data, type: "scatter", parsing: false, pointHitRadius: 12 }, o);
  const datasets = [
    { label: "Prijs", data: priceData, type: "line", parsing: false, normalized: true, borderColor: C.price, borderWidth: 1.4, pointRadius: 0, pointHitRadius: 0, tension: 0, order: 10 },
    ds("Cyclus-ATH", cycleAth, { pointStyle: "triangle", pointRadius: 7, backgroundColor: C.ath, borderColor: C.card, borderWidth: 1.5, _layer: "ath" }),
    ds("Tussentijdse ATH", secAth, { pointStyle: "triangle", pointRadius: 4, backgroundColor: C.ath, borderWidth: 0, _layer: "ath" }),
    ds("Cyclusbodem", bottoms, { pointStyle: "triangle", rotation: 180, pointRadius: 7, backgroundColor: bottoms.map((p) => p.meta.b.confirmed ? C.atl : C.card), borderColor: C.atl, borderWidth: 2, _layer: "atl" }),
    ds("Halving", halvPts, { pointStyle: "rectRot", pointRadius: 6, backgroundColor: C.hal, borderColor: C.card, borderWidth: 1.5, _layer: "halving" }),
    ds("±500 dagen", winPts, { pointStyle: "rect", pointRadius: 4, backgroundColor: winPts.map((p) => p.meta.k === "before" ? "#38a0ff" : C.price), borderColor: C.card, borderWidth: 1, _layer: "win" }),
    ds("Nieuws", evs, { pointStyle: "circle", pointRadius: 3.5, backgroundColor: evColor, borderColor: C.card, borderWidth: 1, _layer: "ev" }),
  ];
  if (!S.ind) calcInd();
  const I = S.ind, maLine = (arr, f = 1) => { const out = []; for (let i = 0; i < arr.length; i += 2) if (arr[i] != null) out.push({ x: I.d[i] * DAY, y: arr[i] * f }); return out; };
  const maDs = (label, data, color, layer) => ({ label, data, type: "line", parsing: false, borderColor: color, borderWidth: 1.2, pointRadius: 0, pointHitRadius: 0, tension: 0, order: 9, _layer: layer });
  datasets.push(maDs("Realized price", S.onchain.filter((x, i) => i % 2 === 0).map(([d, rp]) => ({ x: d * DAY, y: rp })), css("--rp"), "rp"),
    maDs("200W-gem.", maLine(I.s1400), css("--ma200"), "w200"), maDs("111-daags gem.", maLine(I.s111), "#38a0ff", "pi"), maDs("2× 350-daags gem.", maLine(I.s350, 2), "#f59e0b", "pi"),
    ds("Pi Cycle-kruising", I.crosses.map((i) => P(isoOfDay(I.d[i]), I.s111[i], { t: "pi", iso: isoOfDay(I.d[i]) })), { pointStyle: "rectRot", pointRadius: 6, backgroundColor: "#f59e0b", borderColor: C.card, borderWidth: 1.5, _layer: "pi" }));
  datasets.forEach((d) => { if (d._layer) d.hidden = !layerOn[d._layer]; });

  const xMin = ms(s.first_date) - 60 * DAY;
  const nextH = s.halvings.find((h) => h.estimated);
  const xMax = nextH ? ms(nextH.date) + 120 * DAY : lastMs + 120 * DAY;

  S.charts.main?.destroy();
  S.charts.main = new Chart($("#main"), {
    data: { datasets },
    options: {
      animation: false, maintainAspectRatio: false, responsive: true,
      interaction: { mode: "nearest", axis: "x", intersect: false },
      layout: { padding: { top: 18, right: 6 } },
      scales: {
        x: { type: "linear", min: xMin, max: xMax, afterBuildTicks: yearTicks, ticks: { callback: xTickLabel, color: C.muted, maxRotation: 0, font: { size: 10 } }, grid: { color: C.line } },
        y: { type: "logarithmic", min: 0.03, max: 400000, afterBuildTicks: logTicks,
          ticks: { callback: tickLabel, color: C.muted, font: { size: 10 } }, grid: { color: C.line } },
      },
      plugins: {
        legend: { display: false },
        annotation: { annotations: ann },
        tooltip: { displayColors: false, itemSort: (a, b) => b.datasetIndex - a.datasetIndex,
          callbacks: { title: (it) => dt(new Date(it[0].parsed.x).toISOString().slice(0, 10)),
            label: (it) => it.datasetIndex === 0 ? usd(it.parsed.y) : `${it.dataset.label}: ${usd(it.parsed.y)}` } },
        zoom: { limits: { x: { min: xMin, max: xMax, minRange: 60 * DAY } },
          pan: { enabled: true, mode: "x" }, zoom: { pinch: { enabled: true }, wheel: { enabled: true, modifierKey: "ctrl" }, mode: "x", onZoomComplete: fitY }, },
      },
      onClick: (e, els, chart) => {
        const hit = chart.getElementsAtEventForMode(e, "nearest", { intersect: true }, true).filter((h) => h.datasetIndex > 0 && chart.data.datasets[h.datasetIndex].data[h.index].meta);
        if (hit.length) return showInfo(chart.data.datasets[hit[0].datasetIndex].data[hit[0].index].meta);
        const near = chart.getElementsAtEventForMode(e, "nearest", { intersect: false, axis: "x" }, true).find((h) => h.datasetIndex === 0);
        if (near) { const p = chart.data.datasets[0].data[near.index]; showInfo({ t: "price", x: p.x, y: p.y }); }
      },
    },
  });
  setRange(S.range || "all");
}

function fitY(ctx) { // y-as automatisch aanpassen aan zichtbaar gebied
  const chart = ctx.chart || ctx, x = chart.scales.x;
  let lo = Infinity, hi = 0;
  for (const p of chart.data.datasets[0].data) if (p.x >= x.min && p.x <= x.max) { if (p.y < lo) lo = p.y; if (p.y > hi) hi = p.y; }
  if (hi > 0) { chart.options.scales.y.min = lo / 1.8; chart.options.scales.y.max = hi * 2.2; chart.update("none"); }
}

const RANGES = { all: null, c1: ["2010-07-01", "2015-03-01"], c2: ["2014-06-01", "2019-03-01"], c3: ["2018-06-01", "2023-03-01"], c4: ["2022-06-01", "2027-03-01"] };
function setRange(r) {
  S.range = r;
  const ch = S.charts.main, s = S.summary; if (!ch) return;
  const lim = ch.options.plugins.zoom.limits.x;
  let a, b;
  if (r === "all") { a = lim.min; b = lim.max; }
  else if (r === "now") { a = ms(s.now.last_halving) - 520 * DAY; b = lim.max; }
  else { a = ms(RANGES[r][0]); b = ms(RANGES[r][1]); }
  ch.options.scales.x.min = Math.max(a, lim.min); ch.options.scales.x.max = Math.min(b, lim.max);
  ch.update("none");
  if (r === "all") { ch.options.scales.y.min = 0.03; ch.options.scales.y.max = 400000; ch.update("none"); } else fitY(ch);
  document.querySelectorAll("#ranges button").forEach((b) => { b.classList.toggle("on", b.dataset.r === r); if (b.dataset.r === r) b.parentElement.scrollLeft = Math.max(0, b.offsetLeft - b.parentElement.offsetLeft - 8); });
}

function showInfo(m) {
  const el = $("#info");
  const box = (title, date, body, color) => `<div class="t"><i class="dot" style="background:${color}"></i>${title}</div><div class="d">${date}</div>${body}`;
  if (m.t === "ath" || m.t === "ath2") {
    const a = m.a;
    el.innerHTML = box(a.kind === "secondary" ? "Tussentijdse ATH" : "Cyclus-ATH (top)", dt(a.date),
      `${a.source ? `<span class='muted'>Bron: ${esc(a.source)}</span><br>` : ""}<b>${usd(a.price)}</b> — ${a.still_standing ? `staat nog steeds (${nf0.format(a.stood_days)} dagen)` : `${nf0.format(a.stood_days)} dagen ongebroken`}.<br>Grootste daling daarna: <b class="down">−${n1(a.max_drawdown)}%</b>${a.low_date ? ` tot ${usd(a.low)} (${dt(a.low_date)})` : ""}.`, css("--ath"));
  } else if (m.t === "atl") {
    const b = m.b;
    el.innerHTML = box(b.confirmed ? "Cyclusbodem (ATL van de cyclus)" : "Laagste punt sinds de top (voorlopig)", dt(b.date),
      `<b>${usd(b.price)}</b> — <span class="down">−${n1(b.drawdown)}%</span> vanaf de top van ${dt(b.after_top)}, ${b.days_from_top} dagen later.${b.source ? `<br><span class='muted'>Bron: ${esc(b.source)}</span>` : ""}${b.confirmed ? "" : "<br><span class='muted'>Nog niet bevestigd als bodem.</span>"}`, css("--atl"));
  } else if (m.t === "halving" || m.t === "win") {
    const h = m.h, P = h.points;
    const which = m.k === "before" ? `500 dagen vóór halving ${h.n}` : m.k === "after" ? `500 dagen na halving ${h.n}` : `Halving ${h.n}`;
    el.innerHTML = box(which, dt(m.k ? P[m.k].date : h.date),
      `Blok ${nf0.format(h.block)} · beloning → ${String(h.reward_after).replace(".", ",")} BTC<br>
       H−500: <b>${usd(P.before.price)}</b> (${dt(P.before.date)}) → H: <b>${usd(P.halving.price)}</b> <span class="${cls(h.change_before_to_halving)}">${pct(h.change_before_to_halving)}</span><br>
       H → H+500: <b>${P.after.price ? usd(P.after.price) : "nog te komen"}</b> (${dt(P.after.date)}) <span class="${cls(h.change_halving_to_after)}">${pct(h.change_halving_to_after)}</span>`, css("--halving"));
  } else if (m.t === "ev") {
    const e = m.e, col = { pos: css("--pos"), neg: css("--neg") }[e.type] || css("--neu");
    el.innerHTML = box(esc(e.title), dt(e.date),
      `${esc(e.text)}<br>Prijs: <b>${usd(e.price)}</b> (daggem.)${dayRange(e)}${e.change_30d != null ? ` · 30 dagen later: <b class="${cls(e.change_30d)}">${pct(e.change_30d)}</b>` : ""}`, col);
  } else if (m.t === "pi") {
    const top = S.summary.aths.filter((a) => a.kind === "cycle").map((a) => ({ a, d: daysBetween(m.iso, a.date) })).sort((x, y) => Math.abs(x.d) - Math.abs(y.d))[0];
    el.innerHTML = box("Pi Cycle Top-signaal", dt(m.iso), `Het 111-daags gemiddelde kruist boven 2× het 350-daags gemiddelde.${top ? `<br>Dichtstbijzijnde cyclustop: <b>${dt(top.a.date)}</b> (${top.d >= 0 ? top.d + " dagen later" : -top.d + " dagen eerder"}).` : ""}`, "#f59e0b");
  } else if (m.t === "price") {
    el.innerHTML = box("Prijs", dt(new Date(m.x).toISOString().slice(0, 10)), `<b>${usd(m.y)}</b> (gemiddelde dagprijs)`, css("--price"));
  }
}

/* ---------------------------------------------------------------- HALVINGS */
function buildOverlay() {
  const s = S.summary, colors = ["#7aa2c7", "#2bb3a3", "#a78bfa", css("--accent")];
  const lastDay = Math.round(ms(s.last_date) / DAY);
  const datasets = s.halvings.filter((h) => !h.estimated).map((h, i, arr) => {
    const h0 = Math.round(ms(h.date) / DAY), base = h.points.halving.price, data = [];
    for (let k = -500; k <= 1460; k += 2) { const d = h0 + k; if (d > lastDay) break; const p = S.priceByDay.get(d); if (p) data.push({ x: k, y: p / base }); }
    const cur = i === arr.length - 1;
    return { label: `Cyclus ${h.n} (${h.date.slice(0, 4)})`, data, parsing: false, borderColor: colors[i], borderWidth: cur ? 2.6 : 1.4, pointRadius: 0, tension: 0, order: cur ? 0 : 1 };
  });
  const C = { hal: css("--halving"), muted: css("--muted"), line: css("--line"), text: css("--text") };
  const today = s.now.days_since_halving;
  const ann = {
    h: { type: "line", xMin: 0, xMax: 0, borderColor: C.hal, borderWidth: 2, label: { display: true, content: "Halving", position: "start", backgroundColor: C.hal, color: "#fff", font: { size: 10, weight: "bold" }, padding: 3 } },
    m: { type: "line", xMin: -500, xMax: -500, borderColor: "#38a0ff", borderDash: [4, 4], borderWidth: 1, label: { display: true, content: "−500", position: "start", color: "#38a0ff", backgroundColor: "transparent", font: { size: 10 } } },
    p: { type: "line", xMin: 500, xMax: 500, borderColor: css("--accent"), borderDash: [4, 4], borderWidth: 1, label: { display: true, content: "+500", position: "start", color: css("--accent"), backgroundColor: "transparent", font: { size: 10 } } },
    t: { type: "line", xMin: today, xMax: today, borderColor: C.muted, borderDash: [2, 3], borderWidth: 1, label: { display: true, content: "nu", position: "end", color: C.muted, backgroundColor: "transparent", font: { size: 10 } } },
  };
  S.charts.overlay?.destroy();
  S.charts.overlay = new Chart($("#overlay"), {
    type: "line", data: { datasets },
    options: {
      animation: false, maintainAspectRatio: false, interaction: { mode: "nearest", axis: "x", intersect: false },
      scales: {
        x: { type: "linear", min: -500, max: 1460, afterBuildTicks: (a) => { a.ticks = [-500, -250, 0, 250, 500, 750, 1000, 1250].map((value) => ({ value })); }, ticks: { color: C.muted, font: { size: 10 }, callback: (v) => (v > 0 ? "+" : "") + v }, grid: { color: C.line } },
        y: { type: "logarithmic", min: 0.08, max: 200, afterBuildTicks: (a) => { a.ticks = [0.1, 0.3, 1, 3, 10, 30, 100].map((value) => ({ value })); },
          ticks: { color: C.muted, font: { size: 10 }, callback: (v) => String(v).replace(".", ",") + "×" }, grid: { color: C.line } },
      },
      plugins: {
        legend: { position: "bottom", labels: { sort: (a, b) => a.datasetIndex - b.datasetIndex, color: C.text, boxWidth: 12, boxHeight: 3, font: { size: 11 } } },
        annotation: { annotations: ann },
        tooltip: { callbacks: { title: (it) => `Dag ${it[0].parsed.x > 0 ? "+" : ""}${it[0].parsed.x}`, label: (it) => `${it.dataset.label}: ${nf2.format(it.parsed.y)}×` } },
      },
    },
  });
}

function renderHalvingCards() {
  const s = S.summary;
  const cell = (k, pt, mid) => `<div class="${mid ? "mid" : ""}"><div class="k">${k}</div><div class="p">${pt.price ? usdK(pt.price) : pt.future ? "…" : "–"}</div><div class="dt">${dt(pt.date)}${pt.future ? " (toekomst)" : ""}</div></div>`;
  $("#halving-cards").innerHTML = [...s.halvings].reverse().map((h) => {
    const P = h.points;
    let meta = `Blok ${nf0.format(h.block)} · beloning → ${String(h.reward_after).replace(".", ",")} BTC per blok`;
    if (h.window_high) meta += `<br>Hoogste in venster (±500 d): <b>${usd(h.window_high.price)}</b> (${dt(h.window_high.date)})<br>Laagste in venster: <b>${usd(h.window_low.price)}</b> (${dt(h.window_low.date)})`;
    if (h.estimated) {
      meta += `<br>Nog <b>${nf0.format(h.blocks_remaining)}</b> blokken. Schatting bij 10 min/blok: <b>${dt(h.date)}</b>; bij huidig tempo (${nf2.format(h.avg_block_seconds / 60)} min): ${dt(h.est_date_current_speed)}.`;
      if (P.before.price && !P.before.future) meta += `<br>Sinds H−500: <b class="${cls(S.summary.now.price - P.before.price)}">${pct((S.summary.now.price / P.before.price - 1) * 100)}</b>`;
    }
    return `<div class="card hcard"><h2>Halving ${h.n} ${h.estimated ? '<span class="tag est">geschat</span>' : ""}<small>${dt(h.date)}</small></h2>
      <div class="hrow">${cell("500 d vóór", P.before)}${cell("Halving", P.halving, true)}${cell("500 d na", P.after)}</div>
      <div class="harrows"><div>H−500 → H<br><b class="${cls(h.change_before_to_halving)}">${pct(h.change_before_to_halving)}</b></div>
      <div>H → H+500<br><b class="${cls(h.change_halving_to_after)}">${pct(h.change_halving_to_after)}</b></div></div>
      <div class="hmeta">${meta}</div></div>`;
  }).join("");
}

/* ---------------------------------------------------------------- TIJDLIJN */
const dayRange = (e) => e.day ? ` · dag laag <b>${usd(e.day.low)}</b> / hoog <b>${usd(e.day.high)}</b> <span class="muted">(${e.day.src})</span>` : "";
function renderTimeline(filter = S.tlFilter || "all") {
  S.tlFilter = filter;
  const s = S.summary, items = [];
  for (const e of S.events) items.push({ date: e.date, kind: e.type, title: e.title, text: e.text, price: e.price, ch: e.change_30d, day: e.day });
  const rule = s.unexplained_rule || { days: 10 };
  for (const m of s.unexplained_moves || []) items.push({ date: m.date, kind: "unk", c: "--top", title: "⚠️ Grote beweging, oorzaak nog niet in de tijdlijn",
    text: `${pct(m.change_7d)} in 7 dagen. Er staat nog geen gebeurtenis binnen ±${rule.days} dagen; die wordt bij een volgende update aangevuld.`, price: m.price });
  const nU = (s.unexplained_moves || []).length;
  $("#unk-chip").textContent = `⚠️ Onverklaard (${nU})`;
  for (const h of s.halvings) items.push({ date: h.date, kind: "key", c: "--halving", title: `⛏ Halving ${h.n}${h.estimated ? " (geschat)" : ""}`,
    text: `Blok ${nf0.format(h.block)}: beloning naar ${String(h.reward_after).replace(".", ",")} BTC. H−500 ${usdK(h.points.before.price)} → H ${usdK(h.points.halving.price)} → H+500 ${h.points.after.price ? usdK(h.points.after.price) : "…"}`,
    price: h.points.halving.price });
  for (const a of s.aths) items.push({ date: a.date, kind: "key", c: "--ath", title: a.kind === "secondary" ? "▲ Tussentijdse ATH" : "▲ Cyclus-ATH (top)",
    text: `Daarna −${n1(a.max_drawdown)}%${a.still_standing ? " · staat nog" : ` · ${nf0.format(a.stood_days)} dagen ongebroken`}`, price: a.price });
  for (const b of s.cycle_bottoms) items.push({ date: b.date, kind: "key", c: "--atl", title: b.confirmed ? "▼ Cyclusbodem" : "▼ Laagste sinds top (voorlopig)",
    text: `−${n1(b.drawdown)}% vanaf top, ${b.days_from_top} dagen na de top${b.source ? " · " + b.source : ""}`, price: b.price });
  const f = items.filter((i) => filter === "all" || i.kind === filter).sort((a, b) => b.date.localeCompare(a.date));
  let html = "", year = "";
  for (const i of f) {
    const y = i.date.slice(0, 4);
    if (y !== year) { html += `<li class="year">${y}</li>`; year = y; }
    const c = i.c || ({ pos: "--pos", neg: "--neg" }[i.kind] || "--neu");
    html += `<li class="${i.kind === "key" || i.kind === "unk" ? i.kind : ""}" style="--c:var(${c})"><div class="when">${dt(i.date)}${i.price ? ` · ${usd(i.price)}` : ""}${i.ch != null ? ` · 30d: <span class="${cls(i.ch)}">${pct(i.ch)}</span>` : ""}</div>
      <div class="ttl">${i.kind === "pos" ? "▲ " : i.kind === "neg" ? "▼ " : ""}${esc(i.title)}</div>${i.day ? `<div class="rng">Dag: laag ${usd(i.day.low)} · hoog ${usd(i.day.high)} (${esc(i.day.src)})</div>` : ""}<div class="txt">${esc(i.text)}</div></li>`;
  }
  $("#timeline").innerHTML = html || `<li class="muted">Geen grote bewegingen zonder verklaring. 👍</li>`;
}

/* ---------------------------------------------------------------- LOG */
function renderLog() {
  const open = S.summary.unexplained_moves || [];
  $("#unk-box").innerHTML = open.length ? `⚠️ <b>${open.length}</b> grote ${open.length === 1 ? "beweging" : "bewegingen"} zonder verklaring in de tijdlijn: ` +
    open.map((m) => `${dt(m.date)} <b class="${cls(m.change_7d)}">${pct(m.change_7d)}</b>`).join(", ") : "";
  if (!S.log.length) { $("#log").innerHTML = `<li class="muted">Nog geen updates gelogd.</li>`; return; }
  $("#log").innerHTML = [...S.log].reverse().map((l) => {
    const r = new Date(l.run);
    let alerts = "";
    const unk = new Set((l.unexplained || []).map((m) => m.date));
    for (const m of l.big_moves || []) alerts += `<div class="alert">⚡ Grote beweging ${dt(m.date)}: <b class="${cls(m.change_7d)}">${pct(m.change_7d)}</b> in 7 dagen (${usd(m.price)})${unk.has(m.date) ? " · ⚠️ oorzaak nog niet in de tijdlijn" : ""}</div>`;
    for (const a of l.new_aths || []) alerts += `<div class="alert">🏔 Nieuwe ATH ${dt(a.date)}: <b>${usd(a.price)}</b></div>`;
    return `<li><div class="h"><span>${r.toLocaleDateString("nl-BE", { weekday: "short", day: "numeric", month: "short", year: "numeric" })}</span><span>${usd(l.price)}</span></div>
      <div class="m">7d <span class="${cls(l.change_7d)}">${pct1(l.change_7d)}</span>${l.change_since_prev != null ? ` · sinds vorige update <span class="${cls(l.change_since_prev)}">${pct1(l.change_since_prev)}</span>` : ""}
      · vanaf ATH −${n1(l.drawdown)}% · dag ${l.days_since_halving} (${n1(l.cycle_progress)}%) · fase ${esc(l.phase)} · halving over ${l.days_to_next_halving} d</div>${alerts}</li>`;
  }).join("");
}

/* ---------------------------------------------------------------- UI */
function showTab(t) {
  document.querySelectorAll(".tab").forEach((el) => el.classList.toggle("active", el.id === "tab-" + t));
  document.querySelectorAll("#nav button").forEach((b) => b.classList.toggle("on", b.dataset.t === t));
  if (t === "cyclus" && !S.charts.main) { buildMain(); buildIndChart(); buildFromTop(); buildFngChart(); buildRsiChart(); } // pas bouwen als de tab zichtbaar is
  if (t === "halvings" && !S.charts.overlay) buildOverlay();
  try { localStorage.setItem("btc-tab", t); } catch (e) {}
  window.scrollTo(0, 0);
}

function wire() {
  $("#nav").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) showTab(b.dataset.t); });
  $("#ranges").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) setRange(b.dataset.r); });
  $("#layers").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    const l = b.dataset.l; layerOn[l] = !layerOn[l]; b.classList.toggle("on", layerOn[l]);
    const ch = S.charts.main; if (!ch) return;
    ch.data.datasets.forEach((d) => { if (d._layer === l) d.hidden = !layerOn[l]; });
    const anns = ch.options.plugins.annotation.annotations;
    for (const k in anns) if (anns[k]._layer === l) anns[k].display = layerOn[l];
    ch.update("none");
  });
  $("#wk-tf").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b || b.dataset.tf === S.wkTF) return;
    S.wkTF = b.dataset.tf; S.wkPicked = false; wkChips(); buildWeekly();
  });
  $("#wk-ranges").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    S.wkR[S.wkTF] = b.dataset.r; S.wkPicked = false;
    document.querySelectorAll("#wk-ranges button").forEach((x) => x.classList.toggle("on", x === b));
    buildWeekly();
  });
  $("#wk-layers").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    const l = b.dataset.l; wkLayers[l] = !wkLayers[l]; b.classList.toggle("on", wkLayers[l]);
    buildWeekly();
  });
  $("#ind-tabs").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) buildIndChart(b.dataset.i); });
  $("#ev-filter").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    document.querySelectorAll("#ev-filter button").forEach((x) => x.classList.toggle("on", x === b));
    renderTimeline(b.dataset.f);
  });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    drawClock(); buildWeekly(); if (S.charts.main) { buildMain(); buildIndChart(); buildFromTop(); buildFngChart(); buildRsiChart(); } if (S.charts.overlay) buildOverlay(); if (window.BOT) BOT.redraw();
  });
}

(async function init() {
  wire();
  try { await load(); }
  catch (e) { $("#updated").textContent = "kon data niet laden"; $("#tab-nu").insertAdjacentHTML("afterbegin", `<div class="card">Kon de data niet laden (${esc(e.message)}). Draai eerst <code>python3 update.py</code>.</div>`); return; }
  if (window.Chart && window.ChartZoom) Chart.register(window.ChartZoom);
  renderNow(); buildWeekly(); renderHalvingCards(); renderTimeline(); renderLog();
  // Nieuw geopend → Live-tab. Even naar een andere app en terug (iOS herlaadt de app soms) → blijf op dezelfde tab.
  let t = "nu";
  try {
    const last = localStorage.getItem("btc-tab"), at = +localStorage.getItem("btc-tab-at") || 0;
    if (last && Date.now() - at < 30 * 60000 && document.getElementById("tab-" + last)) t = last;
  } catch (e) {}
  showTab(t);
  const away = () => { try { localStorage.setItem("btc-tab-at", String(Date.now())); } catch (e) {} };
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") away(); });
  addEventListener("pagehide", away);
  startLive();
  if ("serviceWorker" in navigator && window.isSecureContext) navigator.serviceWorker.register("sw.js").catch(() => {});
})();
