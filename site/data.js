// The one place Slab Index gets its data. The screens (index.html) never fetch anything themselves: they call SlabData
// and draw what comes back, so a new sold-price source only ever changes this file.
//
// TO SWAP OR ADD A SOLD-PRICE SOURCE: edit SALES_FEEDS below. A feed is
//   { id, name, url }          a JSON file or endpoint, or
//   { id, name, load }         an async function, for anything that needs a sign-in or its own request format. It gets
//                              { saved, onProgress, read }: `saved` asks for a copy kept on this device, without waiting for the source.
// Either way it returns { sales: [...], updatedAt, modelExclude? }. `ready: true` means the sales already went through read(),
// `filling: true` that past days are still gaining sales, and `error` that these are saved sales and the source didn't answer. A sale needs `date` (YYYY-MM-DD), `price` (USD paid),
// `title` and `player`; everything else is optional. The full row shape is documented in scripts/lib/sales.mjs.
// `modelExclude` lists markets that are shown in comps but kept out of values.
//
// Never put a key here: this file is public. A source that needs a key goes behind a server or a scheduled job.
(function (root) {
  'use strict';
  // Order matters: when two feeds report the same sale, the earlier feed's row is kept.
  const SALES_FEEDS = [
    // Owner only: private store behind a sign-in (private.js, workers/private-comps). Off for everyone without the token.
    { id: 'private', name: 'The Card API', private: true, load: async ({ saved, onProgress, read } = {}) => {
      const P = root.SlabPrivate; if (!P || !P.configured()) return null;
      const r = await P.allSales({ since: '', read, savedOnly: saved, onProgress });
      if (r.error && !r.complete) throw new Error(r.error); // half the sales would give wrong totals; the next try carries on from here
      return { ...r, ready: true };
    } },
    { id: 'comps', name: 'Sold-price feed', url: 'data/comps-sales.json' },
    { id: 'community', name: 'Shared sales', url: 'data/community-sales.json' },
    { id: 'ebay-sold', name: 'eBay sold feed', url: 'data/pulled-sales.json' },
    // Owner only: the permanent archive of imports and shared sales. Last, so it only fills in what the feeds above lack.
    { id: 'archive', name: 'Your archive', archive: true, load: async () => {
      const P = root.SlabPrivate; if (!P || !P.archiveSales || !P.configured()) return null;
      const r = await P.archiveSales({ since: '' }); if (r.error && !r.sales.length) { if (r.error === 'HTTP 503') return null; throw new Error(r.error); } // 503: no archive set up
      return r;
    } },
  ];
  // eBay asking prices (Browse API). Not sales. eBay's API License (8.1, 9.5) wants them kept apart from other data, under
  // 6 hours old, and never used to model prices, so they have their own loader and never enter loadSales().
  const LISTINGS_URL = 'data/ebay-asks.json';
  const LISTINGS_MAX_AGE = 6 * 3600e3;
  // The owner's private store. The address is no secret: every route needs the owner's token.
  const PRIVATE_STORE = 'https://slab-private-comps.slabindex.workers.dev';
  const DEFAULT_EXCLUDE = ['CardHobby'];

  const EBAY_ITEM = /ebay\.[a-z.]+\/itm\/(?:[^/?#]*\/)?(\d{9,15})/i;
  const ebayId = (s) => { const m = String(s.url || '').match(EBAY_ITEM); return m ? m[1] : String(s.id || '').startsWith('ebay:') ? s.id.slice(5) : null; };
  const textKey = (s) => [String(s.date).slice(0, 10), +s.price, String(s.title || '').toLowerCase().replace(/\s+/g, ' ').trim()].join('|');

  // Drops sales an earlier source already has. Same sale = same eBay item or id, else same date, price and title (unless both
  // carry eBay item numbers that differ). Repeats inside one source are kept: two copies of a card can sell for the same price.
  function counter() {
    const byId = new Map(), byText = new Map(); let first = null; // the first source is only looked through once a second one has sales to compare
    const read = (s) => { const e = ebayId(s); return { e, id: e ? 'ebay:' + e : s.id || null, t: s.title ? textKey(s) : null }; };
    const note = (source, { e, id, t }) => { if (id) byId.set(id, source); if (t && !byText.has(t)) byText.set(t, { source, e }); };
    return (source, rows) => {
      if (!rows.length) return rows;
      if (!first) { first = { source, rows }; return rows; }
      if (first.rows) { for (const s of first.rows) note(first.source, read(s)); first.rows = null; }
      return rows.filter(s => {
        const k = read(s), seen = k.t && byText.get(k.t);
        if (k.id && byId.has(k.id) && byId.get(k.id) !== source) return false;
        if (seen && seen.source !== source && !(k.e && seen.e && k.e !== seen.e)) return false;
        note(source, k); return true;
      });
    };
  }

  /** Feed sales plus the user's saved imports (one array per import), each sale once. A saved import wins over its archived copy. */
  function withImports(feedSales, imports) {
    const once = counter();
    return [...once('feeds', feedSales.filter(s => !s.archived)), ...imports.flatMap((rows, i) => once('import' + i, rows)), ...once('archive', feedSales.filter(s => s.archived))];
  }

  // null = the file isn't there (source not set up). Throws when the request itself failed, so screens can offer a retry.
  async function getJson(url) {
    const r = await fetch(url, { cache: 'no-store' });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(url + ' answered ' + r.status);
    return r.json();
  }
  const quiet = async (url, fallback) => { try { return (await getJson(url)) || fallback; } catch { return fallback; } };

  /** Every sold price we have, as engine rows: { sales, exclude, feeds: [{ id, name, count, updatedAt, status }], failed }.
   *  status: 'on' (has sales), 'empty' (answered, no sales), 'off' (not set up), 'error' (request failed). */
  async function loadSales(feeds = SALES_FEEDS, { saved = false, onProgress } = {}) {
    const read = root.CardEngine.rowsFromPulled;
    const got = await Promise.all(feeds.map(async (f) => {
      try { return { f, j: await (f.load ? f.load({ saved, onProgress, read }) : getJson(f.url)) }; } catch (e) { return { f, error: e }; }
    }));
    const sales = [], once = counter(), exclude = new Set(DEFAULT_EXCLUDE), report = [];
    for (const { f, j, error } of got) {
      const rows = once(f.id, j && j.ready ? j.sales : read((j && j.sales) || [])), count = rows.length;
      for (const s of rows) { if (f.private) s.private = true; if (f.archive) s.archived = true; sales.push(s); }
      for (const m of (j && j.modelExclude) || []) exclude.add(m);
      report.push({ id: f.id, name: f.name, count, updatedAt: (j && j.updatedAt) || '', private: !!f.private, filling: !!(j && j.filling), stale: !!(j && j.error), error: error ? String(error.message || error) : '', status: error ? 'error' : !j ? 'off' : count ? 'on' : 'empty' });
    }
    return { sales, exclude: [...exclude], feeds: report, failed: report.some(r => r.status === 'error') && !sales.length };
  }

  /** The sales kept on this device from an earlier visit, in the same shape, or null when there are none. */
  async function savedSales() {
    const r = await loadSales(SALES_FEEDS, { saved: true }); return r.feeds.some(f => f.private && f.count) ? r : null;
  }

  /** Live eBay listings: { fetchedAt, items } or null. */
  async function loadListings() {
    const j = await quiet(LISTINGS_URL, null);
    return j && j.fetchedAt ? { fetchedAt: j.fetchedAt, items: j.items || [] } : null;
  }

  /** Looked-up certs, keyed "PSA:12345678". */
  const loadCerts = async () => (await quiet('data/certs.json', {})).certs || {};
  /** One cert, right now, through the owner's private store (which keeps the grader keys). Returns { cert } in the certs.json
   *  shape, or { error }: 'off' (signed out or not built), 'pending', 'limit', 'not-found', 'unsupported', 'unreachable'. */
  async function lookupCert(grader, cert) {
    const P = root.SlabPrivate; if (!P || !P.certLookup || !P.configured()) return { error: 'off' };
    const late = new Promise(r => setTimeout(() => r({ error: 'unreachable' }), 12000));
    try { const r = await Promise.race([P.certLookup(grader, cert), late]); return r && (r.cert || r.error) ? r : { error: 'unreachable' }; } catch { return { error: 'unreachable' }; }
  }
  /** SportsCardsPro guide values: { products } or null. */
  const loadGuide = () => quiet('data/guide-prices.json', null);
  /** Which players make up each sport index. */
  const loadLineup = () => quiet('indexes.json', null);

  /** "5 PM tomorrow" while the store's daily limit is used up, else ''. In the reader's own time zone. */
  function backAt() {
    const iso = root.SlabPrivate && root.SlabPrivate.limitedUntil ? root.SlabPrivate.limitedUntil() : ''; if (!iso) return '';
    const d = new Date(iso), time = d.toLocaleTimeString('en-US', { hour: 'numeric', ...(d.getMinutes() ? { minute: '2-digit' } : {}) });
    return time + (d.toDateString() === new Date().toDateString() ? ' today' : ' tomorrow');
  }
  /** Owner sign-in to the private store. Returns '' when it worked, else what went wrong. Pass nothing to sign out. */
  async function privateSignIn(url, token) {
    const P = root.SlabPrivate; if (!P) return 'The private store is not set up yet.';
    if (!url) { P.setConfig(null); return ''; }
    P.setConfig(url, token);
    const st = await P.status();
    if (st && st.error) { P.setConfig(null); return st.error === 'wrong token' ? 'That token was not accepted.' : backAt() ? `Sign-in is paused until ${backAt()}: today's data limit is used up.` : 'Couldn’t connect. Try again in a minute.'; }
    return '';
  }
  /** Copy imported sales to the owner's permanent archive. null when signed out, else { added, duplicates, refused, newIds, error? }. */
  async function archiveImports(rows) {
    const P = root.SlabPrivate; if (!P || !P.archiveAdd || !P.configured()) return null;
    try { return await P.archiveAdd(rows, 'owner-import'); } catch { return { error: 'unreachable' }; }
  }
  /** Take sales back out of the archive by the ids archiveImports returned. Returns '' when it worked, else what went wrong. */
  async function unarchive(ids) {
    const P = root.SlabPrivate; if (!P || !P.archiveDelete || !P.configured()) return 'not signed in';
    for (let i = 0; i < ids.length; i += 500) { const r = await P.archiveDelete(ids.slice(i, i + 500)); if (!r || r.error) return (r && r.error) || 'unreachable'; }
    return '';
  }
  /** What the archive holds: { n, oldest, newest } or null (signed out, unreachable or not set up). */
  async function archiveInfo() {
    const P = root.SlabPrivate; if (!P || !P.archiveStatus || !P.configured()) return null;
    const r = await P.archiveStatus(); return r && !r.error ? r : null;
  }
  /** Owner's price curves, mispriced list and scorecard. kind: 'mispriced' | 'scorecard' | 'curve-list' | 'curve' (key = player|year set).
   *  → { updatedAt, data } or { error }: 'off' when signed out. */
  async function insights(kind, key) {
    const P = root.SlabPrivate; if (!P || !P.insights || !P.configured()) return { error: 'off' };
    try { return await P.insights(kind, key); } catch { return { error: 'unreachable' }; }
  }
  /** Finished results anyone may see, no sign-in: 'ratios', 'indexes', 'index', 'card' or 'cards'. → { data } or { error }.
   *  Answers with empty shapes while the store's public switch is off. */
  async function publicData(path, params = {}) {
    const stop = new AbortController(), late = setTimeout(() => stop.abort(), 10000);
    try {
      const r = await fetch(PRIVATE_STORE + '/public/' + path + '?' + new URLSearchParams(params), { signal: stop.signal });
      return r.status === 429 ? { error: 'slow down' } : r.ok ? { data: await r.json() } : { error: 'HTTP ' + r.status };
    } catch { return { error: 'unreachable' }; } finally { clearTimeout(late); }
  }
  const privateOn = () => !!(root.SlabPrivate && root.SlabPrivate.configured());

  root.SlabData = { backAt, insights, publicData, privateSignIn, privateOn, archiveImports, archiveInfo, unarchive, PRIVATE_STORE, loadSales, savedSales, withImports, loadListings, loadCerts, lookupCert, loadGuide, loadLineup, LISTINGS_MAX_AGE, SALES_FEEDS };
})(typeof window !== 'undefined' ? window : globalThis);
