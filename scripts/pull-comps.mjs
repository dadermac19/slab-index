// Nightly multi-source comps job. Writes:
//   site/data/comps-sales.json   completed sales from every enabled source, one row shape, de-duplicated
//   site/data/guide-prices.json  SportsCardsPro guide values (benchmark only)
// Sources and switches: config/sources.json. Keys: repo secrets only (never in the page).
// The eBay Marketplace Insights pull stays in scripts/pull-ebay.mjs; the site de-duplicates across both files by eBay item id.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dedupe } from './lib/sales.mjs';
import * as SC from './sources/sellercomps.mjs';
import * as SCP from './sources/sportscardspro.mjs';

const OUT = 'site/data/comps-sales.json', GUIDE = 'site/data/guide-prices.json', STATE = 'site/data/comps-state.json';
const readJson = async (p, d) => { try { return JSON.parse(await readFile(p, 'utf8')); } catch { return d; } };
const cfg = await readJson('config/sources.json', {});
await mkdir('site/data', { recursive: true });

// Searches: the watchlist plus every index constituent (same list the eBay pull uses).
async function searches() {
  const watch = (await readJson('config/watchlist.json', { searches: [] })).searches.slice();
  const ix = await readJson('site/indexes.json', {});
  for (const [sport, list] of Object.entries(ix.sports || {})) for (const c of list) for (const q of c.queries || [c.player])
    if (!watch.some(w => w.query.toLowerCase() === q.toLowerCase())) watch.push({ player: c.player, sport, query: q });
  return watch;
}

const store = await readJson(OUT, { updatedAt: '', sources: {}, sales: [] });
const state = await readJson(STATE, { cursor: 0, scpCursor: 0 });
let fresh = [];
const ran = {};

// ---- SellerComps (off unless enabled in config AND a key exists)
const sc = cfg.sellercomps || {};
const SC_KEY = (process.env.SELLERCOMPS_API_KEY || '').trim();
if (sc.enabled && SC_KEY) {
  const api = SC.client(SC_KEY, { maxRequests: sc.maxRequestsPerRun || 3 });
  const m = sc.markets || {};
  const tasks = [];
  for (const w of await searches()) {
    if (m.ebay) tasks.push(['ebay', w]);
    if (m.cardhobby) tasks.push(['cardhobby', w]);
    if (m.goldin) tasks.push(['goldin', w]);
  }
  if (m.psaSpecs) {
    const certs = (await readJson('site/data/certs.json', { certs: {} })).certs || {};
    const specs = new Map(); for (const c of Object.values(certs)) if (c && c.grader === 'PSA' && c.specId && !specs.has(c.specId)) specs.set(c.specId, { player: c.subject, specId: c.specId });
    for (const s of specs.values()) tasks.unshift(['psa', s]); // exact cards people looked up go first
  }
  const start = tasks.length ? state.cursor % tasks.length : 0;
  let done = 0;
  for (let i = 0; i < tasks.length && api.used() < (sc.maxRequestsPerRun || 3); i++) {
    const [kind, w] = tasks[(start + i) % tasks.length];
    let j, rows = [];
    if (kind === 'ebay') { j = await api.get('/scrape', { keyword: w.query, sold: true, clean: true, bestOfferPrice: true, categoryId: sc.ebayCategoryId || '261328', count: 240 }); if (!j.error && !j.skipped) rows = SC.fromEbay(j, w); }
    if (kind === 'cardhobby') { j = await api.get('/cardhobby/sold', { keyword: w.query, details: true, count: 20 }); if (!j.error && !j.skipped) rows = SC.fromCardHobby(j, w); }
    if (kind === 'goldin') { j = await api.get('/goldin/sold', { keyword: w.query }); if (!j.error && !j.skipped) rows = SC.fromGoldin(j, w); }
    if (kind === 'psa') { j = await api.get('/psa/card', { specId: w.specId, count: 50, timeRange: 12 }); if (!j.error && !j.skipped) rows = SC.fromPsaCard(j, w); }
    if (w.mustContain) rows = rows.filter(r => String(r.title || '').toLowerCase().includes(w.mustContain.toLowerCase()));
    fresh.push(...rows); done++;
    console.log(`SellerComps ${kind} "${w.query || w.specId}": ${rows.length} sales`);
  }
  state.cursor = (start + done) % Math.max(1, tasks.length);
  ran.sellercomps = { requests: api.used(), tasks: tasks.length, at: new Date().toISOString() };
} else {
  console.log(sc.enabled ? 'SellerComps enabled but no SELLERCOMPS_API_KEY secret; skipping.' : 'SellerComps is off in config/sources.json; skipping.');
}

// ---- SportsCardsPro guide values
const SCP_TOKEN = (process.env.SPORTSCARDSPRO_TOKEN || '').trim();
if (SCP_TOKEN) {
  const guide = await readJson(GUIDE, { updatedAt: '', products: {} });
  const list = await searches(), n = Math.min(list.length, (cfg.sportscardspro || {}).maxQueriesPerRun || 40);
  let got = 0;
  for (let i = 0; i < n; i++) {
    const w = list[(state.scpCursor + i) % list.length];
    const r = await SCP.search(SCP_TOKEN, w.query);
    if (r.error) { console.log(`::warning::SportsCardsPro "${w.query}": ${r.error}`); if (r.error === 401 || r.error === 403) break; continue; }
    for (const p of r.products) { guide.products[p.id] = { ...p, player: w.player, checkedAt: new Date().toISOString().slice(0, 10) }; got++; }
    await new Promise(res => setTimeout(res, 300));
  }
  state.scpCursor = (state.scpCursor + n) % Math.max(1, list.length);
  guide.updatedAt = new Date().toISOString();
  await writeFile(GUIDE, JSON.stringify(guide));
  ran.sportscardspro = { products: got, at: guide.updatedAt };
  console.log(`SportsCardsPro: ${got} products refreshed.`);
} else console.log('No SPORTSCARDSPRO_TOKEN secret; skipping guide values.');

// ---- merge, de-duplicate, trim to 13 months, save
const cutoff = new Date(Date.now() - 400 * 864e5).toISOString().slice(0, 10);
const all = dedupe([...store.sales, ...fresh]).filter(s => s.date >= cutoff).sort((a, b) => b.date.localeCompare(a.date));
const added = all.length - store.sales.filter(s => s.date >= cutoff).length;
store.sales = all; store.updatedAt = new Date().toISOString(); store.sources = { ...(store.sources || {}), ...ran };
store.modelExclude = (cfg.model || {}).exclude || [];
await writeFile(OUT, JSON.stringify(store));
await writeFile(STATE, JSON.stringify(state));
console.log(`Comps: ${added >= 0 ? '+' + added : added} new, ${all.length} stored.`);
