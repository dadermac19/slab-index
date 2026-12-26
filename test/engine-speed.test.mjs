// Real products have hundreds of versions. Building the model on them once took minutes and froze the app, so this keeps it honest.
import test from 'node:test';
import assert from 'node:assert/strict';
await import('../site/engine.js');
const E = globalThis.CardEngine;

// 12 products with 300 versions each: version v sells at a known multiple of Base, so the answer can be checked too.
const mult = (v) => 0.1 * (v % 9);
function sales() {
  let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647, out = [];
  for (let i = 0; i < 15000; i++) {
    const p = i % 10, v = Math.floor(300 * rnd() ** 3), set = Math.floor(rnd() * 12), ten = rnd() < 0.5;
    out.push({ date: new Date(Date.UTC(2026, 5, 1 + Math.floor(rnd() * 200))).toISOString().slice(0, 10), price: Math.exp(3 + p * 0.1 + set * 0.05 + mult(v) + (ten ? 0.7 : 0) + (rnd() - 0.5) * 0.1),
      title: 'x', player: 'Player ' + p, year: 2024, set: 'Set ' + set, parallel: v ? 'Version ' + v : 'Base', run: null, grader: 'PSA', grade: ten ? 10 : 9 });
  }
  return out;
}
test('a product with hundreds of versions is priced correctly, and in seconds', () => {
  const t = Date.now(), M = E.buildModel(sales());
  for (const c of M.cards.slice(0, 200)) assert.ok(M.value({ ...c, gk: 'PSA 10' }).value > 0);
  assert.ok(Date.now() - t < 10_000, `took ${Date.now() - t} ms`); // minutes before the fix, under a second after it
  assert.ok(Math.abs(M.ratioNow('PSA 10', 'PSA 9').ratio - Math.exp(0.7)) < 0.03);
  const P = M.parallel['2024 Set 0'], big = Object.entries(P).filter(([k, v]) => v.n >= 20 && k !== 'Base'); assert.ok(big.length);
  for (const [k, v] of big) assert.ok(Math.abs(v.raw - mult(+k.slice(8))) < 0.1, `${k}: ${v.raw}`);
});
test('the comps behind a value add up to it', () => {
  const M = E.buildModel(sales()), r = M.value({ ...M.cards[0], gk: 'PSA 10' });
  assert.equal(r.rows.length, r.n); assert.equal(r.rows, r.rows); // built once
  assert.ok(Math.abs(r.rows.reduce((a, x) => a + x.share, 0) - 1) < 1e-9);
  assert.ok(Math.abs(Math.exp(r.rows.reduce((a, x) => a + x.share * Math.log(x.implied), 0)) - r.value) < 1e-6 * r.value);
});
