// Private comps store (Cloudflare Worker + D1).
// - Pulls The Card API on a cron ONLY when the owner has switched pulling on (kv pull_enabled = "1").
// - Every route needs the owner's token (Authorization: Bearer OWNER_TOKEN). There is no public route that returns sales.
// - Every row carries provider + pulled_at, so POST /purge can delete all Card API data (and derived index values) at once.
import '../../../site/engine.js';
import * as TCA from '../../../scripts/sources/thecardapi.mjs';
import SEARCHES from './searches.json';
const E = globalThis.CardEngine;
const PROVIDER = 'thecardapi';
const SEARCHES_PER_RUN = 8, PAGES_PER_SEARCH = 3, TOP_SEARCHES = 10, TOP_PAGES = 10, DAILY_ROW_CAP = 45000, LOOKBACK_DAYS = 90;

const json = (body, status, env, req) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors(env, req) } });
const cors = (env, req) => { const o = req && req.headers.get('Origin'); return o && o === env.ALLOWED_ORIGIN ? { 'Access-Control-Allow-Origin': o, 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'GET, POST', Vary: 'Origin' } : {}; };
function authed(req, env) {
  const h = req.headers.get('Authorization') || '', t = h.replace(/^Bearer\s+/i, ''), k = env.OWNER_TOKEN || '';
  if (!k || k.length < 12 || t.length !== k.length) return false;
  let d = 0; for (let i = 0; i < k.length; i++) d |= k.charCodeAt(i) ^ t.charCodeAt(i); return d === 0;
}
const kvGet = async (env, k, d = null) => { const r = await env.DB.prepare('SELECT v FROM kv WHERE k = ?').bind(k).first(); return r ? r.v : d; };
const kvSet = (env, k, v) => env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, String(v)).run();

export function toRow(r, pulledAt) {
  const p = E.parseTitle(r.title || '');
  const grader = r.grader || (p.grader === 'Raw' ? 'Raw' : p.grader), grade = r.grade ?? p.grade;
  return { id: r.id, provider: PROVIDER, pulled_at: pulledAt, source: r.source, market: r.market, date: r.date, price: r.price, price_note: r.priceNote || null,
    sale_type: r.saleType || null, title: r.title, url: r.url || null, player: r.player, year: p.year || null, set_name: p.set || 'Unknown set', parallel: p.parallel || 'Base',
    run: p.run || null, grader: grader || null, grade: grade || null, gk: E.gradeKey(grader, grade), cert: E.certFromTitle(r.title) || null, lot: p.lot };
}
const COLS = ['id', 'provider', 'pulled_at', 'source', 'market', 'date', 'price', 'price_note', 'sale_type', 'title', 'url', 'player', 'year', 'set_name', 'parallel', 'run', 'grader', 'grade', 'gk', 'cert'];
async function insertRows(env, rows) {
  const stmt = env.DB.prepare(`INSERT OR IGNORE INTO sales (${COLS.join(',')}) VALUES (${COLS.map(() => '?').join(',')})`);
  const batch = rows.filter(r => !r.lot && r.id && r.player).map(r => stmt.bind(...COLS.map(c => r[c] ?? null)));
  for (let i = 0; i < batch.length; i += 100) await env.DB.batch(batch.slice(i, i + 100));
  return batch.length;
}

export async function pullSlice(env, { force = false, fetchImpl } = {}) {
  if (!force && (await kvGet(env, 'pull_enabled')) !== '1') return { skipped: 'pull is off' };
  const subscribed = (await kvGet(env, 'subscribed')) === '1';
  if (!subscribed && env.TRIAL_END && Date.now() >= Date.parse(env.TRIAL_END)) { await kvSet(env, 'pull_enabled', '0'); return { skipped: 'trial over: pull switched off' }; }
  if (!env.THECARDAPI_KEY) return { skipped: 'no THECARDAPI_KEY' };
  const today = new Date().toISOString().slice(0, 10);
  let used = (await kvGet(env, 'rows_day')) === today ? +(await kvGet(env, 'rows_used', 0)) : 0;
  if (used >= DAILY_ROW_CAP) return { skipped: 'daily row cap reached' };
  const from = new Date(Date.now() - LOOKBACK_DAYS * 864e5).toISOString().slice(0, 10);
  let cur = +(await kvGet(env, 'cursor', 0)) % SEARCHES.length, stored = 0, done = 0, errors = [];
  // After a full pass over every search, wait 6 hours before the next pass (new sales trickle in; rows count against the daily limit).
  const lastCycle = Date.parse(await kvGet(env, 'cycle_done_at', '') || 0);
  if (!force && cur === 0 && Date.now() - lastCycle < 6 * 3600e3) return { skipped: 'waiting for next pass' };
  const pulledAt = new Date().toISOString();
  if (fetchImpl) globalThis.fetch = fetchImpl;
  for (; done < SEARCHES_PER_RUN && used < DAILY_ROW_CAP; done++) {
    const w = SEARCHES[(cur + done) % SEARCHES.length];
    // The watchlist (most-traded cards, first in searches.json) gets deeper paging: every grade and numbered parallel
    // of the same card is what the grade and serial indexes learn from.
    const idx = (cur + done) % SEARCHES.length, maxPages = idx < TOP_SEARCHES ? TOP_PAGES : PAGES_PER_SEARCH;
    let cursor = null, pages = 0;
    do {
      const r = await TCA.sales(env.THECARDAPI_KEY, w.query, { from, cursor });
      if (r.error) { errors.push(`${r.error}`); if ([401, 403, 429].includes(r.error)) { done = SEARCHES_PER_RUN; } break; }
      used += r.list.length;
      const rows = TCA.rows(r.list, w).filter(x => !w.mustContain || String(x.title).toLowerCase().includes(w.mustContain.toLowerCase())).map(x => toRow(x, pulledAt));
      stored += await insertRows(env, rows);
      cursor = r.next; pages++;
    } while (cursor && pages < maxPages && used < DAILY_ROW_CAP);
  }
  if (cur + done >= SEARCHES.length) await kvSet(env, 'cycle_done_at', new Date().toISOString());
  await kvSet(env, 'cursor', (cur + done) % SEARCHES.length);
  await kvSet(env, 'rows_day', today); await kvSet(env, 'rows_used', used);
  await kvSet(env, 'last_pull', JSON.stringify({ at: pulledAt, searches: done, stored, errors: errors.slice(0, 5) }));
  return { searches: done, stored, rowsUsedToday: used, errors };
}

const pickRow = (r) => ({ id: r.id, source: 'The Card API', market: r.market, date: r.date, price: r.price, priceNote: r.price_note, saleType: r.sale_type, title: r.title, url: r.url,
  player: r.player, year: r.year, set: r.set_name, parallel: r.parallel, grader: r.grader, grade: r.grade, cert: r.cert, private: true });

// Terms §5: derived works made during a subscription may be kept if individual records can't be recovered from them;
// lists of individual sales must go. Index values are kept only if the owner opts in ({"keepDerived": true}).
async function purge(env, opts = {}) {
  const keepDerived = 'keepDerived' in opts ? opts.keepDerived : (await kvGet(env, 'keep_derived')) === '1';
  const a = await env.DB.prepare('DELETE FROM sales WHERE provider = ?').bind(PROVIDER).run();
  const b = keepDerived ? { meta: { changes: 0 } } : await env.DB.prepare('DELETE FROM index_values WHERE provider = ?').bind(PROVIDER).run();
  await kvSet(env, 'pull_enabled', '0'); await kvSet(env, 'last_purge', new Date().toISOString());
  return { deletedSales: a.meta.changes, deletedIndexValues: b.meta.changes, pullEnabled: false };
}
// Runs on every cron tick: deletes everything once PURGE_AFTER passes unless a paid plan was marked.
export async function tick(env) {
  if (env.PURGE_AFTER && Date.now() >= Date.parse(env.PURGE_AFTER) && (await kvGet(env, 'subscribed')) !== '1') {
    const c = await env.DB.prepare('SELECT COUNT(*) n FROM sales WHERE provider = ?').bind(PROVIDER).first();
    const iv = (await kvGet(env, 'keep_derived')) === '1' ? { n: 0 } : await env.DB.prepare('SELECT COUNT(*) n FROM index_values WHERE provider = ?').bind(PROVIDER).first();
    if (c.n || iv.n) return purge(env);
    return { skipped: 'purged' };
  }
  return pullSlice(env);
}

export async function handle(req, env) {
  const url = new URL(req.url), path = url.pathname.replace(/\/+$/, '') || '/';
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(env, req) });
  if (!authed(req, env)) return json({ error: 'sign in required' }, 401, env, req);
  const q = (k) => url.searchParams.get(k);
  if (req.method === 'GET' && path === '/status') {
    const c = await env.DB.prepare('SELECT COUNT(*) n, MIN(pulled_at) first, MAX(pulled_at) last, MIN(date) oldest, MAX(date) newest FROM sales WHERE provider = ?').bind(PROVIDER).first();
    const iv = await env.DB.prepare('SELECT COUNT(*) n FROM index_values WHERE provider = ?').bind(PROVIDER).first();
    return json({ provider: PROVIDER, trialEnd: env.TRIAL_END || null, purgeAfter: env.PURGE_AFTER || null, subscribed: (await kvGet(env, 'subscribed')) === '1', sales: c, indexValues: iv.n, pullEnabled: (await kvGet(env, 'pull_enabled')) === '1', lastPull: JSON.parse(await kvGet(env, 'last_pull', 'null')), searches: SEARCHES.length }, 200, env, req);
  }
  if (req.method === 'GET' && path === '/sales') {
    const player = q('player'); if (!player) return json({ error: 'player required' }, 400, env, req);
    const lim = Math.min(200, Math.max(1, +q('limit') || 50));
    let sql = 'SELECT * FROM sales WHERE player = ?', args = [player];
    for (const [k, col] of [['year', 'year'], ['set', 'set_name'], ['parallel', 'parallel'], ['gk', 'gk']]) if (q(k)) { sql += ` AND ${col} = ?`; args.push(k === 'year' ? +q(k) : q(k)); }
    const r = await env.DB.prepare(sql + ' ORDER BY date DESC LIMIT ?').bind(...args, lim).all();
    return json({ sales: r.results.map(pickRow) }, 200, env, req);
  }
  const cm = path.match(/^\/cert\/([0-9-]{5,15})$/);
  if (req.method === 'GET' && cm) {
    const r = await env.DB.prepare('SELECT * FROM sales WHERE cert = ? ORDER BY date DESC LIMIT 50').bind(cm[1]).all();
    return json({ sales: r.results.map(pickRow) }, 200, env, req);
  }
  if (req.method === 'GET' && path === '/export') { // owner-only, for the private backtest job
    const after = q('after') || '', since = q('since') || '', lim = Math.min(2000, +q('limit') || 1000);
    const r = await env.DB.prepare('SELECT * FROM sales WHERE id > ? AND date >= ? ORDER BY id LIMIT ?').bind(after, since, lim).all();
    const last = await env.DB.prepare('SELECT MAX(pulled_at) t FROM sales').first();
    return json({ sales: r.results.map(pickRow), next: r.results.length === lim ? r.results[r.results.length - 1].id : null, updatedAt: last.t || null }, 200, env, req);
  }
  if (req.method === 'GET' && path === '/index-values') {
    const r = await env.DB.prepare('SELECT player, date, method, value FROM index_values WHERE provider = ? AND (? IS NULL OR player = ?) ORDER BY player, date').bind(PROVIDER, q('player'), q('player')).all();
    return json({ values: r.results }, 200, env, req);
  }
  if (req.method === 'POST' && path === '/index-values') {
    const body = await req.json(), now = new Date().toISOString();
    const st = env.DB.prepare('INSERT INTO index_values (provider, player, date, method, value, computed_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(provider, player, date, method) DO UPDATE SET value = excluded.value, computed_at = excluded.computed_at');
    const b = (body.values || []).filter(v => v.player && v.date && isFinite(v.value)).map(v => st.bind(PROVIDER, v.player, v.date, v.method || 'adjusted', +v.value, now));
    for (let i = 0; i < b.length; i += 100) await env.DB.batch(b.slice(i, i + 100));
    return json({ saved: b.length }, 200, env, req);
  }
  if (req.method === 'POST' && path === '/settings') {
    const body = await req.json();
    if ('pullEnabled' in body) await kvSet(env, 'pull_enabled', body.pullEnabled ? '1' : '0');
    if ('subscribed' in body) await kvSet(env, 'subscribed', body.subscribed ? '1' : '0');
    if ('keepDerived' in body) await kvSet(env, 'keep_derived', body.keepDerived ? '1' : '0');
    return json({ pullEnabled: (await kvGet(env, 'pull_enabled')) === '1', subscribed: (await kvGet(env, 'subscribed')) === '1', keepDerived: (await kvGet(env, 'keep_derived')) === '1' }, 200, env, req);
  }
  if (req.method === 'POST' && path === '/pull') return json(await pullSlice(env, { force: url.searchParams.get('force') === '1' }), 200, env, req);
  if (req.method === 'POST' && path === '/purge') {
    const body = await req.json().catch(() => ({}));
    if (body.confirm !== 'DELETE-CARD-API') return json({ error: 'send {"confirm":"DELETE-CARD-API"}' }, 400, env, req);
    return json(await purge(env, body.keepDerived === true ? { keepDerived: true } : body.keepDerived === false ? { keepDerived: false } : undefined), 200, env, req);
  }
  return json({ error: 'not found' }, 404, env, req);
}

export default {
  fetch: (req, env) => handle(req, env).catch(e => json({ error: 'server error' }, 500, env, req)),
  scheduled: (ev, env, ctx) => ctx.waitUntil(tick(env).catch(() => {})),
};
