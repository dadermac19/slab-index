import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleInsights, purgeInsights } from '../workers/private-comps/src/insights.js';

// D1's prepare/bind/first/all/run/batch over SQLite, with the real schema.
export function fakeD1(schema) {
  const db = new DatabaseSync(':memory:'); db.exec(readFileSync(new URL(schema, import.meta.url), 'utf8'));
  const prepare = (sql, args = []) => ({ bind: (...a) => prepare(sql, a), first: async () => db.prepare(sql).get(...args) || null, all: async () => ({ results: db.prepare(sql).all(...args) }), run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }) });
  return { prepare, batch: async (l) => { const o = []; for (const s of l) o.push(await s.run()); return o; } };
}
const env = () => ({ DB: fakeD1('../workers/private-comps/schema.sql') });
const reply = (body, status, text) => ({ status, body: text == null ? body : JSON.parse(text) });
const go = (e, method, path, body) => { const url = new URL('https://x' + path); return handleInsights(new Request(url, { method, ...(body ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}) }), e, url.pathname, url, reply); };

test('results are replaced by each run and stale ones are dropped', async () => {
  const e = env(), item = (key, v) => ({ kind: 'curve', key, data: JSON.stringify(v) });
  assert.equal((await go(e, 'GET', '/insights?kind=curve&key=a')).body.data, null);
  await go(e, 'POST', '/insights', { run: '1', items: [item('a', { v: 1 }), item('b', { v: 1 })] });
  await go(e, 'POST', '/insights', { run: '2', items: [item('a', { v: 2 })] });
  assert.equal((await go(e, 'POST', '/insights/finish', { run: '2' })).body.removed, 1);
  assert.equal((await go(e, 'GET', '/insights?kind=curve&key=a')).body.data.v, 2);
  assert.equal((await go(e, 'GET', '/insights?kind=curve&key=b')).body.data, null);
  assert.equal((await go(e, 'GET', '/insights?kind=sales')).status, 400);
  assert.equal((await go(e, 'POST', '/insights', { run: '3', items: [{ kind: 'nope', data: '1' }] })).status, 400);
});
test('predictions are stamped by the store, paged, and cannot be changed or deleted', async () => {
  const e = env();
  for (let i = 0; i < 7; i++) assert.equal((await go(e, 'POST', '/insights/predictions?model=x', [['k', i, 1, 2, null]])).status, 200);
  const a = (await go(e, 'GET', '/insights/predictions')).body, b = (await go(e, 'GET', '/insights/predictions?after=' + a.next)).body;
  assert.deepEqual([...a.batches, ...b.batches].map(x => x.rows[0][1]), [0, 1, 2, 3, 4, 5, 6]); assert.equal(b.next, null);
  assert.ok(Math.abs(Date.parse(a.batches[0].createdAt) - Date.now()) < 5000);
  assert.equal((await go(e, 'POST', '/insights/predictions', '{"createdAt":"2020-01-01"}')).status, 400);
  assert.equal((await go(e, 'DELETE', '/insights/predictions')).status, 404);
});
test('a purge clears everything, or keeps only daily totals of busy days', async () => {
  for (const keep of [true, false]) {
    const e = env(); await go(e, 'POST', '/insights/predictions', [['k', 1, 1, 2, null]]);
    await go(e, 'POST', '/insights', { run: '1', items: [{ kind: 'mispriced', data: '{}' }] });
    await go(e, 'POST', '/insights/finish', { run: '1', days: [{ date: '2026-12-25', n: 3 }, { date: '2026-12-26', n: 90 }] });
    await purgeInsights(e, keep);
    assert.equal((await go(e, 'GET', '/insights?kind=mispriced')).body.data, null);
    assert.equal((await go(e, 'GET', '/insights/predictions')).body.batches.length, 0);
    assert.deepEqual((await e.DB.prepare('SELECT date FROM accuracy').all()).results.map(r => r.date), keep ? ['2026-12-26'] : []);
  }
});
