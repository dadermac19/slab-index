// The visitor version (site/visitor.js): finished results only, no sales on the device. Made-up numbers.
import test from 'node:test';
import assert from 'node:assert/strict';
await import('../site/engine.js'); await import('../site/data.js'); await import('../site/visitor.js');
const E = globalThis.CardEngine, V = globalThis.SlabVisitor, D = globalThis.SlabData;
const helpers = { redraw() {}, fmtDate: String };
let answers = {}, asked = [];
D.publicData = async (path, params) => { asked.push(path); const a = answers[path + (params.kind ? ':' + params.kind : '')]; return a ? { data: a } : { error: 'unreachable' }; };
const settle = () => new Promise(r => setTimeout(r, 120));

const sales = [];
for (let w = 0; w < 30; w++) for (const [player, k] of [['Test One', 1], ['Test Two', 3]]) for (const [grade, m] of [[10, 2], [9, 1]]) for (let i = 0; i < 3; i++)
  sales.push({ date: new Date(Date.UTC(2026, 0, 4 + w * 7 + i)).toISOString().slice(0, 10), price: 100 * k * m * (1 + 0.02 * ((w + i) % 3)), title: `2020 Prizm ${player} PSA ${grade}`, player, year: 2020, set: 'Prizm', parallel: 'Base', run: null, grader: 'PSA', grade });
const M = E.buildModel(sales);

test('stays in the empty state while the routes are off or unreachable', async () => {
  answers = {}; assert.equal(await V.start(helpers), false);
  answers = { 'ratios:grade': { T: 0, t0: null, grade: {}, series: {}, updatedAt: null }, 'ratios:parallel-list': { versions: [], sets: [] }, indexes: { players: [], updatedAt: null } };
  assert.equal(await V.start(helpers), false);
  assert.equal(V.model('grades'), null); assert.equal(V.viewIndex('sport'), null); assert.equal(V.price({ player: 'Test One', set: 'Prizm' }, 'PSA 10', 'home'), null);
});

test('grade ratios match the full model after a trip through JSON', async () => {
  answers['ratios:grade'] = JSON.parse(JSON.stringify({ T: M.T, t0: M.t0, grade: M.grade, series: M.series, updatedAt: '2026-08-01' }));
  assert.equal(await V.start(helpers), true);
  const G = V.model('grades');
  assert.deepEqual(G.ratioNow('PSA 10', 'PSA 9'), M.ratioNow('PSA 10', 'PSA 9'));
  assert.deepEqual(G.ratioSeries('PSA 10', 'PSA 9'), M.ratioSeries('PSA 10', 'PSA 9'));
  assert.equal(G.weekDate(3), M.weekDate(3));
});

test('a card is asked for once, then priced from our value or the median', async () => {
  const c = { player: 'Test One', year: 2020, set: 'Prizm', parallel: 'Base' }; asked = [];
  answers.card = { value: null, weekly: [], sales: [], summary: { n30: 4, median30: 210, n90: 9, median90: 205 } };
  assert.equal(V.price(c, 'PSA 10', 'home'), undefined); assert.equal(V.price(c, 'PSA 10', 'collection'), undefined);
  await settle();
  assert.equal(V.price(c, 'PSA 10', 'home'), 210); assert.equal(asked.filter(p => p === 'card').length, 1);
  answers.card = { value: { value: 250 }, weekly: [], sales: [], summary: null };
  V.price(c, 'PSA 9', 'home'); await settle(); assert.equal(V.price(c, 'PSA 9', 'home'), 250);
  answers.card = { value: null, weekly: [], sales: [], summary: null };
  V.price(c, 'PSA 8', 'home'); await settle(); assert.equal(V.price(c, 'PSA 8', 'home'), null);
});

test('parallel pairs come from the pairs the store worked out', async () => {
  answers['ratios:parallel-list'] = { versions: [{ key: '/49', n: 40, run: 49 }, { key: 'Base', n: 400, run: null }, { key: '/7', n: 11, run: 7 }], sets: [{ key: '2020 Prizm', n: 400 }] };
  answers['ratios:parallel-now'] = { now: { '/49|Base': { ratio: 8, se: 0.05, n: 60, src: 'sales' }, 'Base|/49': { ratio: 0.125, se: null, n: 60, src: 'curve' } } };
  await V.start(helpers); assert.equal(V.model('parallels', '').loading, true); await settle();
  const P = V.model('parallels', '');
  assert.deepEqual(P.versions.map(v => v.key), ['/49', 'Base']); assert.equal(P.versionNow('/49', 'Base').ratio, 8);
  assert.ok(Number.isNaN(P.versionNow('Base', '/49').se)); assert.equal(P.versionNow('/7', 'Base'), null);
});
