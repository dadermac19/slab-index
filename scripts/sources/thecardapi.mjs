// The Card API (https://www.thecardapi.com/docs): sold rows from eBay and auction sites. Their terms (§7) say the data
// is "compiled from publicly available sales information" and that customers are responsible for marketplace terms,
// so this stays OFF until Dade turns it on in config/sources.json. Free tier: 2,000 rows/day, 30-day lookback.
// Field names from their docs page; the response wrapper is read defensively until we have a key to confirm it.
import { iso, num, ebayItemId, normGrader, normGrade } from '../lib/sales.mjs';
const BASE = 'https://www.thecardapi.com/api/v1/market';
const MARKET = { ebay: 'eBay', goldin: 'Goldin', fanatics: 'Fanatics Collect', fanatics_collect: 'Fanatics Collect', heritage: 'Heritage', lelands: 'Lelands', rea: 'REA', scp: 'SCP Auctions', hakes: 'Hakes', tcgplayer: 'TCGplayer' };
export async function sales(key, q, { from, to, cursor, limit, platform, category } = {}) {
  const u = new URL(BASE + '/sales'); if (q) u.searchParams.set('q', q); if (platform) u.searchParams.set('platform', platform); if (category) u.searchParams.set('category', category); if (from) u.searchParams.set('date_from', from); if (to) u.searchParams.set('date_to', to); if (limit) u.searchParams.set('limit', limit); if (cursor) u.searchParams.set('cursor', cursor);
  const res = await fetch(u, { headers: { 'x-market-api-key': key, Accept: 'application/json' } });
  if (!res.ok) return { error: res.status, text: (await res.text()).slice(0, 200) };
  const j = await res.json();
  const list = Array.isArray(j) ? j : j.data || j.sales || j.results || j.items || [];
  const nums = (o) => o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).filter(([, v]) => typeof v === 'number' || typeof v === 'boolean')) : null;
  return { list, next: j.next_cursor || j.nextCursor || (j.pagination && j.pagination.next_cursor) || null, keys: Object.keys(j || {}), pagination: nums(j.pagination), meta: nums(j.meta) };
}
// Field names confirmed against a live response on 2026-12-24 (data[], pagination, meta; 25 sales a page):
// id, platform, listing_type/sale_type, title, sale_date/sold_at, price, price_usd, currency, listing_url, grade, grader,
// grading_company, cert, price_confirmed, year, card_number, print_run, match_confidence and The Card API's catalog ids:
// ucid = the exact card version, cfid = that card across every version in its release (base and all parallels),
// usid = the checklist (base set or one parallel's checklist), urid = the release (e.g. "2025 Topps Chrome").
export function rows(list, w) {
  return list.map(it => {
    const market = MARKET[String(it.platform || '').toLowerCase().replace(/\s+/g, '_')] || it.platform || 'Unknown';
    const eb = market === 'eBay' ? (ebayItemId(it.listing_url) || null) : null;
    const confirmed = it.price_confirmed !== false;
    // Live values (2026-12-24): sale_type winning_bid | list_price | accepted_offer; listing_type auction | fixed_price.
    const st = String(it.sale_type || '').toLowerCase(), lt = String(it.listing_type || '').toLowerCase();
    const price = num(it.price_usd ?? (String(it.currency || 'USD').toUpperCase() === 'USD' ? it.price : null) ?? it.sale_price);
    return {
      id: eb ? 'ebay:' + eb : 'tca:' + it.id, source: 'The Card API', market, date: iso(it.sale_date || it.sold_at), price,
      priceNote: confirmed ? null : 'best-offer-unknown', saleType: /offer/.test(st) ? 'best-offer' : /winning_bid|auction/.test(st) || (!st && /auction/.test(lt)) ? 'auction' : /list_price|fixed|buy.?it.?now/.test(st) || (!st && /fixed/.test(lt)) ? 'fixed' : null,
      title: it.title, url: it.listing_url || '', player: w.player, sport: w.sport || '', grader: normGrader(it.grading_company || it.grader), grade: normGrade(it.grade),
      cert: it.cert ? String(it.cert).replace(/[^0-9-]/g, '') || null : null, year: it.year || null, run: num(it.print_run) || null, ucid: it.ucid || null, cfid: it.cfid || null, usid: it.usid || null, urid: it.urid || null, matchConfidence: num(it.match_confidence) || null, cardNumber: it.card_number || null, manufacturer: it.manufacturer || null,
    };
  }).filter(r => r.price > 0 && r.date && r.title);
}

