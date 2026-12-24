import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../site/engine.js';
import '../site/data.js';
const { SlabData, CardEngine: E } = globalThis;
const sale = (o) => ({ date: '2026-12-01', price: 100, title: '2018 Prizm Luka Doncic Base PSA 9', player: 'Luka Doncic', ...o });
const feed = (id, sales, extra) => ({ id, name: id, load: async () => ({ sales, ...extra }) });

test('loadSales merges feeds and keeps the first copy of a sale', async () => {
  const r = await SlabData.loadSales([
    feed('a', [sale({ id: 'ebay:123456789012', price: 90 }), sale({ id: 'x:1' })]),
    feed('b', [sale({ url: 'https://www.ebay.com/itm/123456789012', price: 120 }), sale({ id: 'y:1', price: 101 }), sale({ id: 'y:2' })], { modelExclude: ['Elsewhere'] }),
  ]);
  assert.equal(r.sales.length, 3);
  assert.equal(r.sales.find(s => s.id === 'ebay:123456789012').price, 90);
  assert.deepEqual(r.feeds.map(f => [f.count, f.status]), [[2, 'on'], [1, 'on']]);
  assert.ok(r.exclude.includes('Elsewhere'));
});
test('a feed that fails does not hide the others; all failing is reported', async () => {
  const bad = { id: 'bad', name: 'bad', load: async () => { throw new Error('down'); } };
  const one = await SlabData.loadSales([bad, feed('a', [sale({ id: 'x:1' })])]);
  assert.equal(one.sales.length, 1); assert.equal(one.failed, false); assert.equal(one.feeds[0].status, 'error');
  assert.equal((await SlabData.loadSales([bad])).failed, true);
  assert.equal((await SlabData.loadSales([{ id: 'off', name: 'off', load: async () => null }])).feeds[0].status, 'off');
});
test('private sales are marked, and the private feed is off without a sign-in', async () => {
  const r = await SlabData.loadSales([{ ...feed('private', [sale({ id: 'p:1' })]), private: true }]);
  assert.equal(r.sales[0].private, true);
  assert.equal(await SlabData.SALES_FEEDS.find(f => f.id === 'private').load(), null);
});
test('slab codes: grader cert pages and bare digits, nothing else', () => {
  assert.deepEqual(E.certFromCode('https://www.psacard.com/cert/82345671/psa'), { grader: 'PSA', cert: '82345671' });
  assert.deepEqual(E.certFromCode('0012345678', 'BGS'), { grader: 'BGS', cert: '0012345678' });
  assert.deepEqual(E.certFromCode('1234567-001'), { grader: 'SGC', cert: '1234567-001' });
  assert.equal(E.certFromCode('https://example.com/82345671'), null);
  assert.equal(E.certFromCode('hello'), null);
});
test('parallel index recovers a known /49 vs /149 ratio', () => {
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const sales = [];
  for (let d = 0; d < 180; d++) for (const [pl, lvl] of [['A One', 40], ['B Two', 90], ['C Three', 200]]) for (const [run, m] of [[49, 2.4], [149, 1]]) {
    const psa10 = rnd() < 0.5, trend = 1 + d / 300;
    sales.push({ date: new Date(Date.UTC(2026, 5, 1) + d * 864e5).toISOString().slice(0, 10), price: lvl * m * trend * (psa10 ? 2 : 1) * Math.exp((rnd() - 0.5) * 0.3), player: pl, year: 2020, set: 'Prizm', parallel: '/' + run, run, grader: 'PSA', grade: psa10 ? 10 : 9 });
  }
  const M = E.buildModel(sales), now = M.versionNow('/49', '/149');
  assert.equal(now.src, 'sales');
  assert.ok(Math.abs(now.ratio - 2.4) < 0.15, 'got ' + now.ratio);
  assert.ok(Math.abs(M.versionNow('/149', '/49').ratio * now.ratio - 1) < 1e-9);
  assert.ok(M.versionSeries('/49', '/149').length > 10);
  assert.equal(E.buildModel(sales.slice(0, 4)).versionNow('/49', '/149').src, 'curve');
});
test('imports, their archived copies and shared sales are counted once', async () => {
  const luka = sale({ title: 'Luka Prizm PSA 9', source: '130point' }), ebay = sale({ url: 'https://www.ebay.com/itm/123456789012', price: 50 });
  const feeds = await SlabData.loadSales([feed('community', [sale({ id: 'c:1', price: 70 })]),
    { ...feed('archive', [{ ...luka, id: 'h:1', parallel: 'Silver', archived: true }, { ...ebay, id: 'ebay:123456789012' }, sale({ id: 'h:2', price: 70 }), sale({ id: 'h:3', price: 80 })]), archive: true }]);
  assert.equal(feeds.sales.length, 4); // the shared sale's archived copy is dropped
  assert.equal(feeds.sales.find(s => s.id === 'h:1').parallel, 'Silver'); // archived details survive
  const all = SlabData.withImports(feeds.sales, [[luka, luka], [ebay], [luka]]);
  assert.deepEqual(all.map(s => s.price), [70, 100, 100, 50, 80]); // repeats inside one import stay, across imports they don't
  const two = SlabData.withImports([], [[ebay], [{ ...ebay, url: 'https://www.ebay.com/itm/123456789013' }]]);
  assert.equal(two.length, 2); // different eBay items, same words
});
test('archive calls do nothing when signed out', async () => {
  assert.equal(await SlabData.archiveImports([sale({})]), null);
  assert.equal(await SlabData.archiveInfo(), null);
});
