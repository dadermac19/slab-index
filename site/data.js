// The one place Slab Index gets its data. The screens (index.html) never fetch anything themselves: they call SlabData
// and draw what comes back, so a new sold-price source only ever changes this file.
//
// TO SWAP OR ADD A SOLD-PRICE SOURCE: edit SALES_FEEDS below. A feed is
//   { id, name, url }          a JSON file or endpoint, or
//   { id, name, load }         an async function, for anything that needs a sign-in or its own request format.
// Either way it returns { sales: [...], updatedAt, modelExclude? }. A sale needs `date` (YYYY-MM-DD), `price` (USD paid),
// `title` and `player`; everything else is optional. The full row shape is documented in scripts/lib/sales.mjs.
// `modelExclude` lists markets that are shown in comps but kept out of values.
//
// Never put a key here: this file is public. A source that needs a key goes behind a server or a scheduled job.
(function (root) {
  'use strict';
  // Order matters: when two feeds report the same sale, the earlier feed's row is kept.
  const SALES_FEEDS = [
    // Owner only: private store behind a sign-in (private.js, workers/private-comps). Off for everyone without the token.
    { id: 'private', name: 'The Card API', private: true, load: async () => {
      const P = root.SlabPrivate; if (!P || !P.configured()) return null;
      const r = await P.allSales({ since: '' }); if (r.error && !r.sales.length) throw new Error(r.error);
      return r;
    } },
    { id: 'comps', name: 'Sold-price feed', url: 'data/comps-sales.json' },
    { id: 'community', name: 'Shared sales', url: 'data/community-sales.json' },
    { id: 'ebay-sold', name: 'eBay sold feed', url: 'data/pulled-sales.json' },
  ];
  // eBay asking prices (Browse API). Not sales. eBay's API License (8.1, 9.5) wants them kept apart from other data, under
  // 6 hours old, and never used to model prices, so they have their own loader and never enter loadSales().
  const LISTINGS_URL = 'data/ebay-asks.json';
  const LISTINGS_MAX_AGE = 6 * 3600e3;
  const DEFAULT_EXCLUDE = ['CardHobby'];

  const EBAY_ITEM = /ebay\.[a-z.]+\/itm\/(?:[^/?#]*\/)?(\d{9,15})/i;
  const ebayId = (s) => { const m = String(s.url || '').match(EBAY_ITEM); return m ? m[1] : String(s.id || '').startsWith('ebay:') ? s.id.slice(5) : null; };
  const saleKey = (s) => { const e = ebayId(s); return e ? 'ebay:' + e : s.id || null; };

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
  async function loadSales(feeds = SALES_FEEDS) {
    const got = await Promise.all(feeds.map(async (f) => {
      try { return { f, j: await (f.load ? f.load() : getJson(f.url)) }; } catch (e) { return { f, error: e }; }
    }));
    const sales = [], owner = new Map(), exclude = new Set(DEFAULT_EXCLUDE), report = [];
    for (const { f, j, error } of got) {
      let count = 0;
      for (const s of root.CardEngine.rowsFromPulled((j && j.sales) || [])) {
        const k = saleKey(s);
        if (k && owner.has(k) && owner.get(k) !== f.id) continue; // another feed already has this sale
        if (k) owner.set(k, f.id);
        if (f.private) s.private = true;
        sales.push(s); count++;
      }
      for (const m of (j && j.modelExclude) || []) exclude.add(m);
      report.push({ id: f.id, name: f.name, count, updatedAt: (j && j.updatedAt) || '', private: !!f.private, error: error ? String(error.message || error) : '', status: error ? 'error' : !j ? 'off' : count ? 'on' : 'empty' });
    }
    return { sales, exclude: [...exclude], feeds: report, failed: report.some(r => r.status === 'error') && !sales.length };
  }

  /** Live eBay listings: { fetchedAt, items } or null. */
  async function loadListings() {
    const j = await quiet(LISTINGS_URL, null);
    return j && j.fetchedAt ? { fetchedAt: j.fetchedAt, items: j.items || [] } : null;
  }

  /** Looked-up certs, keyed "PSA:12345678". */
  const loadCerts = async () => (await quiet('data/certs.json', {})).certs || {};
  /** SportsCardsPro guide values: { products } or null. */
  const loadGuide = () => quiet('data/guide-prices.json', null);
  /** Which players make up each sport index. */
  const loadLineup = () => quiet('indexes.json', null);

  /** Owner sign-in to the private store. Returns '' when it worked, else what went wrong. Pass nothing to sign out. */
  async function privateSignIn(url, token) {
    const P = root.SlabPrivate; if (!P) return 'The private store is not set up yet.';
    if (!url) { P.setConfig(null); return ''; }
    P.setConfig(url, token);
    const st = await P.status();
    if (st && st.error) { P.setConfig(null); return st.error === 'wrong token' ? 'That token was not accepted.' : 'Could not reach that address.'; }
    return '';
  }
  const privateOn = () => !!(root.SlabPrivate && root.SlabPrivate.configured());

  root.SlabData = { privateSignIn, privateOn, loadSales, loadListings, loadCerts, loadGuide, loadLineup, LISTINGS_MAX_AGE, SALES_FEEDS };
})(typeof window !== 'undefined' ? window : globalThis);
