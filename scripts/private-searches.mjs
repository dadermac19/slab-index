// Writes workers/private-comps/src/searches.json for the private Worker's Card API pull.
// Order follows what the ratio method learns from ("Prove the parallel valuation is right" thread, 2026-12-24):
// a product or print-run ratio is only learned from players who sold on BOTH sides of it, so go wide before deep.
//   1. every index player × every product their sport prints (incl. Topps Chrome variations), a few pages each
//   2. numbered cards by print run (/5 … /199, 1/1) and autographs, which general searches miss
//   3. the watchlist's set queries, paged deep
//   4. remaining index-constituent queries
import { readFile, writeFile } from 'node:fs/promises';
// The Card API's sales start in January 2026 and are thin before June 2026 (measured 2026-12-24 with count-sales:
// "Topps Chrome" 4k in Jan, 23k in May, 620k in June, ~300-600k a month since). Newest-first paging only reaches the
// last few days of a busy query, so searches are split into date windows to spread sales over the months, which
// lets ratios be followed over time. Pages are 100 sales.
const MONTHS = ['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'];
const monthEnd = (m) => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10); };
const MONTHLY = MONTHS.map(m => ({ from: m + '-01', to: monthEnd(m), tag: m }));
const BIMONTHLY = [['2026-06', '2026-07'], ['2026-08', '2026-09'], ['2026-10', '2026-11'], ['2026-12', '2026-12']].map(([a, b]) => ({ from: a + '-01', to: monthEnd(b), tag: a }));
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
const last = (p) => p.replace(/ (Jr\.?|Sr\.?|II|III)$/i, '').split(' ').slice(-1)[0];
const out = [], seen = new Set();
const add = (s) => { const k = s.query.toLowerCase() + '|' + (s.from || '') + '|' + (s.platform || ''); if (!seen.has(k)) { seen.add(k); out.push(s); } };
// 0. each index's own cards (site/indexes.json players[].cards, chosen by the index thread): every month since June,
//    paged deep, so the same cards' regular sales are what the indexes are built from. Comes before breadth.
const cards = [], BIG = ['Basketball', 'Soccer', 'Hockey', 'Football', 'Baseball']; // thinnest indexes first
for (const [sport, list] of Object.entries(ix.sports || {})) for (const c of list) for (const k of c.cards || []) cards.push({ player: c.player, sport, card: k });
cards.sort((a, b) => (BIG.indexOf(a.sport) + 1 || 9) - (BIG.indexOf(b.sport) + 1 || 9));
// One query per card over June to now catches every PSA grade of it (newest first, up to 5 pages): most index cards
// sell under 100 PSA copies in that time, so one page usually covers them.
for (const { player, sport, card } of cards) {
  const q = card.query || [player.replace(/ (Jr\.?|Junior)$/i, ''), card.year, card.set, card.parallel && card.parallel !== 'Base' ? card.parallel : '', card.number ? '#' + card.number : '', 'PSA'].filter(Boolean).join(' ');
  add({ player, sport, query: q, mustContain: last(player), pages: 5, kind: 'card', from: MONTHS[0] + '-01', grades: card.grades });
}
// Other marketplaces The Card API carries (Goldin, Fanatics Collect): every player, all months at once.
for (const platform of ['goldin', 'fanatics_collect']) for (const p of players) add({ player: p.player, sport: p.sport, query: p.player, mustContain: last(p.player), pages: 5, kind: 'platform', platform, from: MONTHS[0] + '-01' });
// 1. round-robin over products so one pass covers every player in a product before going to the next
const maxP = Math.max(...players.map(p => p.products.length));
// newest month first, so the most recent ratios fill in before older ones
for (const win of [...MONTHLY].reverse()) for (let i = 0; i < maxP; i++) for (const p of players) if (p.products[i]) add({ player: p.player, sport: p.sport, query: `${p.player} ${p.products[i]}`, mustContain: last(p.player), pages: 1, kind: 'product', from: win.from, to: win.to });
// 2. print runs and autographs
for (const win of [...BIMONTHLY].reverse()) for (const r of RUNS) for (const p of players) add({ player: p.player, sport: p.sport, query: `${p.player} ${r}`, mustContain: last(p.player), pages: 1, kind: 'run', from: win.from, to: win.to });
// 3. watchlist set queries, deep
for (const win of MONTHLY) for (const w of watch) add({ player: w.player, sport: w.sport || '', query: w.query, mustContain: w.mustContain || '', pages: 10, kind: 'deep', from: win.from, to: win.to });
// 4. remaining constituent queries
for (const [sport, list] of Object.entries(ix.sports || {})) for (const c of list) for (const q of c.queries || [c.player]) add({ player: c.player, sport, query: q, mustContain: last(c.player), pages: 5, kind: 'player' });
await writeFile('workers/private-comps/src/searches.json', JSON.stringify(out));
console.log(`${out.length} searches: ${['card', 'platform', 'product', 'run', 'deep', 'player'].map(k => out.filter(s => s.kind === k).length + ' ' + k).join(', ')}`);
