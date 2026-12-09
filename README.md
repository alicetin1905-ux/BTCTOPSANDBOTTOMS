# BTC Cyclus — webapp voor de 4-jarige bitcoin-cyclus

Mobiele webapp (installeerbaar op je gsm) die toont waar we staan in de 4-jarige BTC-cyclus.

## Wat zit erin

| Tab | Inhoud |
|---|---|
| **Nu** | Live prijs, cyclusklok (dag X sinds halving), fase, ATH en daling, voorlopige bodem, vergelijking met vorige cycli |
| **Grafiek** | Volledige historiek sinds 2010 (log-schaal) met alle cyclus-ATH's, tussentijdse ATH's, cyclusbodems, halvings, de vensters van 500 dagen vóór en na elke halving, en nieuwsgebeurtenissen. Knijpen om te zoomen, tikken voor uitleg |
| **Halvings** | Alle cycli over elkaar (prijs t.o.v. halvingdag) + per halving de datum en prijs op H−500, H en H+500 |
| **Tijdlijn** | Alle gebeurtenissen (stijging/daling) met prijs en effect na 30 dagen |
| **Log** | Wekelijks logboek van elke update |

## Bestanden

- `update.py`: haalt de data op en rekent alles opnieuw uit (alleen de standaardbibliotheek van Python)
- `data/events.json`: **zelf aan te vullen** lijst met belangrijke gebeurtenissen (`pos` = stijging, `neg` = daling, `neu` = neutraal)
- `data/prices.json`, `summary.json`, `events_enriched.json`, `log.json`: aangemaakt door het script
- `logs/update.log`: één regel per update
- `logs/weekly_history.csv`: één rij per update (open in Excel/Numbers)
- `logs/snapshots/DATUM.json`: volledige momentopname per update

## Bronnen

- Prijzen: blockchain.info (gemiddelde dagprijs over grote beurzen, sinds 18 aug 2010)
- Blokhoogte en bloktijd: mempool.space
- Live prijs in de app: Bybit BTCUSDT.P (perpetual, elke 15 s), met CoinGecko als reserve
- Top en bodem van de huidige cyclus: echte intraday-waarden op Bybit BTCUSDT.P (laatste waarden bewaard in `data/bybit_cycle.json`). De app haalt ze bij het openen ook zelf op en past een nieuwe low meteen overal aan

Dit zijn dagprijzen, dus de ATH's liggen iets lager dan de intraday-pieken (bv. $124.777 i.p.v. ~$126.000 op 6–7 okt 2025).

## Lokaal draaien

```bash
python3 update.py
python3 -m http.server 8765
```

Open daarna http://localhost:8765.

## Wekelijkse update

**Optie A: GitHub Pages (aanbevolen, werkt ook als je Mac uit staat)**
Push deze map naar een GitHub-repository en zet daarna **Settings → Pages → Deploy from branch → main / (root)** aan.
De workflow `.github/workflows/weekly-update.yml` draait dan elke maandag, werkt de data bij en bewaart het logboek in de repository.
Op je gsm open je `https://<gebruiker>.github.io/<repo>/` en kies je *Zet op beginscherm*.

**Optie B: op je Mac (launchd)**

```bash
cp launchd/be.btccyclus.weekly.plist ~/Library/LaunchAgents/ && launchctl load ~/Library/LaunchAgents/be.btccyclus.weekly.plist
```

Dit draait elke maandag om 09:00. macOS kan achtergrondprocessen de toegang tot `~/Documents` weigeren. Gebeurt dat, geef Python dan *Volledige schijftoegang* in Systeeminstellingen, of verplaats de map.

## Hoe worden toppen en bodems bepaald?

- **Cyclus-ATH**: een all-time high die minstens 365 dagen niet gebroken werd (of nog steeds staat)
- **Tussentijdse ATH**: een ATH waarna de prijs minstens 25% daalde voordat er een nieuwe ATH kwam
- **Cyclusbodem**: de laagste prijs tussen twee cyclus-toppen (voor de huidige cyclus: intraday-low op Bybit BTCUSDT.P, net als de top). Voor de huidige cyclus blijft die *voorlopig* tot er 180 dagen geen lagere prijs meer kwam
- **Fase**: gebaseerd op het aantal dagen sinds de halving, vergeleken met de vorige cycli

Historische patronen zijn geen garantie. Dit is geen financieel advies.

## Extra analyses (december 2026)

- **Onverklaarde bewegingen:** elke weekbeweging van ≥ 15% sinds 2024 zonder gebeurtenis binnen ±10 dagen
  verschijnt in de tijdlijn (filter "⚠️ Onverklaard"), in het logboek en in `logs/update.log`.
  Voeg dan een regel toe aan `data/events.json`.
- **Dagbereik per gebeurtenis:** intraday hoog/laag van Bybit BTCUSDT.P (vanaf maart 2020) of Bitstamp
  (vanaf 2011), bewaard in `data/ohlc_daily.json`. Kan GitHub Bybit niet bereiken, dan gebruikt de app
  de cache, en bij het openen haalt de app recente Bybit-kaarsen zelf op.
- **Daling vanaf de top:** alle cycli uitgelijnd op hun eigen top (Cyclus-tab).
- **Indicatoren:** Mayer-multiple, prijs ÷ 200-weeks gemiddelde en Pi Cycle Top, berekend in de app uit
  de dagprijzen. Op de Cyclus-tab ook als lagen (200W-gem., Pi Cycle).

## Meldingen, echte weekkaarsen, MVRV en sentiment

- **Weekkaarsen** komen uit echte dagkaarsen (`data/weekly.json`): Bybit .P vanaf 2020, Bitstamp vanaf 2011,
  daarvoor daggemiddelden. De app vult recente weken aan met verse Bybit-kaarsen.
- **Realized price en MVRV** (CoinMetrics community-API) in `data/onchain.json`: lijn in de week- en
  hoofdgrafiek, en kaart bij de indicatoren.
- **Sentiment:** Fear & Greed-historiek (`data/sentiment.json`, alternative.me). Funding rate en open
  interest haalt de app live van Bybit.
- **Meldingen via ntfy:** installeer de app *ntfy* en abonneer je op je eigen topic (server ntfy.sh).
  Zet datzelfde topic als repository-geheim `NTFY_TOPIC` (Settings → Secrets and variables → Actions).
  De weekupdate stuurt een samenvatting, plus aparte meldingen bij een nieuwe cycluslow, nieuwe ATH,
  zonewissel van een indicator of een onverklaarde grote beweging. `daily_check.py` (workflow
  "Dagelijkse BTC-check", 07:00 en 19:00 Belgische wintertijd) meldt tussendoor een nieuwe cycluslow,
  nieuwe ATH of een beweging van ≥ 7% in 24 uur. Zonder geheim worden er geen meldingen verstuurd.

## Paper Trade Bot (Live-tab)

Onderaan de Live-tab draait een gesimuleerde trading bot (`bot.js`) op 30-minutenkaarsen van Bybit BTCUSDT.P. Er worden **geen echte orders** geplaatst.

- **Schakelaar LONG / SHORT / WAIT** op de 1-uurskaart: EMA20 > 0,15% boven EMA50 en slot boven EMA50 = LONG, omgekeerd = SHORT, anders WAIT. Telkens op basis van de laatst afgesloten 1u-kaars. De 5 agents rekenen op 30m-kaarsen en beslissen elk half uur. (Eerder: 12-uurskaart met 1% drempel en stop 2,5×, daarna 6-uurskaart met 0,5% en stop 3×, daarna 2-uurskaart met 0,3% en stop 4×.)
- **Per stand**: LONG = long vasthouden, SHORT = short vasthouden, WAIT = geen positie. Stop en meeschuivende stop op 5× de 1u-ATR; wisselt de schakelaar, dan gaat de positie dicht.
- **Risico**: start 1.000 USDT, 10× hefboom, grootte zo dat een stop 5% van de balans kost (stop altijd vóór de liquidatieprijs). Taker-fee 0,055% en funding (via het contract met de goedkoopste funding: Bybit USDT, Bybit USDC of Binance).
- **De 5 agents** (trend, momentum, volume, liquidaties, funding/OI) bepalen mee óf er ingestapt wordt: alleen als hun gewogen totaalscore in de richting van de schakelaar wijst (long ≥ 0, short ≤ 0). Uitstappen gebeurt door de stop of de schakelaar. Getest: drempel −20, 0 en 10 geven alle drie +170–200%; vanaf 20 wordt het slechter (+73–104%).
- **1u-schakelaar + 30m-agents (actief), backtest sept 2020 – dec 2026** (30m-data van Bybit): +333%, max daling 61%, ~295 trades per jaar, per jaar 2020 +80% · 2021 +23% · 2022 −38% · 2023 +101% · 2024 +91% · 2025 −39% · 2026 +33%. Gekozen uit een raster van 60 combinaties (stop 2–8×, drempel 0–2%): rond 4,5–6× en 0,15–0,2% liggen alle buren tussen +190% en +367%; met stop 2–3× verliest elke drempel geld (3× / 0,5%: −95%); met 1–1,25% drempel is het rustiger (6× / 1,25%: +100%, daling 37%).
- **2u-schakelaar (1u-agents), backtest sept 2020 – dec 2026**: +77%, max daling 65%, ~150 trades per jaar, per jaar 2020 +99% · 2021 +21% · 2022 −47% · 2023 +60% · 2024 +35% · 2025 −47% · 2026 +23%. Andere 2u-varianten: stop 3× verliest geld (−29% tot −55%); stop 4× met 0,5% drempel +63%, met 1,5% +56% (daling 36%).
- **6u-schakelaar, backtest sept 2020 – dec 2026**: +217%, max daling 46%, ~65 trades per jaar, per jaar 2020 +64% · 2021 −10% · 2022 −26% · 2023 +105% · 2024 +37% · 2025 −24% · 2026 +36%; sinds 2023 +188% (12u: +50%). Gevoelig voor de instellingen: 6u met 0,7% drempel +50%, met 1% +65%, met stop 2,5× +88%, met 3,5× +178%.
- **Vorige 12u-schakelaar, doorlopende backtest sept 2020 – dec 2026**: +144%, max daling 41%, ~40 trades per jaar (met 3× en 20–50% marge: +173%, daling 39%; 10× met 20–50% marge: −1%, daling 94%; zonder agents: +129%, max daling 51%; met 2,5% risico zonder margegrenzen: +66%, max daling 26%), ~54 trades per jaar, winst in 5 van de 7 jaren. Beide helften (2020–2022 en 2023–nu) winstgevend, en ook met een 8u- of 16u-schakelaar of een andere stop blijft het positief.
- **Wat getest is en niet werkte**: de agents als beslissers (15m en 1u, met en zonder dag-trendfilter), pullback- en uitbraak-instappen, limietorder-instappen, drie range-strategieën (Bollinger, 20-dagenrange, tussen liquidatieclusters) en schakelaars op de 4u-kaart (te veel ruis). De oude code staat nog in `bot.js` (`SWITCH.on = false` voor de agent-versie, `RG` voor range).
- **Draait op de server**: elk half uur (3 en 33 minuten na het uur) via GitHub Actions (`.github/workflows/paperbot.yml` → `server/run.js`), met exact dezelfde regels uit `bot.js`. Bybit en Binance blokkeren de servers van GitHub, daarom komt de data op de server van OKX (BTC-USDT-SWAP: 30m-kaarsen, open interest per 30 min, funding). De status staat als `bot.json` op de branch `bot-state` (telkens één commit, geen geschiedenis); de app leest die en toont de live Bybit-prijs erbovenop. Bij elke trade en bij een wissel van de 1u-trend komt er een ntfy-melding (geheim `NTFY_TOPIC`). Gemiste of vertraagde runs worden bij de volgende run nagespeeld.
- Opnieuw beginnen: verwijder de branch `bot-state`; de volgende run start weer met 1.000 USDT. Zolang de server nog niet gedraaid heeft, rekent de app zelf (status in `localStorage`).
