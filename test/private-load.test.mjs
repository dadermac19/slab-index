// The owner's sales load: several pages at once, retries, picking up where a cut-off load stopped, and starting over when the store says so.
import test from 'node:test';
import assert from 'node:assert/strict';

const saved = new Map([['slab-private', JSON.stringify({ url: 'https://store.test', token: 'x'.repeat(16) })]]);
globalThis.localStorage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v), removeItem: (k) => saved.delete(k) };
await import('../site/private.js');
const P = globalThis.SlabPrivate;

// A stand-in for the store's /export: rows are numbered 1..n, every tenth is hidden by the quality filter.
const store = { n: 0, epoch: 'a', failAt: null, fails: 0, asked: 0, busy: 0, most: 0, old: false };
globalThis.fetch = async (url) => {
  const q = new URL(url).searchParams, from = +q.get('afterRow'), to = store.old ? Infinity : +q.get('toRow') || Infinity;
  store.asked++; store.busy++; store.most = Math.max(store.most, store.busy); await new Promise(r => setTimeout(r, 1)); store.busy--;
  if (store.limit) return { ok: false, status: 503, json: async () => ({ error: 'daily-limit', retryAt: store.limit }) };
  if (store.failAt != null && from >= store.failAt && store.fails > 0) { store.fails--; return { ok: false, status: 503 }; }
  const rows = []; for (let i = from + 1; i <= Math.min(store.n, to) && rows.length < 500; i++) rows.push(i);
  const body = { sales: rows.filter(i => i % 10).map(i => ({ id: 's' + i, price: i, title: 't' + i })), lastRow: rows.at(-1) ?? from, more: rows.length === 500, epoch: store.epoch, updatedAt: 'now' };
  if (!store.old) Object.assign(body, { maxRow: store.n, filling: true });
  return { ok: true, status: 200, json: async () => body };
};
const reset = (o) => { Object.assign(store, { n: 0, epoch: 'a', failAt: null, fails: 0, asked: 0, most: 0, old: false, limit: '' }, o); P.setConfig('https://store.test', 'x'.repeat(16)); };
const whole = (r, n) => { const ids = r.sales.map(s => +s.id.slice(1)); assert.equal(ids.length, n - Math.floor(n / 10)); assert.equal(new Set(ids).size, ids.length); };

test('loads every sale once, several pages at a time', async () => {
  reset({ n: 20250 }); const seen = [];
  const r = await P.allSales({ onProgress: (a, b) => seen.push([a, b]) });
  whole(r, 20250); assert.equal(r.complete, true); assert.equal(r.filling, true);
  assert.ok(store.most > 1 && store.most <= 6); assert.deepEqual(seen.at(-1), [20250, 20250]);
});
test('a later check asks only for what is new, and reads each sale once', async () => {
  reset({ n: 3000 }); let read = 0; const opts = { read: (rows) => { read += rows.length; return rows; } };
  await P.allSales(opts); store.asked = 0; store.n = 3007;
  whole(await P.allSales(opts), 3007); assert.equal(store.asked, 1); assert.equal(read, 2707);
});
test('a busy store is asked again', async () => {
  reset({ n: 5000, failAt: 2000, fails: 2 }); const r = await P.allSales(); assert.equal(r.error, undefined); whole(r, 5000);
});
test('a load that is cut off reports it, then carries on from there', async () => {
  reset({ n: 15000, failAt: 9000, fails: 1e9 });
  const r = await P.allSales(); assert.equal(r.error, 'HTTP 503'); assert.equal(r.complete, false);
  assert.equal((await P.allSales({ savedOnly: true })).sales.length, 0); // half the sales are never passed off as all of them
  store.failAt = null; store.asked = 0; whole(await P.allSales(), 15000); assert.ok(store.asked < 16);
});
test('starts over when stored sales were deleted or rewritten', async () => {
  reset({ n: 4000 }); await P.allSales(); store.epoch = 'b'; store.n = 1200; whole(await P.allSales(), 1200);
});
test('still works with a store that does not say where the end is', async () => {
  reset({ n: 2600, old: true }); whole(await P.allSales(), 2600);
});
test('signing out during a load returns nothing', async () => {
  reset({ n: 9000 }); const p = P.allSales(); await new Promise(r => setTimeout(r, 3)); P.setConfig(null); assert.equal((await p).sales.length, 0);
});
test('a used-up daily limit is asked about once, keeps saved sales and says when it ends', async () => {
  reset({ n: 1200 }); await P.allSales(); const at = new Date(Date.now() + 36e5).toISOString(); store.limit = at; store.asked = 0;
  const r = await P.allSales(); assert.equal(r.error, 'daily-limit'); assert.equal(store.asked, 1); whole(r, 1200); assert.equal(P.limitedUntil(), at);
  store.limit = new Date(Date.now() - 1000).toISOString(); await P.allSales(); assert.equal(P.limitedUntil(), '');
});
