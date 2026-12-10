# Slab Index

Sports card values built from data: grade multiples (Raw, PSA 6–10 vs PSA 9), parallel multiples (/199 … /1 vs Base), and a comp-based valuation that translates every sale of a player into the card you're pricing. Every estimate shows its comps and how each method is blended.

## Tools (right-side menu, three lines in the header)
- **Trade analyzer**: put cards (any grade, quantity) and cash on both sides; values each card with the comp model and says who wins on value today, with the chance of coming out ahead, plus player trend and liquidity per side.
- **Profit scenarios**: pick a card and what you paid, then move levers (player performance in units of that player's own price swings, sport market move through the player's beta, award, injury, grade premium, hold time, fees). Shows profit, ROI, annualised return, 80% range and chance of profit.
- **Player & sport indexes**: one index per player and per sport (Soccer, Basketball, Football, Baseball, Hockey), weighted by price, volume or equally, built either from all versions of a player's cards (grade/parallel adjusted, so 1/1s count) or only from repeat sales of the identical card. Player view splits base vs numbered vs /10-and-under incl. 1/1.

## How it runs
- `site/` is the whole website (static). `engine.js` holds the model; `index.html` the app.
- GitHub Pages serves it (`.github/workflows/pages.yml`).
- A nightly Action (`.github/workflows/nightly.yml`) pulls eBay sold listings for the searches in `config/watchlist.json` and saves them to `site/data/pulled-sales.json`. It does nothing until the repo has `EBAY_CLIENT_ID` and `EBAY_CLIENT_SECRET` secrets and eBay has approved the app for the Marketplace Insights API.
- You can also paste sold listings on the site's Import page. On Pages those are kept in your browser.
- The site runs on real sales only (no simulated players). `site/indexes.json` lists each sport index's players; the nightly pull searches all of them.

## Adding API keys
Repo Settings → Secrets and variables → Actions → New repository secret. Never commit keys.
