// The Card API (https://www.thecardapi.com/docs): sold rows from eBay and auction sites. Their terms (§7) say the data
// is "compiled from publicly available sales information" and that customers are responsible for marketplace terms,
// so this stays OFF until Dade turns it on in config/sources.json. Free tier: 2,000 rows/day, 30-day lookback.
// Field names from their docs page; the response wrapper is read defensively until we have a key to confirm it.
import { iso, num, ebayItemId, normGrader, normGrade } from '../lib/sales.mjs';
const BASE = 'https://www.thecardapi.com/api/v1/market';
const MARKET = { ebay: 'eBay', goldin: 'Goldin', fanatics: 'Fanatics Collect', fanatics_collect: 'Fanatics Collect', heritage: 'Heritage', lelands: 'Lelands', rea: 'REA', scp: 'SCP Auctions', hakes: 'Hakes', tcgplayer: 'TCGplayer' };
export async function sales(key, q, { from, cursor } = {}) {
  const u = new URL(BASE + '/sales'); u.searchParams.set('q', q); if (from) u.searchParams.set('date_from', from); if (cursor) u.searchParams.set('cursor', cursor);
  const res = await fetch(u, { headers: { 'x-market-api-key': key, Accept: 'application/json' } });
  if (!res.ok) return { error: res.status, text: (await res.text()).slice(0, 200) };
  const j = await res.json();
  const list = Array.isArray(j) ? j : j.data || j.sales || j.results || j.items || [];
  return { list, next: j.next_cursor || j.nextCursor || (j.pagination && j.pagination.next_cursor) || null, keys: Object.keys(j || {}) };
}
export function rows(list, w) {
  return list.map(it => {
    const market = MARKET[String(it.platform || '').toLowerCase().replace(/\s+/g, '_')] || it.platform || 'Unknown';
    const eb = market === 'eBay' ? (ebayItemId(it.listing_url) || null) : null;
    const confirmed = it.price_confirmed !== false;
    const type = String(it.listing_type || '').toLowerCase();
    return {
      id: eb ? 'ebay:' + eb : 'tca:' + it.id, source: 'The Card API', market, date: iso(it.sale_date), price: num(it.sale_price),
      priceNote: confirmed ? null : 'best-offer-unknown', saleType: /auction/.test(type) ? 'auction' : /offer/.test(type) ? 'best-offer' : 'fixed',
      title: it.title, url: it.listing_url || '', player: w.player, sport: w.sport || '', grader: normGrader(it.grader), grade: normGrade(it.grade),
    };
  }).filter(r => r.price > 0 && r.date && r.title);
}
