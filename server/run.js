// Paper bot op de server: elk half uur via GitHub Actions (.github/workflows/paperbot.yml).
// Gebruikt exact dezelfde regels als de app (bot.js). Bybit en Binance blokkeren de servers van GitHub,
// daarom komt de data hier van OKX (BTC-USDT-SWAP, hetzelfde soort USDT-perpcontract).
// Gebruik: node server/run.js <status.json>   (bestand wordt bijgewerkt; NTFY_TOPIC = meldingen)
const fs = require("fs"), path = require("path");
const FILE = process.argv[2] || "bot.json", OKX = "https://www.okx.com/api/v5", INST = "BTC-USDT-SWAP", H = 36e5;
const SITE = "https://alicetin1905-ux.github.io/BTCTOPSANDBOTTOMS/";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function okx(p, tries = 4) {
  for (let k = 1; ; k++) {
    try {
      const r = await fetch(OKX + p, { headers: { "User-Agent": "btc-cyclus-paperbot" } });
      if (!r.ok) throw new Error("HTTP " + r.status);
      const j = await r.json(); if (j.code !== "0") throw new Error("OKX " + j.code + " " + j.msg);
      return j.data;
    } catch (e) { if (k >= tries) throw e; await wait(1500 * k); }
  }
}
let BAR = "30m", OIP = "30m"; // wordt gezet uit bot.js (TF)
async function candles(n) { // gesloten basiskaarsen (30m), oudste eerst
  const out = new Map(); let after = "";
  for (let p = 0; p < Math.ceil(n / 100) + 1 && out.size < n; p++) {
    const L = await okx(`/market/history-candles?instId=${INST}&bar=${BAR}&limit=100${after ? "&after=" + after : ""}`);
    if (!L.length) break;
    for (const r of L) if (r[8] === "1") out.set(+r[0], { t: +r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[6] });
    after = L[L.length - 1][0]; await wait(150);
  }
  return [...out.values()].sort((a, b) => a.t - b.t);
}
async function openInterest(fromTs) { // OI in BTC per basiskaars
  const m = new Map(); let end = "";
  for (let p = 0; p < 12; p++) {
    const L = await okx(`/rubik/stat/contracts/open-interest-history?instId=${INST}&period=${OIP}&limit=100${end ? "&end=" + end : ""}`);
    if (!L.length) break;
    for (const r of L) m.set(+r[0], +r[2]);
    const oldest = +L[L.length - 1][0]; if (oldest <= fromTs) break;
    end = String(oldest - 1); await wait(250);
  }
  return m;
}
async function ntfy(title, body, tags) {
  const topic = (process.env.NTFY_TOPIC || "").trim(); if (!topic) return;
  try { await fetch("https://ntfy.sh/" + topic, { method: "POST", body, headers: { Title: title, Tags: tags || "", Click: SITE } }); } catch (e) { console.log("ntfy mislukt:", e.message); }
}

(async () => {
  // bot.js laden zonder browser
  const store = {}, window = {}, document = { getElementById: () => null, visibilityState: "hidden", addEventListener() {} };
  const localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; }, removeItem() {} };
  new Function("window", "document", "localStorage", fs.readFileSync(path.join(__dirname, "..", "bot.js"), "utf8"))(window, document, localStorage);
  const K = window.BOTCORE, B = K.B;
  K.VENUES.bybit = "OKX USDT"; // funding komt hier van OKX
  const TFMS = K.TF * 60e3; BAR = OIP = K.TF === 60 ? "1H" : K.TF + "m";

  let st = null; try { st = JSON.parse(fs.readFileSync(FILE, "utf8")); } catch (e) {}
  if (process.env.RESET === "true") { st = null; console.log("Reset gevraagd: alle trades en de open positie gewist"); }
  if (!st || !st.bal) { st = K.fresh(); console.log("Nieuwe bot met 1.000 USDT"); }
  const before = { pos: st.pos ? st.pos.t : null, tr: st.trades[0] ? st.trades[0].t1 : null, reg: st.lastDec ? st.lastDec.reg : null };

  const now = Date.now(), from = (st.lastTs || now) - 420 * TFMS;
  const [C, oi, fh, fr] = await Promise.all([
    candles(2950), openInterest(from).catch((e) => { console.log("OI mislukt:", e.message); return new Map(); }),
    okx(`/public/funding-rate-history?instId=${INST}&limit=100`).catch(() => []), okx(`/public/funding-rate?instId=${INST}`).catch(() => [])]);
  if (C.length < 2000) throw new Error("te weinig kaarsen: " + C.length);
  B.C = C; B.oi = oi;
  B.fund = fh.map((x) => [Math.floor(+x.fundingTime / 1000) * 1000, +x.fundingRate]).sort((a, b) => a[0] - b[0]);
  B.fundV = {}; B.live = { f: fr[0] ? +fr[0].fundingRate : null, p: C[C.length - 1].c };
  B.st = st;
  K.processCandles();
  st = B.st;
  st.src = "okx";
  st.srv = { ran: Date.now(), last: C[C.length - 1].t, next: Math.ceil((Date.now() + 60e3) / TFMS) * TFMS + 6 * 60e3 };
  fs.writeFileSync(FILE, JSON.stringify(st));

  // meldingen
  const pos = st.pos, last = st.trades[0], d = st.lastDec, fp = (p) => "$" + Math.round(p).toLocaleString("nl-BE");
  const sg = (v) => (v >= 0 ? "+" : "−") + Math.abs(v).toFixed(2).replace(".", ",");
  if (last && last.t1 !== before.tr) await ntfy(`Paper bot: ${last.side} gesloten ${sg(last.pnl)} USDT`, `${last.how} · ${fp(last.entry)} → ${fp(last.exit)} · balans ${st.bal.toFixed(2).replace(".", ",")} USDT`, last.pnl >= 0 ? "white_check_mark" : "x");
  if (pos && pos.t !== before.pos) await ntfy(`Paper bot: ${pos.side} ${pos.lev}× geopend @ ${fp(pos.entry)}`, `Stop ${fp(pos.sl)} · marge ${pos.margin.toFixed(2).replace(".", ",")} USDT`, pos.side === "LONG" ? "chart_with_upwards_trend" : "chart_with_downwards_trend");
  if (d && before.reg != null && d.reg !== before.reg) await ntfy(`Paper bot: trend (1u-kaart) naar ${d.act}`, d.why, "arrows_counterclockwise");
  console.log(`OK · ${C.length} kaarsen tot ${new Date(C[C.length - 1].t).toISOString()} · balans ${st.bal.toFixed(2)} · ${pos ? pos.side + " " + pos.lev + "× @ " + pos.entry : "geen positie"} · ${d ? d.act + " " + d.comp : ""}`);
})().catch((e) => { console.error("Fout:", e.stack || e); process.exit(1); });
