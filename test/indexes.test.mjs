import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
await import('../site/engine.js');
const E = globalThis.CardEngine, ix = JSON.parse(await readFile(new URL('../site/indexes.json', import.meta.url), 'utf8'));
const all = Object.entries(ix.sports).flatMap(([sport, l]) => l.map(p => ({ sport, ...p })));

test('every index player has named cards, and nobody is listed twice', () => {
  assert.equal(new Set(all.map(p => p.player)).size, all.length);
  for (const p of all) { assert.ok(p.cards.length, p.player); for (const c of p.cards) assert.ok(c.year && c.set && c.parallel && c.grades.length, p.player); }
});
test('the engine reads the title of each index card as that card', () => {
  for (const p of all) for (const c of p.cards) for (const g of c.grades) {
    const t = E.parseTitle(`${c.year} ${c.set}${c.parallel === 'Base' ? '' : ' ' + c.parallel} ${p.player} ${g}`);
    assert.deepEqual([t.year, t.set, t.parallel, E.gradeKey(t.grader, t.grade)], [c.year, c.set, c.parallel, g], p.player);
  }
});
test('basketball is the NBA only', () => {
  for (const p of ['Caitlin Clark', 'Paige Bueckers', 'Angel Reese']) { assert.equal(E.sportOf(p, ['2024 Prizm Basketball']), 'WNBA'); assert.ok(!all.some(x => x.player === p)); }
});
