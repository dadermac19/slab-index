// Writes workers/private-comps/src/searches.json for the private Worker's Card API pull.
// Order follows what the ratio method learns from ("Prove the parallel valuation is right" thread, 2026-12-24):
// a product or print-run ratio is only learned from players who sold on BOTH sides of it, so go wide before deep.
//   1. every index player × every product their sport prints (incl. Topps Chrome variations), a few pages each
//   2. numbered cards by print run (/5 … /199, 1/1) and autographs, which general searches miss
//   3. the watchlist's set queries, paged deep
//   4. remaining index-constituent queries
import { readFile, writeFile } from 'node:fs/promises';
const ix = JSON.parse(await readFile('site/indexes.json', 'utf8'));
const watch = JSON.parse(await readFile('config/watchlist.json', 'utf8')).searches;
const PRODUCTS = {
  Basketball: ['Prizm', 'Select', 'Optic', 'Mosaic', 'Topps Chrome', 'National Treasures'],
  Football: ['Prizm', 'Select', 'Optic', 'Mosaic', 'Topps Chrome', 'Bowman Chrome University'],
  Baseball: ['Topps Chrome', 'Topps Chrome Sapphire', 'Topps Chrome Update', 'Topps Chrome Black', 'Bowman Chrome', 'Bowman Draft'],
  Soccer: ['Topps Chrome', 'Prizm', 'Select', 'Topps Merlin'],
  Hockey: ['Young Guns', 'SP Authentic', 'Upper Deck Synergy'],
};
const RUNS = ['/5', '/10', '/25', '/50', '/99', '/199', '1/1', 'auto'];
// Players Dade named who aren't index constituents yet.
const EXTRA = [{ player: 'Fernando Mendoza', sport: 'Football', products: ['Topps Chrome', 'Bowman Chrome University', 'Prizm Draft Picks', 'Topps Chrome Sapphire', 'Bowman Chrome'] }];
const players = [...EXTRA];
for (const [sport, list] of Object.entries(ix.sports || {})) for (const c of list) players.push({ player: c.player, sport, products: PRODUCTS[sport] || ['Topps Chrome', 'Prizm'] });
const last = (p) => p.split(' ').slice(-1)[0];
const out = [], seen = new Set();
const add = (s) => { const k = s.query.toLowerCase(); if (!seen.has(k)) { seen.add(k); out.push(s); } };
// 1. round-robin over products so one pass covers every player in a product before going to the next
const maxP = Math.max(...players.map(p => p.products.length));
for (let i = 0; i < maxP; i++) for (const p of players) if (p.products[i]) add({ player: p.player, sport: p.sport, query: `${p.player} ${p.products[i]}`, mustContain: last(p.player), pages: 4, kind: 'product' });
// 2. print runs and autographs
for (const r of RUNS) for (const p of players) add({ player: p.player, sport: p.sport, query: `${p.player} ${r}`, mustContain: last(p.player), pages: 4, kind: 'run' });
// 3. watchlist set queries, deep
for (const w of watch) add({ player: w.player, sport: w.sport || '', query: w.query, mustContain: w.mustContain || '', pages: 100, kind: 'deep' });
// 4. remaining constituent queries
for (const [sport, list] of Object.entries(ix.sports || {})) for (const c of list) for (const q of c.queries || [c.player]) add({ player: c.player, sport, query: q, mustContain: last(c.player), pages: 25, kind: 'player' });
await writeFile('workers/private-comps/src/searches.json', JSON.stringify(out, null, 1));
console.log(`${out.length} searches: ${['product', 'run', 'deep', 'player'].map(k => out.filter(s => s.kind === k).length + ' ' + k).join(', ')}`);
