import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../site/engine.js';
const E = globalThis.CardEngine;
test('an unusual grader label does not blank out a player\'s values', () => {
  assert.equal(E.gradePos('PSA 9.5'), 9.5); assert.equal(E.gradePos('BECKETT VINTAGE 8'), 8); assert.equal(E.gradePos('GMA Authentic'), 5); assert.equal(E.gradePos('Raw'), 5);
  const rows = Array.from({ length: 12 }, (_, i) => ({ date: `2026-11-${10 + i}`, price: 100 + i, title: 't', player: 'Test Player', year: 2018, set: 'Prizm', parallel: 'Base', run: null, grader: 'PSA', grade: 10 }));
  rows.push({ ...rows[0], grader: 'BECKETT VINTAGE', grade: 8 }, { ...rows[1], grader: 'GMA', grade: 'Authentic' });
  const v = E.buildModel(rows).value({ player: 'Test Player', year: 2018, set: 'Prizm', parallel: 'Base', run: null, gk: 'PSA 10' });
  assert.ok(v.value > 80 && v.value < 130 && isFinite(v.lo) && isFinite(v.hi));
});
