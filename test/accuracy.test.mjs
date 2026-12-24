import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../site/engine.js';
import '../site/accuracy.js';
const { SlabAccuracy: A, CardEngine: E } = globalThis;
const make = (perDay, days = 120) => {
  let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647, out = [];
  for (let d = 0; d < days; d++) for (let i = 0; i < perDay; i++) for (const player of ['A One', 'B Two']) {
    const ten = rnd() < 0.5;
    out.push({ date: new Date(Date.UTC(2026, 6, 1) + d * 864e5).toISOString().slice(0, 10), price: 100 * (ten ? 2 : 1) * Math.exp((rnd() - 0.5) * 0.2), player, year: 2020, set: 'Prizm', parallel: 'Base', run: null, grader: 'PSA', grade: ten ? 10 : 9 });
  }
  return out;
};
test('held-out test values each sale without having seen its week', async () => {
  const sales = make(2), seen = [];
  const spy = { ...E, buildModel: (rows) => { seen.push(rows.reduce((a, s) => s.date > a ? s.date : a, '')); return E.buildModel(rows); } };
  const r = await A.run(spy, sales);
  assert.equal(r.tests.length, 14 * 2 * 2);
  assert.deepEqual(seen, ['2026-10-14', '2026-10-21']); // two folds, each stops the day before its week starts
  const { best, rows } = A.forCard(r.tests, { run: null }, 'PSA 10', true);
  assert.ok(best.miss > 0 && best.miss < 0.12, 'got ' + best.miss);
  assert.equal(rows[0].n, r.tests.length);
});
test('too few test sales gives no number', async () => {
  const r = await A.run(E, make(1, 40)), c = A.forCard(r.tests.slice(0, 20), { run: 25 }, 'PSA 9', false);
  assert.equal(c.best, null); assert.equal(c.rows[0].miss, undefined);
  assert.deepEqual((await A.run(E, [])).tests, []);
});
