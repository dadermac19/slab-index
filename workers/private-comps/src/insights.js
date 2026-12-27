// Price curves, the mispriced list and the scorecard for the owner. This file only stores and returns finished results: they
// are calculated by a scheduled job in a private repository, so no pricing method belongs here (this code is public).
// - insights:    finished screens, replaced on every run. Values are stored as JSON text and passed through unparsed, which
//                keeps requests inside the free plan's 10 ms of CPU.
// - predictions: values recorded before a sale happens. The store sets the time, and there is no route that changes or
//                deletes a batch, so a score can't be improved after the fact.
// - accuracy:    daily totals only (no individual sales).
export const KINDS = new Set(['status', 'mispriced', 'scorecard', 'curve', 'curve-list', 'value', 'accuracy', 'ratios', 'selling', 'index']);
const MIN_KEPT = 20; // days with fewer scored sales are too close to individual sales to keep after a purge

export async function handleInsights(req, env, path, url, reply) {
  const q = (k) => url.searchParams.get(k), raw = (text) => reply(null, 200, text);
  if (req.method === 'GET' && path === '/insights') {
    const kind = q('kind'), key = q('key') || ''; if (!KINDS.has(kind)) return reply({ error: 'unknown kind' }, 400);
    const r = await env.DB.prepare('SELECT data, updated_at FROM insights WHERE kind = ? AND key = ?').bind(kind, key).first();
    return r ? raw(`{"updatedAt":${JSON.stringify(r.updated_at)},"data":${r.data}}`) : reply({ data: null }, 200);
  }
  if (req.method === 'GET' && path === '/insights/predictions') {
    const r = await env.DB.prepare('SELECT id, created_at, rows FROM predictions WHERE id > ? AND created_at >= ? ORDER BY id LIMIT 5').bind(+(q('after') || 0), q('since') || '').all(), l = r.results;
    return raw(`{"batches":[${l.map(b => `{"createdAt":${JSON.stringify(b.created_at)},"rows":${b.rows}}`).join(',')}],"next":${l.length === 5 ? l[4].id : null}}`);
  }
  if (req.method === 'POST' && path === '/insights/predictions') {
    const text = await req.text(); if (text.length > 1.5e6 || !/^\[\[.*\]\]$/s.test(text)) return reply({ error: 'send a JSON list of rows, under 1.5 MB' }, 400);
    const at = new Date().toISOString();
    await env.DB.prepare('INSERT INTO predictions (created_at, model, rows) VALUES (?, ?, ?)').bind(at, (q('model') || '').slice(0, 80), text).run();
    return reply({ createdAt: at }, 200);
  }
  if (req.method === 'POST' && path === '/insights') { // { run, items: [{ kind, key, data: "<json text>" }] }
    const b = await req.json().catch(() => ({})), items = (b.items || []).filter(i => i && KINDS.has(i.kind) && typeof i.data === 'string');
    if (!b.run || !items.length || items.length !== b.items.length) return reply({ error: 'bad items' }, 400);
    const now = new Date().toISOString(), st = env.DB.prepare('INSERT INTO insights (kind, key, data, run, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(kind, key) DO UPDATE SET data = excluded.data, run = excluded.run, updated_at = excluded.updated_at');
    await env.DB.batch(items.map(i => st.bind(i.kind, i.key || '', i.data, String(b.run), now)));
    return reply({ saved: items.length }, 200);
  }
  if (req.method === 'POST' && path === '/insights/finish') { // drop results an older run left behind, e.g. a curve that no longer qualifies
    const b = await req.json().catch(() => ({})); if (!b.run) return reply({ error: 'run required' }, 400);
    const r = await env.DB.prepare('DELETE FROM insights WHERE run <> ?').bind(String(b.run)).run();
    const days = (Array.isArray(b.days) ? b.days : []).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d.date) && d.n > 0), st = env.DB.prepare('INSERT INTO accuracy (date, n, data) VALUES (?, ?, ?) ON CONFLICT(date) DO UPDATE SET n = excluded.n, data = excluded.data');
    if (days.length) await env.DB.batch(days.slice(-90).map(d => st.bind(d.date, d.n, JSON.stringify(d))));
    return reply({ removed: r.meta.changes, days: days.length }, 200);
  }
  return reply({ error: 'not found' }, 404);
}

/** Called by purge(): everything worked out from the supplier's sales goes with them. Daily totals stay only if the owner keeps derived data. */
export async function purgeInsights(env, keepDerived) {
  let n = 0;
  for (const sql of ['DELETE FROM insights', 'DELETE FROM predictions', keepDerived ? `DELETE FROM accuracy WHERE n < ${MIN_KEPT}` : 'DELETE FROM accuracy']) n += (await env.DB.prepare(sql).run()).meta.changes;
  return n;
}
