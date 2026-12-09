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

Onderaan de Live-tab draait een gesimuleerde trading bot (`bot.js`) op 1-uurskaarsen van Bybit BTCUSDT.P. Er worden **geen echte orders** geplaatst.

- **5 subagenten** geven elk een score van −100 tot +100: Trend (EMA 20/50/200, Supertrend, ADX), Momentum (RSI, MACD, Stoch RSI, ROC), Volume (OBV, volumepieken, VWAP, delta), Liquidaties (geschatte clusters uit OI-opbouw + echte liquidaties via websocket) en Funding/OI (funding telt enkel bij extreme waarden).
- **Hoofdagent**: gewogen totaalscore; LONG/SHORT vanaf ±30 met minstens 3 van 5 agents akkoord, alleen in de richting van een duidelijke dagtrend (EMA20/EMA50 > 2% uit elkaar) en bij ADX ≥ 20. Anders WAIT. Hefboom 3× (score 30+), 5× (45+) of 7× (60+).
- **Risico**: start 1.000 USDT, 2,5% risico per trade, stop 3× ATR, TP1 1,5R (33% + stop naar break-even), TP2 3R (25%), rest trailing 3× ATR. Instap en stops als market-order (taker 0,055%), TP1/TP2 als limietorder (maker 0,02%), funding wordt meegerekend. Per trade kiest de bot het contract met de goedkoopste funding voor zijn kant (Bybit USDT, Bybit USDC/BTCPERP of Binance BTCUSDT); in de backtest −17% fundingkosten. Een pullback-instap met limietorder (0–1,5× ATR) is getest maar was gemiddeld niet beter: de sterkste bewegingen komen vaak niet terug en worden dan gemist.
- **Backtest**: in losse periodes van 2 maanden leek het goed (+18% gemiddeld over 9 periodes), maar op 5 nieuwe periodes en in één doorlopende test (sept 2020 – dec 2026) blijft er weinig over: +10% totaal bij 2,5% risico (−14% bij 5%), max daling 59%. Winst vooral in 2020–2021. Een range-strategie (mean reversion bij neutrale dagtrend) is getest, verloor in elke variant en staat uit (`RG.on = false`). Ook handelen tussen de twee grootste geschatte liquidatieclusters (instap na een sweep van een cluster, doel het cluster aan de overkant, `RG.type = "liq"`) verloor in alle 7 geteste varianten.
- De status staat in `localStorage` van het toestel. De bot draait als de app open is en speelt bij het openen de gemiste uren na.
