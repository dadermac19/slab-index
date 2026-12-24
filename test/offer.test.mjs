import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../site/engine.js';
import '../site/offer.js';
const { CardEngine: E, SlabOffer } = globalThis;
const day = (n) => new Date(Date.parse('2026-06-01') + n * 864e5).toISOString().slice(0, 10);
const sale = (i, price, o = {}) => ({ date: day(i * 5), price, player: 'Test Player', year: 2020, set: 'Prizm', parallel: 'Base', run: null, grader: 'PSA', grade: 10, title: 't', ...o });
const it = { player: 'Test Player', year: 2020, set: 'Prizm', parallel: 'Base', run: null, gk: 'PSA 10' };

test('ranks a price against recent sales and works out the most to pay', () => {
  const M = E.buildModel(Array.from({ length: 20 }, (_, i) => sale(i, i % 2 ? 90 : 110)));
  const r = SlabOffer.check(M, it, { ask: 60, fee: 10, ship: 5, profit: 20 });
  assert.equal(r.word, 'good'); assert.equal(r.under, 0); assert.equal(r.n, 20); assert.ok(r.low < r.typical && r.typical < r.high);
  // Paying the maximum and reselling at the typical price leaves exactly the wanted profit.
  assert.ok(Math.abs(r.typical * 0.9 - 5 - r.max * 1.2) < 1e-9);
  assert.ok(Math.abs(r.need * 0.9 - 5 - 60) < 1e-9);
  assert.equal(SlabOffer.check(M, it, { ask: 200 }).word, 'high'); assert.equal(SlabOffer.check(M, it, { ask: r.typical }).word, 'normal');
  assert.equal(SlabOffer.check(M, it).word, undefined);
});
test('with few sales it falls back to the value range, and unknown players give nothing', () => {
  const M = E.buildModel([...Array.from({ length: 12 }, (_, i) => sale(i, 50, { grade: 9 })), sale(12, 100)]);
  const r = SlabOffer.check(M, it, { ask: 1 }); assert.equal(r.enough, false); assert.equal(r.low, null); assert.equal(r.word, 'good'); assert.equal(r.typical, r.value);
  assert.equal(SlabOffer.check(M, { ...it, player: 'Nobody' }, { ask: 1 }), null);
  assert.equal(SlabOffer.check(M, it, { ask: 5, fee: 100, ship: 1e6 }).max, 0);
});
