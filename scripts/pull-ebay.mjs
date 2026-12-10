// Nightly pull of eBay sold listings through the Marketplace Insights API (limited release:
// works only after eBay approves the app). Needs repo secrets EBAY_CLIENT_ID and EBAY_CLIENT_SECRET.
// Writes site/data/pulled-sales.json; titles are parsed in the browser by engine.js.
import { readFile, writeFile } from 'node:fs/promises';

const ID = (process.env.EBAY_CLIENT_ID || '').trim(), SECRET = (process.env.EBAY_CLIENT_SECRET || '').trim();
// Shape check only (never prints the keys): Production App IDs look like Name-App-PRD-xxxxxxxx-xxxxxxxx,
// Production Cert IDs start with PRD-. Sandbox keys contain SBX instead.
const shape = (v) => `${v.length} chars, ${/PRD/.test(v) ? 'Production' : /SBX/.test(v) ? 'SANDBOX' : 'no PRD/SBX marker'}${/\s/.test(v) ? ', contains spaces' : ''}`;
if (ID && SECRET) console.log(`eBay keys: client id ${shape(ID)}; client secret ${shape(SECRET)}`);
const OUT = 'site/data/pulled-sales.json';
const CATEGORY = '261328'; // Sports Trading Card Singles
if (!ID || !SECRET) { console.log('No eBay keys set; skipping pull.'); process.exit(0); }

const watch = JSON.parse(await readFile('config/watchlist.json', 'utf8'));
// Every index constituent (site/indexes.json) is searched too, by player name, across all their cards.
try {
  const ix = JSON.parse(await readFile('site/indexes.json', 'utf8'));
  for (const [sport, list] of Object.entries(ix.sports || {})) for (const c of list) for (const q of c.queries || [c.player])
    if (!watch.searches.some(w => w.query.toLowerCase() === q.toLowerCase())) watch.searches.push({ player: c.player, sport, query: q, maxResults: 1000, mustContain: c.player.split(' ').slice(-1)[0] });
} catch (e) { console.log('::warning::Could not read site/indexes.json: ' + e.message); }
let store = { updatedAt: '', sales: [] };
try { store = JSON.parse(await readFile(OUT, 'utf8')); } catch {}
const seen = new Set(store.sales.map(s => s.itemId + '|' + s.date));

const tokRes = await fetch('https://api.ebay.com/identity/v1/oauth2/token', {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Basic ' + Buffer.from(`${ID}:${SECRET}`).toString('base64') },
  body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'https://api.ebay.com/oauth/api_scope/buy.marketplace.insights' }),
});
if (!tokRes.ok) {
  console.log('::warning::eBay token request failed (' + tokRes.status + '): ' + (await tokRes.text()).slice(0, 300));
  // Same keys, basic scope: tells a wrong key pair (fails here too) from a missing Marketplace Insights grant (works here).
  const basic = await fetch('https://api.ebay.com/identity/v1/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Basic ' + Buffer.from(`${ID}:${SECRET}`).toString('base64') },
    body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'https://api.ebay.com/oauth/api_scope' }),
  });
  console.log(basic.ok ? '::warning::The keys work for eBay\'s basic scope, so the app is missing Marketplace Insights access.' : '::warning::The keys fail even for the basic scope (' + basic.status + '), so the App ID / Cert ID pair is wrong, from Sandbox, or the Production keyset is not enabled yet.');
  process.exit(0);
}
const { access_token } = await tokRes.json();

let added = 0;
for (const w of watch.searches) {
  for (let offset = 0; offset < (w.maxResults || 200); offset += 50) {
    const url = new URL('https://api.ebay.com/buy/marketplace_insights/v1_beta/item_sales/search');
    url.searchParams.set('q', w.query); url.searchParams.set('category_ids', CATEGORY);
    url.searchParams.set('limit', '50'); url.searchParams.set('offset', String(offset));
    const res = await fetch(url, { headers: { Authorization: `Bearer ${access_token}`, 'X-EBAY-C-MARKETPLACE-ID': 'EBAY_US' } });
    if (res.status === 403) { console.log('::warning::eBay has not granted Marketplace Insights access to this app yet; skipping.'); process.exit(0); }
    if (!res.ok) { console.error('Search failed', w.query, res.status, await res.text()); break; }
    const j = await res.json();
    const items = j.itemSales || [];
    for (const it of items) {
      const price = parseFloat(it.lastSoldPrice?.value);
      const date = (it.lastSoldDate || '').slice(0, 10);
      const key = it.itemId + '|' + date;
      if (!price || !date || seen.has(key) || (it.lastSoldPrice?.currency && it.lastSoldPrice.currency !== 'USD')) continue;
      if (w.mustContain && !String(it.title || '').toLowerCase().includes(w.mustContain.toLowerCase())) continue;
      seen.add(key); added++;
      store.sales.push({ itemId: it.itemId, date, price, title: it.title, player: w.player, sport: w.sport || '', url: it.itemWebUrl || '', source: 'eBay' });
    }
    if (items.length < 50) break;
    await new Promise(r => setTimeout(r, 300));
  }
}
const cutoff = new Date(Date.now() - 400 * 864e5).toISOString().slice(0, 10);
store.sales = store.sales.filter(s => s.date >= cutoff);
store.updatedAt = new Date().toISOString();
await writeFile(OUT, JSON.stringify(store));
console.log(`Added ${added} sales; ${store.sales.length} stored.`);
