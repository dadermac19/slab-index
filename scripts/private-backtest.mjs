// Private backtest on the owner's Card API sales (private store, workers/private-comps).
// Logs of this public repo's Actions are public, so this prints ONLY aggregate numbers, never a sale.
// 1) Walk-forward test: for each of the last 2 weeks, fit the model on earlier sales only, predict each sale that week,
//    and compare with the real price. Baseline = Card Ladder style: last sale of the same card+grade × market move.
// 2) Saves weekly player index values (derived data) back to the private store, deletable with the sales.
const URL_ = (process.env.PRIVATE_COMPS_URL || '').replace(/\/+$/, ''), TOKEN = process.env.OWNER_TOKEN || '';
if (!URL_ || !TOKEN) { console.log('Private store not configured; skipping.'); process.exit(0); }
await import('../site/engine.js');
const E = globalThis.CardEngine;
const api = async (path, init = {}) => { const r = await fetch(URL_ + path, { ...init, headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' } }); if (!r.ok) throw new Error(`private store ${path.split('?')[0]} HTTP ${r.status}`); return r.json(); };
const pct = (x) => (100 * x).toFixed(1) + '%';
const med = (a) => { const v = [...a].sort((x, y) => x - y); return v.length ? (v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2) : NaN; };
try {
  let all = [], after = '';
  // Aligned 500-row ranges, read 8 at a time: closed ranges come from the store's cache, shared with every other reader.
  { const P = 500, first = await api(`/export?afterRow=0&toRow=${P}&limit=${P}`); all.push(...first.sales); const max = first.maxRow || 0;
    for (let a = P; a < max; a += P * 8) { const got = await Promise.all(Array.from({ length: 8 }, (_, i) => a + i * P).filter(x => x < max).map(x => api(`/export?afterRow=${x}&toRow=${x + P}&limit=${P}`))); for (const j of got) all.push(...j.sales); } }
  const rows = E.rowsFromPulled(all.filter(s => s.priceNote !== 'best-offer-unknown'));
  console.log(`Private sales: ${all.length} stored, ${rows.length} usable.`);
  if (rows.length < 200) { console.log('Too few sales for a meaningful backtest yet.'); process.exit(0); }
  const maxD = rows.reduce((a, s) => s.date > a ? s.date : a, '');
  const day = (iso, n) => new Date(Date.parse(iso) + n * 864e5).toISOString().slice(0, 10);
  const res = [];
  for (const [from, to] of [[day(maxD, -13), day(maxD, -7)], [day(maxD, -6), maxD]]) {
    const train = rows.filter(s => s.date < from), test = rows.filter(s => s.date >= from && s.date <= to);
    const M = E.buildModel(train); if (!M) continue;
    for (const s of test) {
      if (!M.byPlayer.has(s.player)) continue;
      const r = M.value({ player: s.player, year: s.year, set: s.set, parallel: s.parallel, run: s.run, gk: E.gradeKey(s.grader, s.grade) });
      if (!r || !(r.value > 0)) continue;
      const exact = (r.groups.find(g => g.label === 'Exact card and grade') || {}).n > 0;
      res.push({ e: Math.abs(Math.log(s.price / r.value)), b: r.baseline ? Math.abs(Math.log(s.price / r.baseline.value)) : null, inBand: s.price >= r.lo && s.price <= r.hi, exact });
    }
  }
  const report = (label, xs) => { if (!xs.length) return; const m = med(xs.map(x => x.e)), withB = xs.filter(x => x.b != null);
    console.log(`${label}: ${xs.length} sales · median error ${pct(Math.exp(m) - 1)} · inside 80% range ${pct(xs.filter(x => x.inBand).length / xs.length)}` +
      (withB.length ? ` · last-sale baseline on ${withB.length} of them: model ${pct(Math.exp(med(withB.map(x => x.e))) - 1)} vs baseline ${pct(Math.exp(med(withB.map(x => x.b))) - 1)}` : '')); };
  console.log('Walk-forward test on the last 2 weeks (model fit only on earlier sales):');
  report('All', res); report('Cards with earlier sales of the same card+grade', res.filter(x => x.exact)); report('Cards priced only from related cards', res.filter(x => !x.exact));
  // Derived weekly player indexes → private store.
  const M = E.buildModel(rows), ix = E.buildIndexes(M, { method: 'adjusted', weight: 'price' }), values = [];
  for (const p of ix.players) { const L = p.idx && p.idx.level; if (!L) continue; const f = p.idx.first; for (let w = f; w <= M.T; w++) if (isFinite(L[w])) values.push({ player: p.name, date: M.weekDate(w), method: 'adjusted', value: 1000 * Math.exp(L[w] - L[f]) }); }
  for (let i = 0; i < values.length; i += 1000) await api('/index-values', { method: 'POST', body: JSON.stringify({ values: values.slice(i, i + 1000) }) });
  console.log(`Saved ${values.length} weekly index values for ${new Set(values.map(v => v.player)).size} players to the private store.`);
} catch (e) { console.log('::warning::Backtest skipped: ' + String(e && e.message || e).slice(0, 200)); }
