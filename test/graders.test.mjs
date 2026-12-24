import { test } from 'node:test';
import assert from 'node:assert/strict';
await import('../site/engine.js');
const { normGrader } = await import('../scripts/lib/sales.mjs');
const E = globalThis.CardEngine;
const FULL = { 'PROFESSIONAL SPORTS AUTHENTICATOR': 'PSA', 'BECKETT GRADING SERVICES': 'BGS', 'SPORTSCARD GUARANTY': 'SGC', 'CERTIFIED GUARANTY COMPANY': 'CGC', 'CERTIFIED SPORTS GUARANTY': 'CGC', 'GMA GRADING': 'GMA', PSA: 'PSA', BGS: 'BGS', SGC: 'SGC', CGC: 'CGC' };
test('a grading company written in full is the same company', () => {
  for (const [k, v] of Object.entries(FULL)) { assert.equal(normGrader(k), v); assert.equal(E.gradeKey(k, 9.5), v + ' 9.5'); assert.equal(E.gradePos(E.gradeKey(k, 9.5)), 9.5); }
  assert.equal(E.gradeKey('Raw', 0), 'Raw'); assert.equal(E.gradeKey('Ungraded', 9), 'Raw'); assert.equal(E.gradeKey(null, 9), 'Raw');
});
test('sales with full company names still get a value', () => {
  const list = []; for (let i = 0; i < 40; i++) list.push({ id: 'x' + i, title: `2018 Prizm Luka Doncic PSA ${i % 2 ? 10 : 9}`, price: i % 2 ? 200 : 100, date: `2026-11-${String(1 + i % 28).padStart(2, '0')}`, player: 'Luka Doncic', grader: i % 3 ? 'PROFESSIONAL SPORTS AUTHENTICATOR' : 'PSA', grade: i % 2 ? 10 : 9 });
  const M = E.buildModel(E.rowsFromPulled(list)), v = M.value({ player: 'Luka Doncic', year: 2018, set: 'Prizm', parallel: 'Base', gk: 'PSA 10' });
  assert.deepEqual([...new Set(M.sales.map(s => s.gk))].sort(), ['PSA 10', 'PSA 9']); assert.ok(Math.abs(v.value - 200) < 5);
});
