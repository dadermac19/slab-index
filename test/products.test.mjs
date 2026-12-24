import test from 'node:test';
import assert from 'node:assert/strict';
await import('../site/engine.js');
const E = globalThis.CardEngine;
const p = (t) => { const r = E.parseTitle(t); return [r.set, r.parallel, r.run ?? null]; };
test('product variations stay separate products', () => {
  assert.deepEqual(p('2025 Topps Chrome Sapphire Fernando Mendoza Orange /5'), ['Topps Chrome Sapphire', 'Orange /5', 5]);
  assert.deepEqual(p('2025 Topps Sapphire Mendoza Orange /5'), ['Topps Chrome Sapphire', 'Orange /5', 5]);
  assert.deepEqual(p('2025 Topps Chrome Update Mendoza Red Refractor 3/5 RC'), ['Topps Chrome Update', 'Red Refractor /5', 5]);
  assert.deepEqual(p('2025 Topps Chrome Black Mendoza Gold /50'), ['Topps Chrome Black', 'Gold /50', 50]);
  assert.deepEqual(p('2025 Topps Cosmic Chrome Mendoza Pulsar /5'), ['Topps Cosmic Chrome', 'Pulsar /5', 5]);
  assert.deepEqual(p('2025 Topps Chrome Fernando Mendoza Gold Refractor /50 PSA 10'), ['Topps Chrome', 'Gold Refractor /50', 50]);
});
test('pre-2021 "Chrome Black" is a parallel, multiword colors win', () => {
  assert.deepEqual(p('2019 Topps Chrome Black Refractor Soto'), ['Topps Chrome', 'Black Refractor', null]);
  assert.deepEqual(p('2024 Topps Chrome Rose Gold Refractor /75'), ['Topps Chrome', 'Rose Gold Refractor /75', 75]);
});
