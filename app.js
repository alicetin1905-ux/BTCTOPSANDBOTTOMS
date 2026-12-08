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
  const [summary, prices, events, log] = await Promise.all([
    getJSON("data/summary.json"), getJSON("data/prices.json"),
    getJSON("data/events_enriched.json"), getJSON("data/log.json").catch(() => []),
  ]);
  Object.assign(S, { summary, prices, events, log });
  for (const [d, p] of prices) S.priceByDay.set(d, p);
}

/* ---------------------------------------------------------------- NU */
const PHASE_COLOR = { expansie: "--exp", "top-zone": "--top", bear: "--bear", accumulatie: "--bot", "pre-halving": "--prez" };

function renderNow() {
  const s = S.summary, n = s.now;
  const gen = new Date(s.generated);
  $("#updated").innerHTML = `data t/m ${dt(s.last_date)}<br>update ${gen.toLocaleDateString("nl-BE")} ${gen.toLocaleTimeString("nl-BE", { hour: "2-digit", minute: "2-digit" })}`;
  $("#price").textContent = usd(n.price);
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

  renderInsight();
  drawClock();
}

function setChg(v, label) {
  const el = $("#chg7");
  el.textContent = `${label} ${pct1(v)}`;
  el.className = "chg " + (v >= 0 ? "up" : "down");
}

function renderInsight() {
  const s = S.summary, n = s.now;
  const past = s.cycles.filter((c) => c.bottom_confirmed);
  const cur = s.cycles[s.cycles.length - 1];
  const next = s.halvings.find((h) => h.estimated);
  const p = [];
  p.push(`<b>Dag ${nf0.format(n.days_since_halving)}</b> na de 4e halving — <b>${nf0.format(n.cycle_progress)}%</b> van de cyclus tot de volgende halving (~${dt(n.next_halving_est)}).`);
  if (cur && cur.top_date) {
    const rng = n.hist_days_halving_to_top;
    const inside = rng && cur.days_halving_to_top >= rng[0] && cur.days_halving_to_top <= rng[1];
    p.push(`De top van deze cyclus (${usd(cur.top_price)}, ${dt(cur.top_date)}) viel op <b>dag ${cur.days_halving_to_top}</b> na de halving — ${inside ? "binnen" : "buiten"} het historische venster van dag ${rng[0]}–${rng[1]}.`);
  }
  if (past.length) {
    const tb = past.map((c) => c.days_top_to_bottom), hb = past.map((c) => c.days_halving_to_bottom);
    const dds = past.map((c) => "−" + Math.round(c.drawdown) + "%").join(" / ");
    p.push(`Vorige cyclusbodems kwamen <b>${Math.min(...tb)}–${Math.max(...tb)} dagen</b> na de top (dag ${Math.min(...hb)}–${Math.max(...hb)} na halving), met dalingen van ${dds}. Nu: <b>${nf0.format(n.days_since_ath)} dagen</b> na de top en <b>−${nf0.format(n.drawdown_from_ath)}%</b>.` +
      (n.last_bottom && !n.last_bottom.confirmed ? ` De bodem van deze cyclus is <b>nog niet bevestigd</b> (laagste tot nu: ${usd(n.last_bottom.price)} op ${dt(n.last_bottom.date)}).` : ""));
  }
  if (n.in_pre_window && next) {
    const hist = s.halvings.filter((h) => !h.estimated && h.change_before_to_halving != null)
      .map((h) => `H${h.n}: ${pct(h.change_before_to_halving)}`).join(" · ");
    const since = next.points.before.price ? (n.price / next.points.before.price - 1) * 100 : null;
    p.push(`Sinds <b>${dt(next.points.before.date)}</b> zitten we in het <b>500-dagen venster vóór halving 5</b> (prijs toen ${usd(next.points.before.price)}, nu ${pct(since)}). Historisch, van H−500 tot halving: ${hist}.`);
  }
  p.push(`<span class="muted" style="font-size:12px">Historische patronen zijn geen garantie voor de toekomst. Geen financieel advies.</span>`);
  $("#insight").innerHTML = `<h2>Wat zegt het patroon?</h2>` + p.map((x) => `<p>${x}</p>`).join("");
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
  $("#price").textContent = usd(L.p);
  $("#live-badge").textContent = "live · " + L.src; $("#live-badge").classList.add("live");
  if (isFinite(L.ch)) setChg(L.ch, "24u");
  $("#live-sub").innerHTML = L.hi
    ? `BTCUSDT.P · 24u hoog <b>${usd(L.hi)}</b> · laag <b>${usd(L.lo)}</b> · vol. ${nf0.format(L.vol)} BTC`
    : `BTC/USD via ${L.src}`;
  if (L.lo && applyLiveLow(L.lo)) return; // nieuwe cyclus-low: alles is al opnieuw getekend
  if (S.weeks) {
    const w = S.weeks[S.weeks.length - 1];
    w.c = L.p; w.h = Math.max(w.h, L.p); w.l = Math.min(w.l, L.p);
    if (Date.now() - lastChartRefresh > 120000) { lastChartRefresh = Date.now(); addMAs(S.weeks); buildWeekly(); }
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
    const hi = rows.reduce((a, x) => (+x[2] > +a[2] ? x : a));
    const after = rows.filter((x) => +x[0] > +hi[0]);
    const lo = after.length ? after.reduce((a, x) => (+x[3] < +a[3] ? x : a)) : null;
    applyCycle({ ath: +hi[2], athDate: day(hi), low: lo ? +lo[3] : null, lowDate: lo ? day(lo) : null });
  } catch (e) { /* Bybit onbereikbaar: bewaarde waarden blijven */ }
}
function startLive() {
  syncBybit();
  livePrice();
  setInterval(() => { if (document.visibilityState === "visible") livePrice(); }, 15000);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") livePrice(); });
}

/* ---------------------------------------------------------------- WEEKGRAFIEK */
const WK_RANGES = { "6m": 26, "1j": 52, "2j": 104, "4j": 208, alles: 0 };
const wkLayers = { ma50: true, ma200: true, lvl: true, ev: true };

function weeklyCandles() {
  const out = [];
  let cur = null;
  for (const [d, p] of S.prices) {
    const ws = d - ((d + 3) % 7); // maandag (1-1-1970 was een donderdag)
    if (!cur || cur.ws !== ws) {
      const o = cur ? cur.c : p;
      cur = { ws, o, h: Math.max(o, p), l: Math.min(o, p), c: p };
      out.push(cur);
    } else { cur.h = Math.max(cur.h, p); cur.l = Math.min(cur.l, p); cur.c = p; }
  }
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
  const months = (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + b.getUTCMonth() - a.getUTCMonth();
  const step = months <= 8 ? 1 : months <= 15 ? 2 : months <= 40 ? 3 : months <= 150 ? 12 : 24;
  for (let y = a.getUTCFullYear(); y <= b.getUTCFullYear(); y++) for (let m = 0; m < 12; m++) {
    if (step >= 12 ? (m !== 0 || y % (step / 12) !== 0) : m % step !== 0) continue;
    const v = Date.UTC(y, m, 1); if (v >= axis.min && v <= axis.max) out.push({ value: v });
  }
  axis.ticks = out;
}
const wkTickLabel = (v) => { const d = new Date(v); return d.getUTCMonth() === 0 ? String(d.getUTCFullYear()) : d.toLocaleDateString("nl-BE", { month: "short", timeZone: "UTC" }).replace(".", ""); };
const wkDate = (w) => new Date(w.ws * DAY).toISOString().slice(0, 10);

function buildWeekly() {
  if (!S.weeks) S.weeks = weeklyCandles();
  const W = S.weeks, s = S.summary, r = S.wkRange || "2j";
  const vis = WK_RANGES[r] ? W.slice(-WK_RANGES[r]) : W;
  const C = { pos: css("--pos"), neg: css("--neg"), neu: css("--neu"), ath: css("--ath"), atl: css("--atl"), hal: css("--halving"),
    ma50: css("--ma50"), ma200: css("--ma200"), muted: css("--muted"), line: css("--line"), text: css("--text"), card: css("--card"), accent: css("--accent") };
  const X = (w) => (w.ws + 3.5) * DAY;
  const span = X(vis[vis.length - 1]) - X(vis[0]);
  const xMin = X(vis[0]) - 5 * DAY, xMax = X(vis[vis.length - 1]) + Math.max(9 * DAY, span * 0.03);
  const logY = vis.length > 120;

  // y-bereik: kaarsen + zichtbare gemiddelden
  let lo = Infinity, hi = 0;
  for (const w of vis) {
    lo = Math.min(lo, w.l); hi = Math.max(hi, w.h);
    for (const k of ["ma50", "ma200"]) if (wkLayers[k] && w[k]) { lo = Math.min(lo, w[k]); hi = Math.max(hi, w[k]); }
  }
  const yMin = logY ? lo / 1.5 : Math.max(0, lo - (hi - lo) * 0.12), yMax = logY ? hi * 1.6 : hi + (hi - lo) * 0.1;

  const data = (key) => vis.filter((w) => w[key]).map((w) => ({ x: X(w), y: w[key] }));
  const datasets = [
    { type: "bar", label: "wick", data: vis.map((w) => ({ x: X(w), y: [w.l, w.h] })), backgroundColor: vis.map((w) => (w.c >= w.o ? C.pos : C.neg)),
      barThickness: 1, grouped: false, order: 3 },
    { type: "bar", label: "week", data: vis.map((w) => ({ x: X(w), y: [Math.min(w.o, w.c), Math.max(w.o, w.c)], w })),
      backgroundColor: vis.map((w) => (w.c >= w.o ? C.pos : C.neg)), barPercentage: 0.78, categoryPercentage: 1, minBarLength: 1.5, grouped: false, order: 2 },
    { type: "line", label: "50W-gem.", data: data("ma50"), parsing: false, borderColor: C.ma50, borderWidth: 1.6, pointRadius: 0, hidden: !wkLayers.ma50, order: 1 },
    { type: "line", label: "200W-gem.", data: data("ma200"), parsing: false, borderColor: C.ma200, borderWidth: 1.8, pointRadius: 0, hidden: !wkLayers.ma200, order: 1 },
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
}

function wkPick(e, chart) {
  const hit = chart.getElementsAtEventForMode(e, "nearest", { intersect: false, axis: "x" }, false).find((h) => h.datasetIndex === 1);
  if (hit) { S.wkPicked = true; showWk(chart.data.datasets[1].data[hit.index].w); }
}
function showWk(w) {
  const i = S.weeks.indexOf(w), prev = S.weeks[i - 1], ch = prev ? (w.c / prev.c - 1) * 100 : null;
  const cur = i === S.weeks.length - 1;
  $("#wk-info").innerHTML = `<b>Week van ${dt(wkDate(w))}</b>${cur ? " (lopend)" : ""} · <span class="${cls(ch)}"><b>${pct1(ch)}</b></span><br>
    Open ${usd(w.o)} · Hoog ${usd(w.h)} · Laag ${usd(w.l)} · Slot ${usd(w.c)}` +
    (w.ma50 ? ` · <span style="color:var(--ma50)">50W ${usdK(w.ma50)}</span>` : "") + (w.ma200 ? ` · <span style="color:var(--ma200)">200W ${usdK(w.ma200)}</span>` : "");
}
function showWkEvent(e) {
  S.wkPicked = true;
  const col = { pos: "var(--pos)", neg: "var(--neg)" }[e.type] || "var(--neu)";
  $("#wk-info").innerHTML = `<b style="color:${col}">${e.type === "pos" ? "▲" : e.type === "neg" ? "▼" : "●"} ${esc(e.title)}</b> · ${dt(e.date)} · ${usd(e.price)}` +
    (e.change_30d != null ? ` · 30d <span class="${cls(e.change_30d)}">${pct(e.change_30d)}</span>` : "") + `<br>${esc(e.text)}`;
}
function renderWkStats() {
  const W = S.weeks, w = W[W.length - 1], p = W[W.length - 2];
  const streak = (() => { let n = 0; const dir = Math.sign(w.c - p.c); for (let i = W.length - 1; i > 0 && Math.sign(W[i].c - W[i - 1].c) === dir; i--) n++; return dir * n; })();
  const rel = (m) => (m ? (w.c / m - 1) * 100 : null);
  const items = [
    ["Deze week (lopend)", pct1((w.c / p.c - 1) * 100), `${usdK(p.c)} → ${usdK(w.c)}`, cls(w.c - p.c)],
    ["Reeks", `${Math.abs(streak)} ${Math.abs(streak) === 1 ? "week" : "weken"} ${streak >= 0 ? "▲" : "▼"}`, "op rij hoger/lager", streak >= 0 ? "up" : "down"],
    ["t.o.v. 50W-gem.", pct(rel(w.ma50)), w.ma50 ? usd(Math.round(w.ma50)) : "–", cls(rel(w.ma50))],
    ["t.o.v. 200W-gem.", pct(rel(w.ma200)), (w.ma200 ? usd(Math.round(w.ma200)) : "–") + " · bodems raakten dit vaak", cls(rel(w.ma200))],
  ];
  $("#wk-stats").innerHTML = items.map(([k, v, sub, c]) => `<div><div class="k">${k}</div><div class="v ${c}">${v}</div><div class="s">${sub}</div></div>`).join("");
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

const layerOn = { ath: true, atl: true, halving: true, win: true, ev: true };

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
        const hit = chart.getElementsAtEventForMode(e, "nearest", { intersect: true }, true).filter((h) => h.datasetIndex > 0);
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
  document.querySelectorAll("#ranges button").forEach((b) => { b.classList.toggle("on", b.dataset.r === r); if (b.dataset.r === r) b.scrollIntoView({ block: "nearest", inline: "nearest" }); });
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
      `${esc(e.text)}<br>Prijs: <b>${usd(e.price)}</b>${e.change_30d != null ? ` · 30 dagen later: <b class="${cls(e.change_30d)}">${pct(e.change_30d)}</b>` : ""}`, col);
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
function renderTimeline(filter = "all") {
  const s = S.summary, items = [];
  for (const e of S.events) items.push({ date: e.date, kind: e.type, title: e.title, text: e.text, price: e.price, ch: e.change_30d });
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
    html += `<li class="${i.kind === "key" ? "key" : ""}" style="--c:var(${c})"><div class="when">${dt(i.date)}${i.price ? ` · ${usd(i.price)}` : ""}${i.ch != null ? ` · 30d: <span class="${cls(i.ch)}">${pct(i.ch)}</span>` : ""}</div>
      <div class="ttl">${i.kind === "pos" ? "▲ " : i.kind === "neg" ? "▼ " : ""}${esc(i.title)}</div><div class="txt">${esc(i.text)}</div></li>`;
  }
  $("#timeline").innerHTML = html;
}

/* ---------------------------------------------------------------- LOG */
function renderLog() {
  if (!S.log.length) { $("#log").innerHTML = `<li class="muted">Nog geen updates gelogd.</li>`; return; }
  $("#log").innerHTML = [...S.log].reverse().map((l) => {
    const r = new Date(l.run);
    let alerts = "";
    for (const m of l.big_moves || []) alerts += `<div class="alert">⚡ Grote beweging ${dt(m.date)}: <b class="${cls(m.change_7d)}">${pct(m.change_7d)}</b> in 7 dagen (${usd(m.price)})</div>`;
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
  if (t === "grafiek" && !S.charts.main) buildMain();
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
  $("#wk-ranges").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    S.wkRange = b.dataset.r; S.wkPicked = false;
    document.querySelectorAll("#wk-ranges button").forEach((x) => x.classList.toggle("on", x === b));
    buildWeekly();
  });
  $("#wk-layers").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    const l = b.dataset.l; wkLayers[l] = !wkLayers[l]; b.classList.toggle("on", wkLayers[l]);
    buildWeekly();
  });
  $("#ev-filter").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    document.querySelectorAll("#ev-filter button").forEach((x) => x.classList.toggle("on", x === b));
    renderTimeline(b.dataset.f);
  });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    drawClock(); buildWeekly(); if (S.charts.main) buildMain(); if (S.charts.overlay) buildOverlay();
  });
}

(async function init() {
  wire();
  try { await load(); }
  catch (e) { $("#updated").textContent = "kon data niet laden"; $("#tab-nu").insertAdjacentHTML("afterbegin", `<div class="card">Kon de data niet laden (${esc(e.message)}). Draai eerst <code>python3 update.py</code>.</div>`); return; }
  if (window.Chart && window.ChartZoom) Chart.register(window.ChartZoom);
  renderNow(); buildWeekly(); renderHalvingCards(); renderTimeline(); renderLog();
  let t = "nu"; try { t = localStorage.getItem("btc-tab") || "nu"; } catch (e) {}
  showTab(t);
  startLive();
  if ("serviceWorker" in navigator && window.isSecureContext) navigator.serviceWorker.register("sw.js").catch(() => {});
})();
