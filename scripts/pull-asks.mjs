// Live eBay listings (asking prices, not sales) through the eBay Browse API, written into the deployed site only.
// eBay API License rules this follows (developer.ebay.com/products/license, checked Dec 2026):
//   §8.1(c)    listing data shown must be no more than 6 hours older than eBay → refreshed hourly; the app hides it after 6.
//   §8.1(b)(1) delete eBay content once it is no longer on eBay → the file is rebuilt from scratch each run and never committed.
//   §8.1(b)(2) eBay content kept visually separate from non-eBay content → its own section in the app.
//   §9.5       no using eBay content to suggest or model prices → never fed into values, indexes or comps.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
const OUT = process.argv[2] || '_site/data/ebay-asks.json';
const ID = (process.env.EBAY_CLIENT_ID || '').trim(), SECRET = (process.env.EBAY_CLIENT_SECRET || '').trim();
const CATEGORY = '261328'; // Sports Trading Card Singles
await mkdir(dirname(OUT), { recursive: true });
const empty = async (why) => { console.log(why); await writeFile(OUT, JSON.stringify({ fetchedAt: null, note: why, items: [] })); process.exit(0); };
if (!ID || !SECRET) await empty('No eBay keys; no live listings.');

const readJson = async (p, d) => { try { return JSON.parse(await readFile(p, 'utf8')); } catch { return d; } };
const searches = (await readJson('config/watchlist.json', { searches: [] })).searches.slice();
const ix = await readJson('site/indexes.json', {});
for (const [sport, list] of Object.entries(ix.sports || {})) for (const c of list) for (const q of c.queries || [c.player])
  if (!searches.some(w => w.query.toLowerCase() === q.toLowerCase())) searches.push({ player: c.player, sport, query: q });

const tok = await fetch('https://api.ebay.com/identity/v1/oauth2/token', {
  method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Basic ' + Buffer.from(`${ID}:${SECRET}`).toString('base64') },
  body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'https://api.ebay.com/oauth/api_scope' }),
});
if (!tok.ok) await empty(`eBay token failed (${tok.status}); no live listings.`);
const { access_token } = await tok.json();

const items = new Map(), now = Date.now();
for (const w of searches) {
  const u = new URL('https://api.ebay.com/buy/browse/v1/item_summary/search');
  u.searchParams.set('q', w.query); u.searchParams.set('category_ids', CATEGORY); u.searchParams.set('limit', '200');
  u.searchParams.set('filter', 'buyingOptions:{FIXED_PRICE|AUCTION},deliveryCountry:US,priceCurrency:USD');
  const res = await fetch(u, { headers: { Authorization: `Bearer ${access_token}`, 'X-EBAY-C-MARKETPLACE-ID': 'EBAY_US' } });
  if (!res.ok) { console.log(`::warning::Browse "${w.query}" HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`); if (res.status === 401 || res.status === 403) break; continue; }
  const j = await res.json();
  const last = w.player.split(' ').slice(-1)[0].toLowerCase();
  for (const it of j.itemSummaries || []) {
    if (!String(it.title || '').toLowerCase().includes(last)) continue;
    const auction = (it.buyingOptions || []).includes('AUCTION');
    const p = auction && it.currentBidPrice ? it.currentBidPrice : it.price;
    const price = parseFloat(p && p.value);
    if (!(price > 0) || (p.currency && p.currency !== 'USD')) continue;
    if (it.itemEndDate && Date.parse(it.itemEndDate) < now) continue;
    items.set(it.itemId, { itemId: it.itemId, title: it.title, player: w.player, price, kind: auction ? 'auction' : 'fixed',
      bestOffer: (it.buyingOptions || []).includes('BEST_OFFER'), bids: it.bidCount ?? null, endsAt: it.itemEndDate || null, url: it.itemWebUrl || '',
      image: (it.thumbnailImages && it.thumbnailImages[0] && it.thumbnailImages[0].imageUrl) || (it.image && it.image.imageUrl) || '' });
  }
  await new Promise(r => setTimeout(r, 150));
}
await writeFile(OUT, JSON.stringify({ fetchedAt: new Date().toISOString(), items: [...items.values()] }));
console.log(`Live eBay listings: ${items.size} from ${searches.length} searches.`);
