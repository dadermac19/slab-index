// Owner-only private comps (The Card API trial data in the private Cloudflare store, workers/private-comps).
// Nothing here works without the owner's token, which lives only in this browser's localStorage.
// Exposes globalThis.SlabPrivate; site/data.js calls it. Rows come back in the scripts/lib/sales.mjs shape, with private: true.
(function (root) {
  const KEY = 'slab-private';
  const cfg = () => { try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; } };
  const configured = () => { const c = cfg(); return !!(c && c.url && c.token); };
  async function call(path) {
    const c = cfg(); if (!c || !c.url || !c.token) return { error: 'not signed in' };
    try {
      const r = await fetch(c.url.replace(/\/+$/, '') + path, { headers: { Authorization: 'Bearer ' + c.token }, cache: 'no-store' });
      if (r.status === 401) return { error: 'wrong token' };
      if (!r.ok) return { error: 'HTTP ' + r.status };
      return await r.json();
    } catch (e) { return { error: 'unreachable' }; }
  }
  const cache = new Map();
  // Tiny IndexedDB wrapper for the saved copy of private sales (one record per store address).
  const idb = () => new Promise((res, rej) => { if (typeof indexedDB === 'undefined') return rej(new Error('no idb')); const o = indexedDB.open('slab-private', 1); o.onupgradeneeded = () => o.result.createObjectStore('copies'); o.onsuccess = () => res(o.result); o.onerror = () => rej(o.error); });
  const idbReq = (mode, f) => idb().then(db => new Promise((res, rej) => { const t = db.transaction('copies', mode), r = f(t.objectStore('copies')); t.oncomplete = () => res(r && r.result); t.onerror = () => rej(t.error); }));
  const idbGet = (k) => idbReq('readonly', s => s.get(k));
  const idbPut = (k, v) => idbReq('readwrite', s => s.put(v, k));
  const idbClear = () => idbReq('readwrite', s => s.clear());
  async function cached(path) { if (!cache.has(path)) cache.set(path, call(path)); const r = await cache.get(path); if (r.error) cache.delete(path); return r; }
  root.SlabPrivate = {
    configured,
    /** Save the private store address and owner token (or clear with null). */
    setConfig(url, token) { cache.clear(); idbClear().catch(() => {}); if (!url) localStorage.removeItem(KEY); else localStorage.setItem(KEY, JSON.stringify({ url: String(url).trim(), token: String(token).trim() })); },
    status: () => call('/status'),
    /** Recent private sales of one exact card and grade: card = {player, year, set, parallel}, gk like "PSA 10". */
    async salesFor(card, gk, limit = 50) {
      if (!configured() || !card || !card.player) return [];
      const p = new URLSearchParams({ player: card.player, limit: String(limit) });
      if (card.year) p.set('year', card.year); if (card.set) p.set('set', card.set); if (card.parallel) p.set('parallel', card.parallel); if (gk) p.set('gk', gk);
      const r = await cached('/sales?' + p); return r.sales || [];
    },
    /** Every stored private sale (for the owner's in-browser indexes), sale date >= since (YYYY-MM-DD). → {sales, updatedAt} */
    async allSales({ since = '' } = {}) {
      if (!configured()) return { sales: [], updatedAt: null };
      // Incremental: the copy saved in this browser (IndexedDB) is topped up with rows stored since last time.
      // It is thrown away on sign-out, after a purge or re-parse (epoch changes), or if the store reports fewer rows.
      const c = cfg(), scope = c.url;
      let saved = await idbGet(scope).catch(() => null);
      if (saved && saved.since !== since) saved = null;
      let rows = saved ? saved.rows : [], lastRow = saved ? saved.lastRow : 0, epoch = saved ? saved.epoch : null, updatedAt = saved ? saved.updatedAt : null;
      for (let i = 0; i < 1000; i++) {
        const r = await call(`/export?limit=2000&since=${encodeURIComponent(since)}&afterRow=${lastRow}`);
        if (r.error) return { sales: rows, updatedAt, error: r.error };
        if (epoch !== null && r.epoch !== epoch) { rows = []; lastRow = 0; epoch = r.epoch; i = -1; continue; } // stale copy: start over
        epoch = r.epoch; updatedAt = r.updatedAt;
        if (r.lastRow == null) { // older store without incremental export: fall back to a full read
          const full = []; let after = '';
          for (let k = 0; k < 500; k++) { const f = await call(`/export?limit=2000&since=${encodeURIComponent(since)}&after=${encodeURIComponent(after)}`); if (f.error) return { sales: full, updatedAt, error: f.error }; full.push(...f.sales); if (!f.next) break; after = f.next; }
          return { sales: full, updatedAt };
        }
        rows = rows.concat(r.sales); lastRow = r.lastRow; if (!r.more) break;
      }
      idbPut(scope, { since, rows, lastRow, epoch, updatedAt }).catch(() => {});
      return { sales: rows, updatedAt };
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
