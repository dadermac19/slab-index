// Nightly: builds the valuation model from the private store's sales and saves DERIVED results back to it, for the public
// routes (/public/ratios, /public/index?sport=, /public/card value, /public/cards). Never stores or prints individual sales.
// Logs are public: aggregate counts only.
const URL_ = (process.env.PRIVATE_COMPS_URL || '').replace(/\/+$/, ''), TOKEN = process.env.OWNER_TOKEN || '';
if (!URL_ || !TOKEN) { console.log('Private store not configured; skipping.'); process.exit(0); }
await import('../site/engine.js');
const E = globalThis.CardEngine;
const api = async (path, init = {}) => { const r = await fetch(URL_ + path, { ...init, headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' } }); if (!r.ok) throw new Error(`store ${path.split('?')[0]} HTTP ${r.status}`); return r.json(); };
const page = async (route) => { const out = []; let after = ''; for (let i = 0; i < 2000; i++) { const j = await api(`${route}?limit=2000&after=${encodeURIComponent(after)}`); out.push(...j.sales); if (!j.next) break; after = j.next; } return out; };
const put = (key, data) => api('/derived', { method: 'POST', body: JSON.stringify({ key, data }) });
const round = (x, d = 4) => (typeof x === 'number' && isFinite(x) ? +x.toFixed(d) : x);
const slim = (v) => v && { value: round(v.value, 2), lo: round(v.lo, 2), hi: round(v.hi, 2), seFair: round(v.seFair), n: v.n,
  groups: (v.groups || []).map(g => ({ label: g.label, n: g.n, est: round(g.est, 2), share: round(g.share) })) };
try {
  // Aligned 500-row ranges, 8 at a time: closed ranges come from the store's cache, shared with the backtest and other readers.
  const pulled = []; { const P = 500, first = await api(`/export?afterRow=0&toRow=${P}&limit=${P}`); pulled.push(...first.sales); const max = first.maxRow || 0;
    for (let a = P; a < max; a += P * 8) { const got = await Promise.all(Array.from({ length: 8 }, (_, i) => a + i * P).filter(x => x < max).map(x => api(`/export?afterRow=${x}&toRow=${x + P}&limit=${P}`))); for (const j of got) pulled.push(...j.sales); } }
  let archived = []; try { archived = await page('/archive/export'); } catch { /* archive not set up yet */ }
  const rows = E.rowsFromPulled([...pulled, ...archived].filter(s => s.priceNote !== 'best-offer-unknown'));
  console.log(`Sales: ${pulled.length} Card API + ${archived.length} archived → ${rows.length} usable.`);
  if (rows.length < 50) { console.log('Too few sales for derived results yet.'); process.exit(0); }
  const M = E.buildModel(rows); if (!M) { console.log('Model could not be built.'); process.exit(0); }
  // 1. grade ratios: every grade relative to PSA 9, now and weekly
  await put('grade', { T: M.T, t0: M.t0, grade: M.grade, series: M.series });
  // 2. parallel ratios
  const vs = M.versions.filter(v => v.n >= 10);
  const setCounts = new Map(); for (const s of M.sales) setCounts.set(s.setKey, (setCounts.get(s.setKey) || 0) + 1);
  const sets = [...setCounts].filter(([, n]) => n >= 30).sort((a, b) => b[1] - a[1]).slice(0, 40).map(([key, n]) => ({ key, n }));
  await put('parallel-list', { versions: vs, sets, pooled: { slope: M.pooled.slope, fitted: M.pooled.fitted } });
  let pairCount = 0;
  for (const setKey of [null, ...sets.slice(0, 15).map(s => s.key)]) {
    const inSet = setKey ? [...new Map(M.sales.filter(s => s.setKey === setKey).map(s => [M.versionOf(s), 1])).keys()] : null;
    const keys = vs.filter(v => !inSet || inSet.includes(v.key)).sort((x, y) => y.n - x.n).slice(0, setKey ? 8 : 14) // the most traded, so Base and Silver are in
      .map(v => v.key), pairs = {};
    for (let i = 0; i < keys.length; i++) for (let j = 0; j < keys.length; j++) if (i !== j) {
      const now = M.versionNow(keys[i], keys[j], setKey); if (!now) continue;
      pairs[keys[i] + '|' + keys[j]] = { now, series: i < j ? M.versionSeries(keys[i], keys[j], setKey) : null }; pairCount++;
    }
    // b|a series is the inverse of a|b: fill it without recomputing
    for (const [k, v] of Object.entries(pairs)) if (!v.series) { const [a, b] = k.split('|'), o = pairs[b + '|' + a]; v.series = o && o.series ? o.series.map(p => ({ week: p.week, date: p.date, ratio: 1 / p.ratio, lo: 1 / p.hi, hi: 1 / p.lo })) : []; }
    await put('parallel:' + (setKey || '*'), { setKey, pairs });
  }
  // 3. sport and all-cards indexes → index_values as "sport:<name>"
  const ix = E.buildIndexes(M, { method: 'adjusted', weight: 'price' }), values = [];
  for (const sp of [...ix.sports, { ...ix.all, name: 'All' }]) { const L = sp.level; if (!L) continue; for (let w = 1; w <= M.T; w++) values.push({ player: 'sport:' + sp.name, date: M.weekDate(w), method: 'adjusted', value: 1000 * Math.exp(L[w]) }); }
  for (let i = 0; i < values.length; i += 1000) await api('/index-values', { method: 'POST', body: JSON.stringify({ values: values.slice(i, i + 1000) }) });
  // 4. card values per player (one record per player keeps D1 writes small) + a player list for search
  const byPlayer = new Map();
  for (const c of M.cards) for (const gk of c.grades) {
    const v = M.value({ player: c.player, year: c.year, set: c.set, parallel: c.parallel, run: c.run, gk }); if (!v) continue;
    if (!byPlayer.has(c.player)) byPlayer.set(c.player, []);
    byPlayer.get(c.player).push({ year: c.year, set: c.set, parallel: c.parallel, run: c.run || null, gk, n: c.n, value: slim(v) });
  }
  for (const [player, cards] of byPlayer) await put('cards:' + player, { player, cards });
  await put('cards-players', { players: [...byPlayer].map(([player, cards]) => ({ player, cards: cards.length })) });
  console.log(`Saved: grade ratios (${Object.keys(M.grade).length} grades), ${vs.length} versions, ${pairCount} parallel pairs over ${Math.min(15, sets.length) + 1} scopes, ${ix.sports.length} sport indexes, values for ${[...byPlayer.values()].reduce((a, c) => a + c.length, 0)} card-grades across ${byPlayer.size} players.`);
} catch (e) { console.log('::warning::Derived results skipped: ' + String(e && e.message || e).slice(0, 200)); }
