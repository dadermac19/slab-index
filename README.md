# Slab Index

Sports card values built from data: grade multiples (Raw, PSA 6–10 vs PSA 9), parallel multiples (/199 … /1 vs Base), and a comp-based valuation that translates every sale of a player into the card you're pricing. Every estimate shows its comps and how each method is blended.

## Tools (right-side menu, three lines in the header)
- **Trade analyzer**: put cards (any grade, quantity) and cash on both sides; values each card with the comp model and says who wins on value today, with the chance of coming out ahead, plus player trend and liquidity per side.
- **Profit scenarios**: pick a card and what you paid, then move levers (player performance in units of that player's own price swings, sport market move through the player's beta, award, injury, grade premium, hold time, fees). Shows profit, ROI, annualised return, 80% range and chance of profit.
- **Slab history** (`#slab`): every past sale of one exact slab, by cert number.

## Indexes tab
Four indexes behind one switch, each with a chart, ranges and a dropdown:
- **Grades**: any grade vs any other (PSA 10 vs PSA 9, vs Raw, vs other graders).
- **Parallels**: any version vs any other by print run (/49 vs /149, Silver vs Base), across all sets or one set. Compared inside the same player and set after removing grade and price trend; needs 3+ sales of each version, otherwise it falls back to the print-run curve and says so.
- **Sports and Players**: one index per player and per sport (Soccer, Basketball, Football, Baseball, Hockey), weighted by price, volume or equally, built either from all versions of a player's cards (grade/parallel adjusted, so 1/1s count) or only from repeat sales of the identical card. Player view splits base vs numbered vs /10-and-under incl. 1/1.

## Investor tools
- **Watchlist & price alerts** (star on any card, star in the header): alert when the value goes above or below a price, when a copy sells a set percent under value, or on every new sale. Checked whenever the app opens and new sales load; optional device notifications. Saved with the collection (account or this device).
- **Grading ROI** (`#grading`): raw value vs the expected net value after grading at PSA, BGS, SGC or CGC, using this card's own grade values, editable grade odds (condition presets are guesses until population data is connected), grading fee, shipping and selling fees. Shows chance grading beats raw, the break-even gem rate, and the best raw cards to grade in the data.
- **Risk & liquidity** (card page): liquidity score from sales per week, typical wait to sell, 1-year return vs market, yearly swing, worst drop, beta, how far single sales scatter around value, and a compare toggle on the chart (player index or market index).
- **Portfolio** (Collection): risk panel (return vs market, swing, beta, worst drop, bad-month loss, value-weighted liquidity, share in thin cards, concentration), realized gains from recorded sales, and CSV export.
- All of these use sold prices only. eBay asks are never used (eBay API License §9.5).

## Where the data comes in
`site/data.js` is the only file that loads data. The screens in `index.html` call `SlabData.loadSales()` and the other loaders and never fetch anything themselves. To swap or add a sold-price source, edit `SALES_FEEDS` there: give a feed a `url`, or a `load()` function. Rows use the shape documented in `scripts/lib/sales.mjs`. The owner's private store (`site/private.js`) is one of those feeds and stays off without a sign-in (Data sources → Owner sign-in). While signed in, every import is also copied to the permanent archive, and archived sales feed the indexes; a sale that is in several places is counted once.

The Scan tab reads a slab's QR code or barcode from a photo on the device (`vendor/zxing.min.js`, Apache 2.0, loaded only when needed).

## How it runs
- `site/` is the whole website (static). `engine.js` holds the model; `index.html` the app.
- GitHub Pages serves it (`.github/workflows/pages.yml`).
- A nightly Action (`.github/workflows/nightly.yml`) pulls eBay sold listings for the searches in `config/watchlist.json` and saves them to `site/data/pulled-sales.json`. It does nothing until the repo has `EBAY_CLIENT_ID` and `EBAY_CLIENT_SECRET` secrets and eBay has approved the app for the Marketplace Insights API.
- You can also paste sold listings on the site's Import page (Data sources → Add sales yourself). Visitors never need to. On Pages those are kept in your browser.
- The site runs on real sales only (no simulated players). `site/indexes.json` lists the players and named cards of each sport index; the sales pull fetches those cards first.

## Comps and cert lookup
- **How we got it** (from *Our value* on the card page): the blend by group, every sale used with its adjustments and weight, the ratios behind it, and an accuracy report. The report (`site/accuracy.js`) runs in the browser on the real sales that are loaded: it values the last two weeks of sales using only earlier ones, and shows no number below 30 test sales.
- **Comps** (card page and Scan). The card page leads with a graph of that card's own sales, then the price now, then our value. The list is: every real sale of that exact card and grade, from every source, with the market, sale type (auction with bid count, Buy It Now, Best Offer accepted), cert number and a link. Filter by source. The same sale reported by two sources is counted once (matched by eBay item id, or cert + day + price).
- **Best Offer**: the price is what the buyer paid. If only the asking price is known, the sale is listed but left out of the median and the value.
- **Cert lookup**: type a PSA, BGS, SGC or CGC cert number on Scan (or open `#cert/BGS:0012345678`). Shows the card, grade, population, BGS subgrades (filled into the value), any earlier sales of that exact slab, and a link to the grader's own verification page. Certs not looked up yet get a "Request lookup" button, which opens a GitHub issue that the `Cert lookups` workflow answers.
- Jobs: `scripts/cert-lookup.mjs` (PSA Cert API via `PSA_API_KEY`, 25 free calls a day; all four graders via GemRate `GEMRATE_API_KEY`), `scripts/pull-comps.mjs` (sources in `config/sources.json`: SellerComps for eBay with accepted offers, CardHobby, Goldin and PSA sales-by-grade, off until approved, key `SELLERCOMPS_API_KEY`; SportsCardsPro guide values, key `SPORTSCARDSPRO_TOKEN`). Tests: `node --test test/*.test.mjs`.

## Free sold data (eBay's sold API is partners-only)
- **Community sales**: Import page → *Share with everyone* opens the `Submit sales` issue form, prefilled. The `Community sales` workflow parses it (same parser as Import), de-duplicates, and adds it to `site/data/community-sales.json`. Owner and collaborator submissions go in automatically; anyone else's once a maintainer adds the `approved` label.
- **Live eBay listings** (`scripts/pull-asks.mjs`, Browse API): asking prices and current bids, rebuilt at every deploy (hourly) and never committed. eBay's API License forbids using them to model prices (§9.5), wants them kept apart from other data and under 6 hours old (§8.1), and requires deleting ended listings, so ended prices are not captured.
- **The Card API** (`scripts/sources/thecardapi.mjs`): free tier of sold rows; off in `config/sources.json` until approved; key `THECARDAPI_KEY`.

## Adding API keys
Repo Settings → Secrets and variables → Actions → New repository secret. Never commit keys.

## Brand
Logo files are in `brand/` (`slab-index-logo-light.png`, `slab-index-logo-dark.png`).
