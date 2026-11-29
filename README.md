# Slab Index

Sports card values built from data: grade multiples (Raw, PSA 6–10 vs PSA 9), parallel multiples (/199 … /1 vs Base), and a comp-based valuation that translates every sale of a player into the card you're pricing. Every estimate shows its comps and how each method is blended.

## How it runs
- `site/` is the whole website (static). `engine.js` holds the model; `index.html` the app.
- GitHub Pages serves it (`.github/workflows/pages.yml`).
- A nightly Action (`.github/workflows/nightly.yml`) pulls eBay sold listings for the searches in `config/watchlist.json` and saves them to `site/data/pulled-sales.json`. It does nothing until the repo has `EBAY_CLIENT_ID` and `EBAY_CLIENT_SECRET` secrets and eBay has approved the app for the Marketplace Insights API.
- You can also paste sold listings on the site's Import page. On Pages those are kept in your browser.
- `sample-sales.json` is a simulated market of fictional players, used only for the demo mode.

## Adding API keys
Repo Settings → Secrets and variables → Actions → New repository secret. Never commit keys.
