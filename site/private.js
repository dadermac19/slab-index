// Owner-only private comps (The Card API trial data in the private Cloudflare store, workers/private-comps).
// Nothing here works without the owner's token, which lives only in this browser's localStorage.
// Exposes globalThis.SlabPrivate; site/data.js calls it. Rows come back in the scripts/lib/sales.mjs shape, with private: true.
(function (root) {
  const KEY = 'slab-private';
  const cfg = () => { try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; } };
  const configured = () => { const c = cfg(); return !!(c && c.url && c.token); };
  let limitEnds = ''; // when the store's free daily limit resets, once it has said that the limit is used up
  async function call(path) {
    const c = cfg(); if (!c || !c.url || !c.token) return { error: 'not signed in' };
    try {
      const r = await fetch(c.url.replace(/\/+$/, '') + path, { headers: { Authorization: 'Bearer ' + c.token }, cache: 'no-store' });
      if (r.status === 401) return { error: 'wrong token' };
      if (r.status === 503) { let j = null; try { j = await r.json(); } catch { /* no reason given */ } if (j && j.error === 'daily-limit') { limitEnds = j.retryAt || ''; return { error: 'daily-limit' }; } }
      if (!r.ok) return { error: 'HTTP ' + r.status };
      return await r.json();
    } catch (e) { return { error: 'unreachable' }; }
  }
  const cache = new Map();
  // The saved copy of private sales (IndexedDB), kept in parts so new sales add a part instead of rewriting everything:
  //   "<store>|meta" → { gen, since, epoch, lastRow, parts, complete, updatedAt, filling }     "<store>|<gen>|<n>" → [raw rows]
  const idb = () => new Promise((res, rej) => { if (typeof indexedDB === 'undefined') return rej(new Error('no idb')); const o = indexedDB.open('slab-private', 1); o.onupgradeneeded = () => o.result.createObjectStore('copies'); o.onsuccess = () => res(o.result); o.onerror = () => rej(o.error); });
  const idbTx = (mode, f) => idb().then(db => new Promise((res, rej) => { const t = db.transaction('copies', mode); let out; f(t.objectStore('copies'), (v) => { out = v; }); const end = (ok) => () => { db.close(); ok ? res(out) : rej(t.error || new Error('not saved')); }; t.oncomplete = end(true); t.onerror = end(false); t.onabort = end(false); }));
  const idbGet = (k) => idbTx('readonly', (s, out) => { const r = s.get(k); r.onsuccess = () => out(r.result); });
  const idbClear = () => idbTx('readwrite', s => { s.clear(); });
  // Saves one part, unless another tab has changed the copy since we read it (`was`); that tab's copy then stands.
  const idbAdd = (scope, was, meta, rows) => idbTx('readwrite', (s, out) => {
    const r = s.get(scope + '|meta');
    r.onsuccess = () => {
      const now = r.result, same = was ? now && now.gen === was.gen && now.lastRow === was.lastRow && now.parts === was.parts : !now;
      if (!same) return out(false);
      if (!was) s.clear(); // also drops a copy in an older format
      if (rows) s.put(rows, `${scope}|${meta.gen}|${meta.parts - 1}`);
      s.put(meta, scope + '|meta'); out(true);
    };
  });
  const wait = (ms) => new Promise(ok => setTimeout(ok, ms));
  // The free store sometimes turns a request away when it is busy; a short pause is usually enough.
  async function callPatiently(path) {
    for (let k = 0; ; k++) { const r = await call(path); if (!r.error || k === 3 || ['wrong token', 'not signed in', 'daily-limit'].includes(r.error)) return r; await wait(400 * 3 ** k); }
  }
  const PAGE = 500, AT_ONCE = 6, PART = 6000; // rows per request (the store's own limit), requests in flight, rows per saved part
  // Only what the app uses is kept, which about halves the copy on a phone.
  const slim = (r) => { const o = {}; for (const k of ['id', 'source', 'market', 'date', 'price', 'priceNote', 'saleType', 'title', 'url', 'player', 'year', 'set', 'run', 'grader', 'grade', 'cert', 'ucid', 'cardNumber']) if (r[k] != null) o[k] = r[k]; return o; };
  let mem = null; // this visit's copy: { scope, since, meta, saving, stored, parts: [read rows] }
  let loading = null;
  async function cached(path) { if (!cache.has(path)) cache.set(path, call(path)); const r = await cache.get(path); if (r.error) cache.delete(path); return r; }
  const answer = (more) => !mem ? NONE : ({ sales: mem.parts.flat(), updatedAt: mem.meta.updatedAt, filling: mem.meta.filling, complete: mem.meta.complete, ...more });
  const fresh = (scope, since) => ({ scope, since, saving: true, stored: false, parts: [], meta: { gen: Date.now().toString(36), since, epoch: null, lastRow: 0, parts: 0, complete: false, updatedAt: null, filling: false } });
  const NONE = { sales: [], updatedAt: null, complete: true };
  // Reads the saved copy into memory, once per visit.
  let opening = null;
  function open(since, read) {
    const scope = cfg() && cfg().url; if (!scope) return Promise.resolve();
    if (mem && mem.scope === scope && mem.since === since) return Promise.resolve();
    if (opening && opening.key === scope + since) return opening.done;
    const key = scope + since, done = (async () => {
      const m = fresh(scope, since), meta = await idbGet(scope + '|meta').catch(() => null);
      if (meta && meta.since === since) {
        for (let i = 0; i < meta.parts; i++) { const p = await idbGet(`${scope}|${meta.gen}|${i}`).catch(() => null); if (!p) { m.parts = null; break; } m.parts.push(read(p)); await wait(0); }
        if (m.parts) { m.meta = meta; m.stored = true; } else { m.parts = []; await idbClear().catch(() => {}); }
      } else if (meta) await idbClear().catch(() => {});
      if (cfg() && cfg().url === scope) mem = m;
    })().finally(() => { opening = null; });
    opening = { key, done }; return done;
  }
  async function topUp(since, read, onProgress) {
    await open(since, read); if (!mem) return NONE;
    const scope = mem.scope, signedOut = () => !cfg() || cfg().url !== scope || !mem;
    const add = async (rows, meta) => { // keep a finished stretch of rows, here and in the browser
      const was = mem.stored ? mem.meta : null, m = mem;
      if (rows.length) { m.parts.push(read(rows)); meta = { ...meta, parts: m.meta.parts + 1 }; }
      m.meta = { ...m.meta, ...meta };
      if (m.saving) { m.saving = await idbAdd(scope, was, m.meta, rows.length ? rows : null).catch(() => false); m.stored = m.stored || m.saving; }
    };
    const path = (a, b) => `/export?limit=${PAGE}&since=${encodeURIComponent(since)}&afterRow=${a}${b ? '&toRow=' + b : ''}`;
    for (let restarts = 0; restarts < 3; restarts++) {
      const first = await callPatiently(path(mem.meta.lastRow)); if (signedOut()) return NONE;
      if (first.error) return answer({ error: first.error });
      if (mem.meta.epoch !== null && first.epoch !== mem.meta.epoch) { await idbClear().catch(() => {}); mem = fresh(scope, since); continue; } // stale copy: start over
      const about = { epoch: first.epoch, updatedAt: first.updatedAt, filling: !!first.filling }, max = Math.max(first.maxRow || 0, first.lastRow);
      let rows = first.sales.map(slim), at = first.lastRow, more = first.more, changed = false, error = null;
      if (more && onProgress) onProgress(at, max);
      while (more && !error && !changed) {
        // With maxRow the end is known, so the next pages can be asked for together. Without it (an older store) they go one by one.
        const from = []; if (first.maxRow) for (let a = at; a < max && from.length < AT_ONCE; a += PAGE) from.push(a); else from.push(at);
        const got = await Promise.all(from.map(a => callPatiently(first.maxRow ? path(a, Math.min(a + PAGE, max)) : path(a)))); if (signedOut()) return NONE;
        for (let i = 0; i < got.length; i++) { // in order, so everything before `at` is always complete
          const r = got[i]; if (r.error) { error = r.error; break; } if (r.epoch !== first.epoch) { changed = true; break; }
          for (const x of r.sales) rows.push(slim(x)); if (first.maxRow) { at = Math.min(from[i] + PAGE, max); more = at < max; } else { at = r.lastRow; more = r.more; }
        }
        if (changed) break;
        if (rows.length >= PART) { await add(rows, { ...about, lastRow: at }); rows = []; }
        if (onProgress) onProgress(at, Math.max(max, at));
      }
      if (changed) { await idbClear().catch(() => {}); mem = fresh(scope, since); continue; }
      if (error) { if (at > mem.meta.lastRow) await add(rows, { epoch: about.epoch, lastRow: at }); return answer({ error }); }
      if (rows.length || at !== mem.meta.lastRow || !mem.meta.complete || about.updatedAt !== mem.meta.updatedAt || about.filling !== mem.meta.filling) await add(rows, { ...about, lastRow: at, complete: true });
      return answer();
    }
    return answer({ error: 'the store kept changing' });
  }
  root.SlabPrivate = {
    configured,
    /** Save the private store address and owner token (or clear with null). */
    setConfig(url, token) { cache.clear(); mem = null; idbClear().catch(() => {}); if (!url) localStorage.removeItem(KEY); else localStorage.setItem(KEY, JSON.stringify({ url: String(url).trim(), token: String(token).trim() })); },
    status: () => call('/status'),
    /** ISO time the store takes requests again after its daily limit, or '' when it isn't limited. */
    limitedUntil: () => Date.parse(limitEnds) > Date.now() ? limitEnds : '',
    /** Recent private sales of one exact card and grade: card = {player, year, set, parallel}, gk like "PSA 10". */
    async salesFor(card, gk, limit = 50) {
      if (!configured() || !card || !card.player) return [];
      const p = new URLSearchParams({ player: card.player, limit: String(limit) });
      if (card.year) p.set('year', card.year); if (card.set) p.set('set', card.set); if (card.parallel) p.set('parallel', card.parallel); if (gk) p.set('gk', gk);
      const r = await cached('/sales?' + p); return r.sales || [];
    },
    /**
     * Every stored private sale, sale date >= since (YYYY-MM-DD). → { sales, updatedAt, filling, complete, error? }
     * The copy saved in this browser is topped up with the rows stored since last time, several requests at once, and saved as
     * it goes: a load that is cut off carries on where it stopped. The copy is replaced after a purge, a re-parse or a stricter
     * filter (`epoch` changes) and deleted on sign-out.
     *   read(rows)            turns raw rows into the caller's own shape, once per row and visit
     *   savedOnly             answer from the saved copy without asking the store; no sales unless that copy is complete
     *   onProgress(done, of)  while loading
     */
    allSales({ since = '', read = (x) => x, savedOnly = false, onProgress } = {}) {
      if (!configured()) return Promise.resolve(NONE);
      if (savedOnly) return open(since, read).then(() => mem && mem.meta.complete ? answer() : { ...NONE, complete: false });
      const run = () => topUp(since, read, onProgress);
      return (loading = (loading || Promise.resolve()).then(run, run)); // one at a time
    },
    /** Permanent archive (never purged): add sales the owner imported (origin 'owner-import'). → {added, duplicates, refused} */
    async archiveAdd(sales, origin = 'owner-import') {
      const c = cfg(); if (!c || !c.url || !c.token) return { error: 'not signed in' };
      let added = 0, duplicates = 0, refused = 0; const ids = [], newIds = [];
      for (let i = 0; i < sales.length; i += 2000) {
        try {
          const r = await fetch(c.url.replace(/\/+$/, '') + '/archive', { method: 'POST', headers: { Authorization: 'Bearer ' + c.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ origin, sales: sales.slice(i, i + 2000) }) });
          const j = await r.json(); if (!r.ok) return { error: j.error || 'HTTP ' + r.status, added };
          added += j.added; duplicates += j.duplicates; refused += j.refused; ids.push(...(j.ids || [])); newIds.push(...(j.newIds || []));
        } catch { return { error: 'unreachable', added }; }
      }
      cache.clear(); return { added, duplicates, refused, ids, newIds };
    },
    /** Delete archived sales by id (undo an import with archiveAdd's newIds, not ids, which includes earlier duplicates, or delete then re-add corrected rows). → {deleted} */
    async archiveDelete(ids) {
      const c = cfg(); if (!c || !c.url || !c.token) return { error: 'not signed in' };
      try { const r = await fetch(c.url.replace(/\/+$/, '') + '/archive/delete', { method: 'POST', headers: { Authorization: 'Bearer ' + c.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) }); const j = await r.json(); cache.clear(); return r.ok ? j : { error: j.error || 'HTTP ' + r.status }; }
      catch { return { error: 'unreachable' }; }
    },
    /** Every archived sale (owner imports + shared sales, kept for good). → {sales} */
    async archiveSales({ since = '' } = {}) {
      if (!configured()) return { sales: [] };
      const sales = []; let after = '';
      for (let i = 0; i < 500; i++) {
        const r = await call(`/archive/export?limit=2000&since=${encodeURIComponent(since)}&after=${encodeURIComponent(after)}`);
        if (r.error) return { sales, error: r.error };
        sales.push(...r.sales); if (!r.next) break; after = r.next;
      }
      return { sales };
    },
    archiveStatus: () => call('/archive/status'),
    /** Finished results for the owner's price curve, mispriced and scorecard screens. → { updatedAt, data } (data null when there is none yet) or { error } */
    insights: (kind, key = '') => cached('/insights?' + new URLSearchParams({ kind, key })),
    /** Look up a slab by grader + cert (PSA now; others answer 'unsupported'). Cached in the store, so a repeat costs no call.
     *  → { cert: {…same shape as a site/data/certs.json entry} } or { error: 'not-found'|'limit'|'pending'|'unsupported'|'unreachable'|'not signed in'|'wrong token' } */
    async certLookup(grader, cert) {
      if (!configured()) return { error: 'not signed in' };
      const r = await cached(`/cert-lookup/${encodeURIComponent(String(grader || 'PSA').toUpperCase())}/${encodeURIComponent(String(cert).replace(/[^0-9-]/g, ''))}`);
      if (r.error && !['not-found', 'limit', 'pending', 'unsupported', 'unreachable', 'not signed in', 'wrong token'].includes(r.error)) return { error: 'unreachable' };
      return r;
    },
    /** Private sales of one exact slab by cert number. */
    async certSales(cert) { if (!configured() || !cert) return []; const r = await cached('/cert/' + encodeURIComponent(String(cert).replace(/[^0-9-]/g, ''))); return r.sales || []; },
  };
})(typeof window !== 'undefined' ? window : globalThis);
