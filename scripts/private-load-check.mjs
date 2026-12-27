// Loads the stored sales exactly the way the app does (site/private.js) and prints counts and times only, never a sale:
// the log is public. Run it from Actions → Private comps store → check-app-load.
const { PRIVATE_COMPS_URL: url, OWNER_TOKEN: token } = process.env;
if (!url || !token) { console.log('No store address or token.'); process.exit(1); }
const saved = new Map(); globalThis.localStorage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v), removeItem: (k) => saved.delete(k) };
const ask = globalThis.fetch, seen = { requests: 0, refused: {}, slowest: 0 };
globalThis.fetch = async (...a) => { const t = Date.now(), r = await ask(...a); seen.requests++; if (!r.ok) seen.refused[r.status] = (seen.refused[r.status] || 0) + 1; seen.slowest = Math.max(seen.slowest, Date.now() - t); return r; };
await import('../site/engine.js'); await import('../site/private.js');
const E = globalThis.CardEngine, P = globalThis.SlabPrivate; P.setConfig(url, token);
let t = Date.now(); const secs = () => ((Date.now() - t) / 1000).toFixed(1) + ' s';
const r = await P.allSales({ read: E.rowsFromPulled });
console.log('first load:', JSON.stringify({ sales: r.sales.length, complete: r.complete, error: r.error || null, stillFilling: r.filling, took: secs(), ...seen }));
if (r.error) process.exit(1);
seen.requests = 0; t = Date.now(); const again = await P.allSales({ read: E.rowsFromPulled });
console.log('check for new sales:', JSON.stringify({ sales: again.sales.length, requests: seen.requests, took: secs() }));
t = Date.now(); const M = E.buildModel(again.sales); console.log('indexes built:', secs());
t = Date.now(); for (const c of M.cards.slice(0, 100)) M.value({ ...c, gk: 'PSA 10' }); console.log('100 busiest cards valued:', secs());
t = Date.now(); E.buildIndexes(M, { method: 'adjusted', weight: 'price' }); console.log('sport and player indexes:', secs());
const last = M.daily.filter(d => d.count).slice(-10); console.log('sales per day, newest 10 days with sales:', JSON.stringify(last.map(d => [d.date, d.count])));
const by = {}; for (const d of M.daily) by[d.date.slice(0, 7)] = (by[d.date.slice(0, 7)] || 0) + d.count; console.log('sales per month:', JSON.stringify(by));
console.log('grades with a price history:', Object.keys(M.series).length, 'cards:', M.cards.length, 'players:', M.players.length);
// Public PSA facts about one well-known cert, to show the deployed store can reach PSA (saved after the first call).
const c = await P.certLookup('PSA', '24311536'); console.log('cert lookup:', JSON.stringify(c && c.cert ? { found: !c.cert.notFound, description: c.cert.description, grade: c.cert.grade, population: c.cert.population } : { error: (c && c.error) || 'no answer' }));
