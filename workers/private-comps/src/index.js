// Private comps store (Cloudflare Worker + D1).
// - Pulls The Card API on a cron ONLY when the owner has switched pulling on (kv pull_enabled = "1").
// - Every route needs the owner's token (Authorization: Bearer OWNER_TOKEN). There is no public route that returns sales.
// - Every row carries provider + pulled_at, so POST /purge can delete all Card API data (and derived index values) at once.
import '../../../site/engine.js';
import * as TCA from '../../../scripts/sources/thecardapi.mjs';
import SEARCHES from './searches.json';
const ROSTER = [...new Set(SEARCHES.map(w => w.player).filter(Boolean))];
const EXCLUDED = new Set(['Caitlin Clark', 'Paige Bueckers', 'Angel Reese', "A'ja Wilson", 'Breanna Stewart', 'Sabrina Ionescu', 'JuJu Watkins']);
// Index cards are walked first, on their own position; the main pass covers everything else.
const CARDS = SEARCHES.filter(w => w.kind === 'card'), MAIN = SEARCHES.filter(w => w.kind !== 'card');
import { handleInsights, purgeInsights } from './insights.js';
import { parseCert, psaLookup } from '../../../scripts/lib/certs.mjs';
import { QUALITY_V, keepRow, namesPlayer } from '../../../scripts/lib/quality.mjs';
const E = globalThis.CardEngine;
const PROVIDER = 'thecardapi';
// Cloudflare D1 free tier (enforced since 2026-09-01): 100,000 rows written and 5,000,000 read a day, 500 MB a database.
// A stored sale writes ~3 rows (table, its text key, the card index; the cert index only when a cert exists), so at most
// DAILY_STORE_CAP new sales a day leaves room for kv, derived results and the app; status counts come from kv.
// The pull also stops once its own measured D1 row writes (meta.rows_written) reach PULL_WRITE_BUDGET for the UTC day,
// leaving ~35k for re-parses, migrations, the nightly derived results and the pricing job.
// Builder trial (thecardapi.com/pricing, 2026-12-24): 50,000 sales rows a day, 1 year of history.
// Cloudflare's free plan allows 50 outbound requests per run, so a run makes at most FETCHES_PER_RUN calls and
// resumes a search's paging on the next run.
// Cloudflare's free plan stops a request after 10 ms of processing (the caller sees 503), so sales are read in pages of this many at most.
// Callers page until `next` is empty (or `more` is false), so a smaller page only means more requests.
const EXPORT_PAGE = 500, EXPORT_READ_BUDGET = 3_000_000; // export rows read a day; the free plan allows 5M reads in all
const PAGE_SIZE = 100, FETCHES_PER_RUN = 40, PAGES_PER_SEARCH = 25, TOP_SEARCHES = 10, TOP_PAGES = 400, DAILY_ROW_CAP = 48000, DAILY_STORE_CAP = 28000, PULL_WRITE_BUDGET = 65000, LOOKBACK_DAYS = 365;

const json = (body, status, env, req) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors(env, req) } });
const cors = (env, req) => { const o = req && req.headers.get('Origin'); return o && o === env.ALLOWED_ORIGIN ? { 'Access-Control-Allow-Origin': o, 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Max-Age': '86400', Vary: 'Origin' } : {}; };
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
    sale_type: r.saleType || null, title: r.title, url: r.url || null, player: r.player, year: r.year || p.year || null, set_name: p.set || 'Unknown set', parallel: p.parallel || 'Base',
    run: r.run || p.run || null, grader: grader || null, grade: grade || null, gk: E.gradeKey(grader, grade), cert: r.cert || E.certFromTitle(r.title) || null, ucid: r.ucid || null, cfid: r.cfid || null, usid: r.usid || null, urid: r.urid || null, match_conf: r.matchConfidence || null, card_number: r.cardNumber || null, manufacturer: r.manufacturer || null, lot: p.lot };
}
const COLS = ['id', 'provider', 'pulled_at', 'source', 'market', 'date', 'price', 'price_note', 'sale_type', 'title', 'url', 'player', 'year', 'set_name', 'parallel', 'run', 'grader', 'grade', 'gk', 'cert', 'ucid', 'cfid', 'usid', 'urid', 'match_conf', 'card_number', 'manufacturer'];
async function insertRows(env, rows) {
  const stmt = env.DB.prepare(`INSERT OR IGNORE INTO sales (${COLS.join(',')}) VALUES (${COLS.map(() => '?').join(',')})`);
  const batch = rows.filter(r => !r.lot && r.id && r.player).map(r => stmt.bind(...COLS.map(c => r[c] ?? null)));
  let added = 0, written = 0;
  for (let i = 0; i < batch.length; i += 100) { const r = await env.DB.batch(batch.slice(i, i + 100)); added += r.reduce((a, x) => a + (x.meta.changes || 0), 0); written += r.reduce((a, x) => a + (x.meta.rows_written || 0), 0); }
  insertRows.written = (insertRows.written || 0) + written;
  return added;
}
// Counters for /status, written once per run (not per page: every kv write is a D1 row write).
async function bumpCounts(env, added, oldest, newest) {
  if (!added) return;
  await kvSet(env, 'n_sales', +(await kvGet(env, 'n_sales', 0)) + added);
  const o = await kvGet(env, 'oldest', ''), n = await kvGet(env, 'newest', '');
  if (oldest && (!o || oldest < o)) await kvSet(env, 'oldest', oldest); if (newest > n) await kvSet(env, 'newest', newest);
  await kvSet(env, 'updated_at', new Date().toISOString());
}

export async function pullSlice(env, { force = false, fetchImpl } = {}) {
  await migrate(env);
  if (!force && (await kvGet(env, 'pull_enabled')) !== '1') return { skipped: 'pull is off' };
  const subscribed = (await kvGet(env, 'subscribed')) === '1';
  if (!subscribed && env.TRIAL_END && Date.now() >= Date.parse(env.TRIAL_END)) { await kvSet(env, 'pull_enabled', '0'); return { skipped: 'trial over: pull switched off' }; }
  if (!env.THECARDAPI_KEY) return { skipped: 'no THECARDAPI_KEY' };
  const today = new Date().toISOString().slice(0, 10);
  let used = (await kvGet(env, 'rows_day')) === today ? +(await kvGet(env, 'rows_used', 0)) : 0;
  if (used >= DAILY_ROW_CAP) return { skipped: 'daily row cap reached' };
  let storedToday = (await kvGet(env, 'store_day')) === today ? +(await kvGet(env, 'stored_today', 0)) : 0;
  if (storedToday >= DAILY_STORE_CAP) return { skipped: 'daily database write cap reached' };
  const writesToday = (await kvGet(env, 'store_day')) === today ? +(await kvGet(env, 'writes_today', 0)) : 0;
  if (writesToday >= PULL_WRITE_BUDGET) return { skipped: 'daily write budget reached' };
  insertRows.written = 0;
  let cur = +(await kvGet(env, 'cursor', 0)) % MAIN.length, stored = 0, done = 0, fetches = 0, errors = [];
  let cursor = (await kvGet(env, 'page_cursor', '')) || null, pages = +(await kvGet(env, 'page_n', 0));
  // After a full pass over every search, wait 6 hours before the next pass (new sales trickle in; rows count against the daily limit).
  const lastCycle = Date.parse(await kvGet(env, 'cycle_done_at', '') || 0);
  if (!force && cur === 0 && !cursor && Date.now() - lastCycle < 6 * 3600e3) return { skipped: 'waiting for next pass' };
  // Deep history only on the first pass; later passes only fetch the last 2 weeks.
  const deep = !(await kvGet(env, 'deep_done_at', ''));
  const from = new Date(Date.now() - (deep ? LOOKBACK_DAYS : 14) * 864e5).toISOString().slice(0, 10);
  const pulledAt = new Date().toISOString();
  if (fetchImpl) globalThis.fetch = fetchImpl;
  let stop = false, runOldest = '', runNewest = '', skipped = 0, dropped = 0;
  const room = () => !stop && fetches < FETCHES_PER_RUN && used < DAILY_ROW_CAP && storedToday + stored < DAILY_STORE_CAP && writesToday + (insertRows.written || 0) < PULL_WRITE_BUDGET;
  try {
  // One fixed list of searches walked page by page, resuming across runs from its own saved position.
  const walk = async (list, key, maxPagesOf) => {
    let i = +(await kvGet(env, key + '_i', 0)), c = (await kvGet(env, key + '_cursor', '')) || null, pg = +(await kvGet(env, key + '_pages', 0));
    while (i < list.length && room()) {
      const w = list[i];
      const r = await TCA.sales(env.THECARDAPI_KEY, w.query, { from: w.from, to: w.to, cursor: c, limit: PAGE_SIZE, platform: w.platform }); fetches++;
      if (r.error) { errors.push(`${r.error}`); if ([401, 403, 429].includes(r.error)) { stop = true; break; } c = null; }
      else {
        used += r.list.length;
        const rows = TCA.rows(r.list, w).filter(x => keepRow(x, { ...w, roster: ROSTER })).map(x => toRow(x, pulledAt)); dropped += r.list.length - rows.length;
        stored += await insertRows(env, rows);
        for (const x of rows) if (x.date && !x.lot) { if (x.date > runNewest) runNewest = x.date; if (!runOldest || x.date < runOldest) runOldest = x.date; }
        c = r.next || null; pg++;
      }
      if (!c || pg >= maxPagesOf(w)) { c = null; pg = 0; i++; }
    }
    await kvSet(env, key + '_i', i); await kvSet(env, key + '_cursor', c || ''); await kvSet(env, key + '_pages', pg);
    return i >= list.length;
  };
  // Cards looked up by cert come first (a person is waiting on them), then the list is cleared once all are fetched.
  { const wanted = JSON.parse(await kvGet(env, 'wanted', '[]'));
    if (wanted.length && await walk(wanted, 'wanted', () => 3)) { const now = JSON.parse(await kvGet(env, 'wanted', '[]')); await kvSet(env, 'wanted', JSON.stringify(now.slice(wanted.length))); await kvSet(env, 'wanted_i', 0); } }
  // Index cards come first until each has been fetched once (a new card list starts over), then the daily newest sales.
  const cardsKey = CARDS.length + '|' + (CARDS[0] && CARDS[0].query);
  if ((await kvGet(env, 'cards_list')) !== cardsKey) { await kvSet(env, 'cards_list', cardsKey); await kvSet(env, 'cards_i', 0); await kvSet(env, 'cards_cursor', ''); await kvSet(env, 'cards_pages', 0); await kvSet(env, 'cards2_i', 0); await kvSet(env, 'cards2_cursor', ''); await kvSet(env, 'cards2_pages', 0); }
  // First the newest page of every card (breadth brings more players into the indexes), then pages 2-5 of each.
  if (CARDS.length && await walk(CARDS, 'cards', () => 1)) await walk(CARDS, 'cards2', (w) => w.pages || 5);
  // Each day starts with the newest sales: every tracked player over the last 3 days, before any older history.
  if ((await kvGet(env, 'recent_day')) !== today) { await kvSet(env, 'recent_day', today); await kvSet(env, 'recent_i', 0); await kvSet(env, 'recent_cursor', ''); await kvSet(env, 'recent_pages', 0); }
  const rFrom = new Date(Date.now() - RECENT_DAYS * 864e5).toISOString().slice(0, 10);
  await walk(ROSTER.map(p => ({ query: p, player: p, from: rFrom })), 'recent', () => RECENT_PAGES);
  while (room()) {
    const idx = cur % MAIN.length, w = MAIN[idx];
    // The watchlist (most-traded cards, first in searches.json) pages through its whole history: every grade and
    // numbered parallel of the same card is what the grade and serial indexes learn from.
    const maxPages = w.pages || (idx < TOP_SEARCHES ? TOP_PAGES : PAGES_PER_SEARCH);
    // After the first full pass, closed date windows are done: only windows reaching into the last 14 days are refetched.
    if (!deep && w.to && w.to < from) { cursor = null; pages = 0; done++; cur = (cur + 1) % MAIN.length; if (cur === 0) { await kvSet(env, 'cycle_done_at', new Date().toISOString()); break; } if (++skipped > MAIN.length) break; continue; }
    const r = await TCA.sales(env.THECARDAPI_KEY, w.query, { from: w.from || from, to: w.to, cursor, limit: PAGE_SIZE, platform: w.platform, category: w.category }); fetches++;
    if (r.error) { errors.push(`${r.error}`); if ([401, 403, 429].includes(r.error)) { stop = true; break; } cursor = null; }
    else {
      used += r.list.length;
      const rows = TCA.rows(r.list, w).filter(x => keepRow(x, { ...w, roster: ROSTER })).map(x => toRow(x, pulledAt)); dropped += r.list.length - rows.length;
      stored += await insertRows(env, rows);
      for (const x of rows) if (x.date && !x.lot) { if (x.date > runNewest) runNewest = x.date; if (!runOldest || x.date < runOldest) runOldest = x.date; }
      if (!rows.length && r.list.length && !errors.includes('rows dropped')) errors.push('rows dropped: check field mapping');
      cursor = r.next || null; pages++;
    }
    if (!cursor || pages >= maxPages) {
      cursor = null; pages = 0; done++; cur = (cur + 1) % MAIN.length;
      if (cur === 0) { await kvSet(env, 'cycle_done_at', new Date().toISOString()); if (deep) await kvSet(env, 'deep_done_at', new Date().toISOString()); if (!force) break; }
    }
  }
  } catch (e) { errors.push('store: ' + String(e && e.message || e).slice(0, 120)); stop = true; }
  // Saved even after a failure, so the next run doesn't refetch (and pay for) the same pages.
  try {
    await bumpCounts(env, stored, runOldest, runNewest);
    await kvSet(env, 'cursor', cur); await kvSet(env, 'page_cursor', cursor || ''); await kvSet(env, 'page_n', pages);
    await kvSet(env, 'store_day', today); await kvSet(env, 'stored_today', storedToday + stored); await kvSet(env, 'writes_today', writesToday + (insertRows.written || 0) + 12);
  } catch {}
  await kvSet(env, 'rows_day', today); await kvSet(env, 'rows_used', used);
  await kvSet(env, 'last_pull', JSON.stringify({ at: pulledAt, searches: done, fetches, stored, dropped, nextSearch: cur, of: MAIN.length, cardsDone: +(await kvGet(env, "cards_i", 0)), cards: CARDS.length, deep, errors: errors.slice(0, 5) }));
  return { searches: done, fetches, stored, dropped, rowsUsedToday: used, nextSearch: cur, deep, errors };
}

// Rows stored before the quality filter existed are kept, but left out when read.
const good = (r) => r.provider !== 'thecardapi' || (!EXCLUDED.has(r.player) && keepRow({ price: r.price, title: r.title }, { player: r.player, roster: ROSTER })); // WNBA players are hidden (Dade: basketball is NBA only)
const pickRow = (r) => ({ id: r.id, source: 'The Card API', market: r.market, date: r.date, price: r.price, priceNote: r.price_note, saleType: r.sale_type, title: r.title, url: r.url,
  player: r.player, year: r.year, set: r.set_name, parallel: r.parallel, run: r.run, grader: r.grader, grade: r.grade, cert: r.cert, ucid: r.ucid || null, cfid: r.cfid || null, usid: r.usid || null, urid: r.urid || null, matchConfidence: r.match_conf ?? null, cardNumber: r.card_number || null, private: true });

// Terms §5: derived works made during a subscription may be kept if individual records can't be recovered from them;
// lists of individual sales must go. Index values are kept only if the owner opts in ({"keepDerived": true}).
async function purge(env, opts = {}) {
  const keepDerived = 'keepDerived' in opts ? opts.keepDerived : (await kvGet(env, 'keep_derived')) === '1';
  const a = await env.DB.prepare('DELETE FROM sales WHERE provider = ?').bind(PROVIDER).run();
  const b = keepDerived ? { meta: { changes: 0 } } : await env.DB.prepare('DELETE FROM index_values WHERE provider = ?').bind(PROVIDER).run();
  if (!keepDerived) await env.DB.prepare('DELETE FROM derived').run().catch(() => {});
  await purgeInsights(env, keepDerived);
  await kvSet(env, 'pull_enabled', '0'); await kvSet(env, 'last_purge', new Date().toISOString());
  for (const k of ['n_sales', 'oldest', 'newest']) await kvSet(env, k, k === 'n_sales' ? 0 : '');
  return { deletedSales: a.meta.changes, deletedIndexValues: b.meta.changes, pullEnabled: false };
}
// ---------- Migrations + re-parse (parser improvements reach rows already stored; a few hundred rows a tick, inside D1 limits)
const RECENT_DAYS = 3, RECENT_PAGES = 3;
const SCHEMA_V = 5, PARSER_V = 5; // 3: autographs, season years, slab grades and inserts read correctly; 4: one short name per grading company; 5: more inserts and Select levels
async function migrate(env) {
  if (+(await kvGet(env, 'schema_v', 1)) < 2) {
    for (const c of ['ucid TEXT', 'card_number TEXT', 'manufacturer TEXT']) { try { await env.DB.prepare('ALTER TABLE sales ADD COLUMN ' + c).run(); } catch {} }
    try { await env.DB.prepare('CREATE INDEX IF NOT EXISTS sales_ucid ON sales (ucid)').run(); } catch {}
    await kvSet(env, 'schema_v', 2);
  }
  if (+(await kvGet(env, 'schema_v', 1)) < 3) {
    // Fewer index writes per stored sale (D1 free tier: 100k row writes a day). Cert index only where a cert exists.
    for (const q of ['DROP INDEX IF EXISTS sales_provider', 'DROP INDEX IF EXISTS sales_ucid', 'DROP INDEX IF EXISTS sales_cert', 'CREATE INDEX IF NOT EXISTS sales_cert ON sales (cert) WHERE cert IS NOT NULL'])
      { try { await env.DB.prepare(q).run(); } catch {} }
    await kvSet(env, 'schema_v', 3);
  }
  if (+(await kvGet(env, 'schema_v', 1)) < 4) {
    // Rows stored before the sale-type fix called auctions "fixed"; the raw type isn't kept, so mark them unknown.
    try { await env.DB.prepare("UPDATE sales SET sale_type = NULL WHERE provider = 'thecardapi' AND sale_type = 'fixed'").run(); } catch {}
    await kvSet(env, 'schema_v', 4);
  }
  if (+(await kvGet(env, 'schema_v', 1)) < 5) {
    for (const c of ['cfid TEXT', 'usid TEXT', 'urid TEXT', 'match_conf REAL']) { try { await env.DB.prepare('ALTER TABLE sales ADD COLUMN ' + c).run(); } catch {} }
    await kvSet(env, 'schema_v', 5);
  }
}
export async function reparse(env, n = 300) {
  await migrate(env);
  if (+(await kvGet(env, 'parser_v', 1)) >= PARSER_V) return { done: true };
  const after = await kvGet(env, 'reparse_after', '');
  const r = await env.DB.prepare('SELECT id, title, grader, grade, run FROM sales WHERE id > ? ORDER BY id LIMIT ?').bind(after, n).all();
  const st = env.DB.prepare('UPDATE sales SET year = ?, set_name = ?, parallel = ?, run = ?, grader = ?, gk = ? WHERE id = ? AND (IFNULL(gk, \'\') != ? OR IFNULL(set_name, \'\') != ? OR IFNULL(parallel, \'\') != ? OR IFNULL(run, 0) != IFNULL(?, 0))');
  const batch = r.results.map(x => { const p = E.parseTitle(x.title || ''); const set = p.set || 'Unknown set', par = p.parallel || 'Base', run = x.run || p.run || null;
    const gk = E.gradeKey(x.grader, x.grade);
    return st.bind(p.year || null, set, par, run, x.grader ? E.graderCode(x.grader) : null, gk, x.id, gk, set, par, run); });
  let changed = 0; for (let i = 0; i < batch.length; i += 100) { const b = await env.DB.batch(batch.slice(i, i + 100)); changed += b.reduce((a, y) => a + (y.meta.changes || 0), 0); }
  if (r.results.length < n) { await kvSet(env, 'parser_v', PARSER_V); await kvSet(env, 'reparse_after', ''); return { done: true, changed }; }
  await kvSet(env, 'reparse_after', r.results[r.results.length - 1].id); return { done: false, changed };
}

// Runs on every cron tick: deletes everything once PURGE_AFTER passes unless a paid plan was marked.
const CERT_KEEP_DAYS = 59; // PSA: cache up to 60 days
export async function tick(env) {
  try { await env.DB.prepare('DELETE FROM certs WHERE checked_at < ?').bind(new Date(Date.now() - CERT_KEEP_DAYS * 864e5).toISOString()).run(); } catch {}
  if (env.PURGE_AFTER && Date.now() >= Date.parse(env.PURGE_AFTER) && (await kvGet(env, 'subscribed')) !== '1') {
    const c = await env.DB.prepare('SELECT 1 n FROM sales WHERE provider = ? LIMIT 1').bind(PROVIDER).first() || { n: 0 };
    const iv = (await kvGet(env, 'keep_derived')) === '1' ? { n: 0 } : await env.DB.prepare('SELECT 1 n FROM index_values WHERE provider = ? LIMIT 1').bind(PROVIDER).first() || { n: 0 };
    if (c.n || iv.n) return purge(env);
    return { skipped: 'purged' };
  }
  await reparse(env).catch(() => {});
  return pullSlice(env);
}

// ---------- Permanent archive (env.ARCHIVE, its own database; purge() never touches it)
const ARCHIVE_ORIGINS = new Set(['owner-import', 'community']);
const ACOLS = ['id', 'origin', 'added_at', 'source', 'market', 'date', 'price', 'title', 'url', 'player', 'year', 'set_name', 'parallel', 'run', 'grader', 'grade', 'gk', 'cert'];
const hash = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].slice(0, 12).map(b => b.toString(16).padStart(2, '0')).join('');
export async function archiveRows(env, origin, list) {
  if (!env.ARCHIVE) return { error: 'archive not set up' };
  if (!ARCHIVE_ORIGINS.has(origin)) return { error: 'origin must be owner-import or community' };
  const now = new Date().toISOString(), out = [];
  let refused = 0;
  for (const s of (list || []).slice(0, 5000)) {
    if (!s || s.private || /card api/i.test(String(s.source || '')) || s.listing === true) { refused++; continue; } // never Card API rows or live listings
    const price = +s.price, date = String(s.date || '').slice(0, 10);
    if (!(price > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !s.title) { refused++; continue; }
    const p = E.parseTitle(s.title); if (p.lot) { refused++; continue; }
    const grader = s.grader || (p.grader === 'Raw' ? 'Raw' : p.grader), grade = s.grade ?? p.grade;
    const eb = String(s.url || '').match(/ebay\.[a-z.]+\/itm\/(?:[^/]*\/)?(\d{9,15})/);
    const id = eb ? 'ebay:' + eb[1] : s.url ? 'url:' + await hash(s.url) : 'h:' + await hash([date, price, s.title].join('|'));
    out.push({ id, origin, added_at: now, source: s.source || null, market: s.market || null, date, price, title: s.title, url: s.url || null,
      player: s.player || p.player || null, year: s.year || p.year || null, set_name: s.set || p.set || 'Unknown set', parallel: s.parallel || p.parallel || 'Base',
      run: s.run || p.run || null, grader: grader || null, grade: grade || null, gk: E.gradeKey(grader, grade), cert: s.cert || E.certFromTitle(s.title) || null });
  }
  const stmt = env.ARCHIVE.prepare(`INSERT OR IGNORE INTO archive (${ACOLS.join(',')}) VALUES (${ACOLS.map(() => '?').join(',')})`);
  let added = 0; const newIds = [];
  for (let i = 0; i < out.length; i += 100) {
    const part = out.slice(i, i + 100), r = await env.ARCHIVE.batch(part.map(r => stmt.bind(...ACOLS.map(c => r[c] ?? null))));
    r.forEach((x, k) => { if (x.meta.changes) { added++; newIds.push(part[k].id); } });
  }
  // newIds = only rows this call added (safe to undo); ids = every row it matched, including ones already archived.
  return { received: (list || []).length, added, duplicates: out.length - added, refused, newIds, ids: [...new Set(out.map(r => r.id))] };
}
const pickArchive = (r) => ({ id: r.id, source: r.source || (r.origin === 'community' ? 'Shared sales' : 'Your imports'), origin: r.origin, market: r.market, date: r.date, price: r.price, title: r.title, url: r.url,
  player: r.player, year: r.year, set: r.set_name, parallel: r.parallel, run: r.run, grader: r.grader, grade: r.grade, cert: r.cert, archived: true });

// ---------- Cert lookup for "add to collection by cert" (PSA Cert API; key stays a Worker secret)
const PSA_DAILY = 25; // PSA's free tier
export async function certLookup(env, grader, cert, { fetchImpl } = {}) {
  const c = parseCert(`${grader}:${cert}`); if (!c) return { error: 'not-found', message: 'not a valid cert number' };
  const row = await env.DB.prepare('SELECT data, not_found, checked_at FROM certs WHERE key = ?').bind(c.key).first();
  // PSA allows caching lookup results for up to 60 days, not keeping them: found certs are re-fetched after 60 days
  // (and deleted by the 15-minute tick). "Not found" is retried after a day (new slabs take a few days to show up).
  const age = row ? Date.now() - Date.parse(row.checked_at) : Infinity;
  if (row && (row.not_found ? age < 864e5 : age < CERT_KEEP_DAYS * 864e5)) return row.not_found ? { error: 'not-found', cached: true } : { cert: JSON.parse(row.data), cached: true };
  if (c.grader !== 'PSA') return { error: 'unsupported' };
  if (!env.PSA_API_KEY) return { error: 'pending' };
  const today = new Date().toISOString().slice(0, 10);
  const used = (await kvGet(env, 'psa_day')) === today ? +(await kvGet(env, 'psa_used', 0)) : 0;
  if (used >= PSA_DAILY) return { error: 'limit' };
  await kvSet(env, 'psa_day', today); await kvSet(env, 'psa_used', used + 1);
  const r = await psaLookup(c.cert, env.PSA_API_KEY, fetchImpl || fetch);
  if (r.stop) return { error: /limit/i.test(r.stop) ? 'limit' : 'pending' };
  if (r.retry) return { error: 'unreachable' };
  const now = new Date().toISOString(), entry = { ...r, grader: c.grader, cert: c.cert, notFound: !!r.notFound, checkedAt: now };
  await env.DB.prepare('INSERT INTO certs (key, data, not_found, checked_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data, not_found = excluded.not_found, checked_at = excluded.checked_at')
    .bind(c.key, JSON.stringify(entry), r.notFound ? 1 : 0, now).run();
  if (!r.notFound && entry.subject && entry.year) await wantCard(env, entry);
  return r.notFound ? { error: 'not-found' } : { cert: entry };
}
// A card someone looked up by cert is wanted: the next pull fetches its sales ahead of the deep history.
async function wantCard(env, c) {
  const player = String(c.subject).split(' / ')[0].toLowerCase().replace(/\b\w/g, m => m.toUpperCase());
  const query = [c.year, c.brand, player, c.cardNumber ? '#' + c.cardNumber : ''].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  const list = JSON.parse(await kvGet(env, 'wanted', '[]'));
  if (list.some(w => w.query === query) || list.length >= 200) return;
  list.push({ player, query, from: '2026-01-01', kind: 'wanted' }); await kvSet(env, 'wanted', JSON.stringify(list));
}

// ---------- Public routes for app visitors (no sign-in). Two switches, both OFF by default:
//   public_derived = 1 → per-card summaries (medians of 3+ sales) and index series (derived works, terms §4a/§5)
//   public_sales   = 1 → also up to 20 recent individual sales of the one card asked for (paid plan only, §4a)
// Never a bulk route: one card or one index per request, 60 requests a minute per visitor, cached 5 minutes.
// Terms §4 forbid exposing the data "in a way that allows third parties to extract it in bulk".
const PUBLIC_MAX_SALES = 20;
const pub = (body, env, req) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300', ...cors(env, req) } });
const med = (a) => { const v = [...a].sort((x, y) => x - y), n = v.length; return n ? (n % 2 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2) : null; };
const getDerived = async (env, key) => { const r = await env.DB.prepare('SELECT json, updated_at FROM derived WHERE key = ?').bind(key).first().catch(() => null); return r ? { data: JSON.parse(r.json), updatedAt: r.updated_at } : null; };
async function publicRoute(req, env, path, q) {
  const derived = (await kvGet(env, 'public_derived')) === '1', salesOn = derived && (await kvGet(env, 'public_sales')) === '1';
  if (path === '/public/card') {
    const empty = { sales: [], summary: null, updatedAt: null };
    const player = q('player'); if (!derived || !player) return empty;
    let sql = 'SELECT date, price, market, title, url, grader, grade, gk, run FROM sales WHERE player = ? AND date >= ?', args = [player, new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10)];
    for (const [k, col] of [['year', 'year'], ['set', 'set_name'], ['parallel', 'parallel'], ['gk', 'gk']]) if (q(k)) { sql += ` AND ${col} = ?`; args.push(k === 'year' ? +q(k) : q(k)); }
    if (!q('set') || !q('gk')) return empty; // one exact card and grade per request
    const r = (await env.DB.prepare(sql + " AND (price_note IS NULL OR price_note != 'best-offer-unknown') ORDER BY date DESC LIMIT 2000").bind(...args).all()).results.filter(x => keepRow({ price: x.price, title: x.title }, { player, roster: ROSTER }));
    const since = (d) => new Date(Date.now() - d * 864e5).toISOString().slice(0, 10), s30 = since(30), s90 = since(90);
    const p30 = r.filter(x => x.date >= s30).map(x => x.price), p90 = r.filter(x => x.date >= s90).map(x => x.price);
    // weekly medians (weeks ending Sunday), only weeks with 3+ sales: a derived series, no single sale recoverable
    const wk = new Map(); for (const x of r) { const d = new Date(x.date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + ((7 - d.getUTCDay()) % 7)); const k = d.toISOString().slice(0, 10); (wk.get(k) || wk.set(k, []).get(k)).push(x.price); }
    const weekly = [...wk].filter(([, v]) => v.length >= 3).map(([date, v]) => ({ date, median: med(v), n: v.length })).sort((a, b) => a.date < b.date ? -1 : 1);
    const pc = await getDerived(env, 'cards:' + player), card = pc && pc.data.cards.find(c => String(c.year || '') === String(q('year') || c.year || '') && c.set === q('set') && c.parallel === (q('parallel') || 'Base') && c.gk === q('gk'));
    const summary = { n30: p30.length, median30: p30.length >= 3 ? med(p30) : null, n90: p90.length, median90: p90.length >= 3 ? med(p90) : null, source: 'The Card API' };
    return { value: card ? card.value : null, weekly, sales: salesOn ? r.slice(0, PUBLIC_MAX_SALES).map(x => ({ date: x.date, price: x.price, market: x.market, title: x.title, url: x.url, grader: x.grader, grade: x.grade, run: x.run, source: 'The Card API' })) : [], summary, updatedAt: await kvGet(env, 'updated_at', null) };
  }
  if (path === '/public/index') {
    const player = q('sport') ? 'sport:' + q('sport') : q('player'); if (!derived || !player) return { values: [], updatedAt: null };
    const r = await env.DB.prepare('SELECT date, value FROM index_values WHERE provider = ? AND player = ? AND method = ? ORDER BY date').bind(PROVIDER, player, q('method') || 'adjusted').all();
    return { values: r.results, updatedAt: await kvGet(env, 'index_updated_at', null) };
  }
  if (path === '/public/ratios') {
    const kind = q('kind'), empty = kind === 'parallel-list' ? { versions: [], sets: [] } : kind === 'parallel' ? { now: null, series: [], updatedAt: null } : { T: 0, t0: null, grade: {}, series: {}, updatedAt: null };
    if (!derived) return empty;
    if (kind === 'grade') { const d = await getDerived(env, 'grade'); return d ? { ...d.data, updatedAt: d.updatedAt } : empty; }
    if (kind === 'parallel-list') { const d = await getDerived(env, 'parallel-list'); return d ? { ...d.data, updatedAt: d.updatedAt } : empty; }
    if (kind === 'parallel-now') { // every precomputed pair's current ratio in one scope (no series), one request per screen
      const d = await getDerived(env, 'parallel:' + (q('set') || '*')); if (!d) return { now: {}, updatedAt: null };
      return { now: Object.fromEntries(Object.entries(d.data.pairs).map(([k, v]) => [k, v.now])), updatedAt: d.updatedAt };
    }
    if (kind === 'parallel') {
      const d = await getDerived(env, 'parallel:' + (q('set') || '*')); const p = d && d.data.pairs[(q('a') || '') + '|' + (q('b') || '')];
      return p ? { now: p.now, series: p.series, updatedAt: d.updatedAt } : empty;
    }
    return empty;
  }
  if (path === '/public/cards') {
    const qq = String(q('q') || '').toLowerCase().trim(); if (!derived || qq.length < 2) return { cards: [] };
    const list = await getDerived(env, 'cards-players'); if (!list) return { cards: [] };
    const words = qq.split(/\s+/), players = list.data.players.filter(p => words.some(w => w.length > 1 && p.player.toLowerCase().includes(w))).slice(0, 5), out = [];
    for (const p of players) {
      const d = await getDerived(env, 'cards:' + p.player); if (!d) continue;
      const rest = words.filter(w => !p.player.toLowerCase().includes(w)), seen = new Set();
      for (const c of d.data.cards) {
        const hay = `${c.year || ''} ${c.set} ${c.parallel} ${c.gk}`.toLowerCase(); if (!rest.every(w => hay.includes(w))) continue;
        const k = `${c.year}|${c.set}|${c.parallel}`; if (seen.has(k)) continue; seen.add(k);
        out.push({ player: p.player, year: c.year, set: c.set, parallel: c.parallel, run: c.run, n: c.n }); if (out.length >= 30) break;
      }
      if (out.length >= 30) break;
    }
    return { cards: out };
  }
  if (path === '/public/indexes') {
    if (!derived) return { players: [], updatedAt: null };
    const r = await env.DB.prepare('SELECT player, MAX(date) date FROM index_values WHERE provider = ? GROUP BY player ORDER BY player').bind(PROVIDER).all();
    return { players: r.results, updatedAt: await kvGet(env, 'index_updated_at', null) };
  }
  return null;
}

export async function handle(req, env) {
  const url = new URL(req.url), path = url.pathname.replace(/\/+$/, '') || '/';
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(env, req) });
  if (req.method === 'GET' && path.startsWith('/public/')) {
    const ip = req.headers.get('CF-Connecting-IP') || 'x';
    if (env.PUBLIC_LIMIT) { const { success } = await env.PUBLIC_LIMIT.limit({ key: ip }); if (!success) return new Response(JSON.stringify({ error: 'slow down' }), { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '60', ...cors(env, req) } }); }
    const cache = typeof caches !== 'undefined' ? caches.default : null, ck = new Request(url.toString());
    if (cache) { const hit = await cache.match(ck); if (hit) return hit; }
    const body = await publicRoute(req, env, path, (k) => url.searchParams.get(k));
    if (!body) return json({ error: 'not found' }, 404, env, req);
    const res = pub(body, env, req);
    if (cache) await cache.put(ck, res.clone()).catch(() => {});
    return res;
  }
  if (!authed(req, env)) return json({ error: 'sign in required' }, 401, env, req);
  const q = (k) => url.searchParams.get(k);
  if (req.method === 'GET' && path === '/status') {
    // Counts kept in kv (a COUNT(*) would read every row, against D1's daily read limit). ?exact=1 recounts.
    let c;
    if (q('exact') === '1') { c = await env.DB.prepare('SELECT COUNT(*) n, MIN(date) oldest, MAX(date) newest FROM sales WHERE provider = ?').bind(PROVIDER).first(); await kvSet(env, 'n_sales', c.n); }
    else c = { n: +(await kvGet(env, 'n_sales', 0)), oldest: await kvGet(env, 'oldest', null), newest: await kvGet(env, 'newest', null) };
    c.last = await kvGet(env, 'updated_at', null);
    const iv = await env.DB.prepare('SELECT COUNT(*) n FROM index_values WHERE provider = ?').bind(PROVIDER).first(); // small table
    return json({ provider: PROVIDER, trialEnd: env.TRIAL_END || null, purgeAfter: env.PURGE_AFTER || null, subscribed: (await kvGet(env, 'subscribed')) === '1', sales: c, indexValues: iv.n, pullEnabled: (await kvGet(env, 'pull_enabled')) === '1', lastPull: JSON.parse(await kvGet(env, 'last_pull', 'null')), searches: SEARCHES.length, today: { day: await kvGet(env, 'store_day', null), apiRows: +(await kvGet(env, 'rows_used', 0)), stored: +(await kvGet(env, 'stored_today', 0)), pullWrites: +(await kvGet(env, 'writes_today', 0)) }, ids: url.searchParams.get('ids') ? await env.DB.prepare("SELECT COUNT(*) AS n, COUNT(ucid) AS ucid, COUNT(cfid) AS cfid, COUNT(usid) AS usid FROM sales WHERE pulled_at >= ?").bind(new Date().toISOString().slice(0, 10)).first() : undefined }, 200, env, req);
  }
  if (req.method === 'GET' && path === '/sales') {
    const player = q('player'); if (!player) return json({ error: 'player required' }, 400, env, req);
    const lim = Math.min(200, Math.max(1, +q('limit') || 50));
    let sql = 'SELECT * FROM sales WHERE player = ?', args = [player];
    for (const [k, col] of [['year', 'year'], ['set', 'set_name'], ['parallel', 'parallel'], ['gk', 'gk']]) if (q(k)) { sql += ` AND ${col} = ?`; args.push(k === 'year' ? +q(k) : q(k)); }
    const r = await env.DB.prepare(sql + ' ORDER BY date DESC LIMIT ?').bind(...args, lim).all();
    return json({ sales: r.results.filter(good).map(pickRow) }, 200, env, req);
  }
  if (req.method === 'GET' && path === '/debug/count') { // how many sales the API has for a query and date window (counts only)
    const r = await TCA.sales(env.THECARDAPI_KEY, q('q') === '*' ? '' : (q('q') || 'Topps Chrome'), { from: q('from') || undefined, to: q('to') || undefined, limit: q('limit') || undefined, platform: q('platform') || undefined, category: q('category') || undefined });
    return json(r.error ? { error: r.error } : { q: q('q'), platform: q('platform'), from: q('from'), to: q('to'), pagination: r.pagination, items: r.list.length, oldest: r.list.reduce((a, x) => !a || (x.sale_date || '') < a ? x.sale_date : a, ''), newest: r.list.reduce((a, x) => (x.sale_date || '') > a ? x.sale_date : a, '') }, 200, env, req);
  }
  if (req.method === 'GET' && path === '/debug/quality') { // data-quality counts only (one scan of the table each), safe for public logs
    const one = async (sql) => (await env.DB.prepare(sql).first()) || {};
    return json({
      sales: (await one('SELECT COUNT(*) n FROM sales')).n,
      sameUrl: await one('SELECT COUNT(*) groups, COALESCE(SUM(c) - COUNT(*), 0) extra FROM (SELECT COUNT(*) c FROM sales WHERE url IS NOT NULL AND url != \'\' GROUP BY url HAVING c > 1)'),
      sameTitlePriceDay: await one('SELECT COUNT(*) groups, COALESCE(SUM(c) - COUNT(*), 0) extra FROM (SELECT COUNT(*) c FROM sales GROUP BY title, price, date HAVING c > 1)'),
      noGrade: (await one("SELECT COUNT(*) n FROM sales WHERE gk IS NULL OR gk = ''")).n,
      raw: (await one("SELECT COUNT(*) n FROM sales WHERE grader = 'Raw'")).n,
      noSet: (await one('SELECT COUNT(*) n FROM sales WHERE set_name IS NULL')).n,
      noYear: (await one('SELECT COUNT(*) n FROM sales WHERE year IS NULL')).n,
      byMarket: (await env.DB.prepare('SELECT market, COUNT(*) n FROM sales GROUP BY market ORDER BY n DESC LIMIT 10').all()).results,
      topGrades: (await env.DB.prepare('SELECT gk, COUNT(*) n FROM sales GROUP BY gk ORDER BY n DESC LIMIT 12').all()).results,
    }, 200, env, req);
  }
  if (req.method === 'GET' && path === '/debug/shape') { // field NAMES and types only, never values: safe for public logs
    const w = SEARCHES[0], r = await TCA.sales(env.THECARDAPI_KEY, w.query, { from: new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10) });
    if (r.error) return json({ error: r.error, text: String(r.text || '').replace(/[0-9a-f]{20,}/gi, '…').slice(0, 160) }, 200, env, req);
    const it = r.list[0] || {}, types = Object.fromEntries(Object.entries(it).map(([k, v]) => [k, Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v]));
    const mapped = TCA.rows(r.list, w), enums = (k) => [...new Set(r.list.map(x => x[k]).filter(v => v != null).map(String))].slice(0, 12);
    return json({ topKeys: r.keys, pagination: r.pagination, meta: r.meta, saleTypes: enums('sale_type'), listingTypes: enums('listing_type'), platforms: enums('platform'), graders: enums('grading_company'), items: r.list.length, hasNext: !!r.next, itemFields: types, mappedRows: mapped.length, keptAfterFilter: mapped.filter(x => keepRow(x, w)).length }, 200, env, req);
  }
  const lm = path.match(/^\/cert-lookup\/([A-Za-z]+)\/([0-9-]{5,16})$/);
  if (req.method === 'GET' && lm) return json(await certLookup(env, lm[1].toUpperCase(), lm[2]), 200, env, req);
  const cm = path.match(/^\/cert\/([0-9-]{5,15})$/);
  if (req.method === 'GET' && cm) {
    const r = await env.DB.prepare('SELECT * FROM sales WHERE cert = ? ORDER BY date DESC LIMIT 50').bind(cm[1]).all();
    return json({ sales: r.results.filter(good).map(pickRow) }, 200, env, req);
  }
  if (req.method === 'GET' && path === '/export') { // owner-only, for the private backtest job
    const since = q('since') || '', lim = Math.min(EXPORT_PAGE, +q('limit') || EXPORT_PAGE);
    // epoch changes when stored rows are deleted (purge) or rewritten (re-parse): a client's saved copy is then stale.
    // QUALITY_V is part of it too, so a saved copy also loses the sales a stricter filter now hides.
    const kv = Object.fromEntries((await env.DB.prepare("SELECT k, v FROM kv WHERE k IN ('last_purge', 'parser_v', 'updated_at', 'deep_done_at')").all()).results.map(x => [x.k, x.v]));
    const epoch = `${kv.last_purge || ''}|${kv.parser_v || 1}|${QUALITY_V}`, updatedAt = kv.updated_at || null;
    if (q('afterRow') != null) { // incremental: rows stored after a given row number (the table's insert order)
      // toRow ends the page at an exact row, so a client can ask for several pages at once without overlap; maxRow says where the table ends.
      const from = +q('afterRow') || 0, to = +q('toRow') || Number.MAX_SAFE_INTEGER;
      const max = (await env.DB.prepare('SELECT MAX(rowid) AS n FROM sales').first()).n || 0;
      // A closed range (toRow at or below the table's end) never changes within one epoch, so its page is cached for a day:
      // the backtest, the valuation jobs and the app asking for the same 500-row stretch cost the database one read of it.
      // Aligned ranges (afterRow a multiple of 500, toRow = afterRow + 500) are the ones every reader shares.
      const closed = q('toRow') != null && to <= max, key = closed ? new Request(`https://export-cache/${encodeURIComponent(epoch)}/${from}-${to}-${encodeURIComponent(since)}-${lim}`) : null;
      let body = key ? await caches.default.match(key).then(r => r && r.json()).catch(() => null) : null;
      if (!body) {
        // Whole-table reads stop at a daily read budget, well below the free 5M, so card pages and the pull keep working.
        const day = new Date().toISOString().slice(0, 10), readsToday = (await kvGet(env, 'reads_day')) === day ? +(await kvGet(env, 'reads_today', 0)) : 0;
        if (readsToday >= EXPORT_READ_BUDGET) { const t = new Date(); t.setUTCHours(24, 0, 0, 0); return json({ error: 'daily-limit', retryAt: t.toISOString() }, 503, env, req); }
        const r = await env.DB.prepare('SELECT rowid AS seq, * FROM sales WHERE rowid > ? AND rowid <= ? AND date >= ? ORDER BY rowid LIMIT ?').bind(from, to, since, lim).all();
        await kvSet(env, 'reads_day', day); await kvSet(env, 'reads_today', readsToday + ((r.meta && r.meta.rows_read) || r.results.length));
        body = { sales: r.results.filter(good).map(pickRow), lastRow: r.results.length ? r.results[r.results.length - 1].seq : from, more: r.results.length === lim };
        if (key) await caches.default.put(key, new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=86400' } })).catch(() => {});
      }
      // filling: the first walk through older months isn't finished, so past days still gain sales.
      return json({ ...body, maxRow: max, filling: !kv.deep_done_at, epoch, updatedAt }, 200, env, req);
    }
    const after = q('after') || '';
    const r = await env.DB.prepare('SELECT * FROM sales WHERE id > ? AND date >= ? ORDER BY id LIMIT ?').bind(after, since, lim).all();
    return json({ sales: r.results.filter(good).map(pickRow), next: r.results.length === lim ? r.results[r.results.length - 1].id : null, epoch, updatedAt }, 200, env, req);
  }
  if (path === '/insights' || path.startsWith('/insights/')) return handleInsights(req, env, path, url, (body, status, text) => text == null ? json(body, status, env, req) : new Response(text, { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors(env, req) } }));
  if (path.startsWith('/archive')) {
    if (!env.ARCHIVE) return json({ error: 'archive not set up' }, 503, env, req);
    if (req.method === 'POST' && path === '/archive') { const b = await req.json().catch(() => ({})); const r = await archiveRows(env, b.origin, b.sales); return json(r, r.error ? 400 : 200, env, req); }
    if (req.method === 'POST' && path === '/archive/delete') { // owner undo / correction: delete by id, then re-add fixed rows
      const b = await req.json().catch(() => ({})), ids = (Array.isArray(b.ids) ? b.ids : []).filter(x => typeof x === 'string').slice(0, 5000);
      let deleted = 0; const st = env.ARCHIVE.prepare('DELETE FROM archive WHERE id = ?');
      for (let i = 0; i < ids.length; i += 100) { const r = await env.ARCHIVE.batch(ids.slice(i, i + 100).map(id => st.bind(id))); deleted += r.reduce((a, x) => a + (x.meta.changes || 0), 0); }
      return json({ deleted }, 200, env, req);
    }
    if (req.method === 'GET' && path === '/archive/status') return json(await env.ARCHIVE.prepare('SELECT COUNT(*) n, MIN(date) oldest, MAX(date) newest, MAX(added_at) last FROM archive').first(), 200, env, req);
    if (req.method === 'GET' && path === '/archive/export') {
      const after = q('after') || '', since = q('since') || '', lim = Math.min(2000, +q('limit') || 1000);
      const r = await env.ARCHIVE.prepare('SELECT * FROM archive WHERE id > ? AND date >= ? ORDER BY id LIMIT ?').bind(after, since, lim).all();
      return json({ sales: r.results.map(pickArchive), next: r.results.length === lim ? r.results[r.results.length - 1].id : null }, 200, env, req);
    }
  }
  if (req.method === 'GET' && path === '/index-values') {
    const r = await env.DB.prepare('SELECT player, date, method, value FROM index_values WHERE provider = ? AND (? IS NULL OR player = ?) ORDER BY player, date').bind(PROVIDER, q('player'), q('player')).all();
    return json({ values: r.results }, 200, env, req);
  }
  if (req.method === 'POST' && path === '/derived') {
    const b = await req.json().catch(() => ({})); if (!b.key || b.data === undefined) return json({ error: 'key and data required' }, 400, env, req);
    const txt = JSON.stringify(b.data); if (txt.length > 1_900_000) return json({ error: 'too large' }, 413, env, req);
    await env.DB.prepare('INSERT INTO derived (key, json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at').bind(String(b.key), txt, new Date().toISOString()).run();
    return json({ saved: b.key }, 200, env, req);
  }
  if (req.method === 'POST' && path === '/index-values') {
    const body = await req.json(), now = new Date().toISOString();
    const st = env.DB.prepare('INSERT INTO index_values (provider, player, date, method, value, computed_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(provider, player, date, method) DO UPDATE SET value = excluded.value, computed_at = excluded.computed_at');
    const b = (body.values || []).filter(v => v.player && v.date && isFinite(v.value)).map(v => st.bind(PROVIDER, v.player, v.date, v.method || 'adjusted', +v.value, now));
    for (let i = 0; i < b.length; i += 100) await env.DB.batch(b.slice(i, i + 100));
    if (b.length) await kvSet(env, 'index_updated_at', now);
    return json({ saved: b.length }, 200, env, req);
  }
  if (req.method === 'POST' && path === '/settings') {
    const body = await req.json();
    if ('pullEnabled' in body) await kvSet(env, 'pull_enabled', body.pullEnabled ? '1' : '0');
    if ('subscribed' in body) await kvSet(env, 'subscribed', body.subscribed ? '1' : '0');
    if ('keepDerived' in body) await kvSet(env, 'keep_derived', body.keepDerived ? '1' : '0');
    if ('publicDerived' in body) await kvSet(env, 'public_derived', body.publicDerived ? '1' : '0');
    if ('publicSales' in body) await kvSet(env, 'public_sales', body.publicSales ? '1' : '0');
    if (body.restartPass) for (const k of ['cursor', 'page_cursor', 'page_n', 'deep_done_at', 'cycle_done_at']) await kvSet(env, k, k === 'cursor' || k === 'page_n' ? 0 : '');
    return json({ pullEnabled: (await kvGet(env, 'pull_enabled')) === '1', subscribed: (await kvGet(env, 'subscribed')) === '1', keepDerived: (await kvGet(env, 'keep_derived')) === '1', publicDerived: (await kvGet(env, 'public_derived')) === '1', publicSales: (await kvGet(env, 'public_sales')) === '1' }, 200, env, req);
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
  fetch: (req, env) => handle(req, env).catch(e => {
    // Cloudflare's free D1 limits (5M rows read, 100k written a day) reset at 00:00 UTC; say so instead of a bare 500.
    const m = String(e && e.message || e);
    if (/limit|exceeded|quota|too many/i.test(m)) { const t = new Date(); t.setUTCHours(24, 0, 0, 0); return json({ error: 'daily-limit', retryAt: t.toISOString() }, 503, env, req); }
    return json({ error: 'server error', detail: m.replace(/[0-9a-f]{20,}/gi, '…').slice(0, 120) }, 500, env, req);
  }),
  scheduled: (ev, env, ctx) => ctx.waitUntil(tick(env).catch(() => {})),
};
