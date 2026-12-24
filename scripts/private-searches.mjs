// Writes workers/private-comps/src/searches.json (the watchlist plus every index constituent) for the private Worker.
import { readFile, writeFile } from 'node:fs/promises';
const watch = JSON.parse(await readFile('config/watchlist.json', 'utf8')).searches.slice();
const ix = JSON.parse(await readFile('site/indexes.json', 'utf8'));
for (const [sport, list] of Object.entries(ix.sports || {})) for (const c of list) for (const q of c.queries || [c.player])
  if (!watch.some(w => w.query.toLowerCase() === q.toLowerCase())) watch.push({ player: c.player, sport, query: q, mustContain: c.player.split(' ').slice(-1)[0] });
await writeFile('workers/private-comps/src/searches.json', JSON.stringify(watch.map(({ player, sport, query, mustContain }) => ({ player, sport: sport || '', query, mustContain: mustContain || '' })), null, 1));
console.log(`${watch.length} searches`);
