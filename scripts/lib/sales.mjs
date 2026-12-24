// Shared helpers for every sales source: one row shape, eBay item ids, Best Offer handling, and cross-source de-duplication.
//
// Row shape (site/data/comps-sales.json → engine.rowsFromPulled):
//   id         source-specific id, e.g. "ebay:256123456789", "goldin:abc", "cardhobby:123"
//   source     where we got it ("eBay", "Goldin", "CardHobby", "Fanatics Collect", "Heritage", "PSA APR")
//   market     where the sale actually happened ("eBay", "Goldin", ...) — PSA APR re-reports other markets' sales
//   date       YYYY-MM-DD (UTC)
//   price      USD the buyer paid for the card, before shipping and tax
//   currency, origPrice   the price as sold, when not USD
//   priceNote  why the price may not be exact ("best-offer-unknown", "converted-from-CNY", ...)
//   title, url, player, sport, grader, grade, cert, saleType ("auction" | "fixed" | "best-offer"), bids
export const EBAY_ITEM = /ebay\.[a-z.]+\/itm\/(?:[^/?#]*\/)?(\d{9,15})/i;
export const ebayItemId = (url) => { const m = String(url || '').match(EBAY_ITEM); return m ? m[1] : null; };

export const iso = (d) => { if (!d) return null; const t = Date.parse(d); return isFinite(t) ? new Date(t).toISOString().slice(0, 10) : null; };
const num = (v) => { if (v == null || v === '') return null; const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/[^0-9.\-]/g, '')); return isFinite(n) ? n : null; };
export { num };

const GRADERS = { psa: 'PSA', bgs: 'BGS', beckett: 'BGS', bvg: 'BGS', sgc: 'SGC', cgc: 'CGC', csg: 'CGC', tag: 'TAG' };
const FULL = [[/^professional sports auth/i, 'PSA'], [/^beckett/i, 'BGS'], [/^sports\s?card guarant/i, 'SGC'], [/^certified (sports )?(collectibles |guarant)/i, 'CGC'], [/^gma\b/i, 'GMA'], [/^hybrid grading/i, 'HGA'], [/^technical authentication/i, 'TAG']];
export const normGrader = (g) => (g == null || g === '') ? null : (GRADERS[String(g).trim().toLowerCase()] || (FULL.find(([re]) => re.test(String(g).trim())) || [])[1] || String(g).trim().toUpperCase());
// "GEM MT 10" → 10, "9.5" → 9.5, "Authentic" → null
export const normGrade = (g) => { if (g == null) return null; const m = String(g).match(/(\d{1,2}(?:\.5)?)\b/); const n = m ? parseFloat(m[1]) : null; return n != null && n >= 1 && n <= 10 ? n : null; };

/** Same sale reported by two sources? Exact id match, or same eBay item, or same cert sold the same day at ~the same price. */
export function dedupe(rows) {
  const out = [], byKey = new Map();
  const keysOf = (r) => {
    const k = [];
    if (r.id) k.push('id:' + r.id);
    const eb = r.market === 'eBay' ? (ebayItemId(r.url) || (String(r.id || '').startsWith('ebay:') ? r.id.slice(5) : null)) : null;
    if (eb) k.push('ebay:' + eb + ':' + r.date);
    if (r.cert) k.push('cert:' + (r.grader || '') + ':' + r.cert + ':' + r.date);
    return k;
  };
  for (const r of rows) {
    const ks = keysOf(r);
    let hit = null;
    for (const k of ks) { const h = byKey.get(k); if (h && samePrice(h, r, k)) { hit = h; break; } }
    if (hit) { merge(hit, r); for (const k of ks) if (!byKey.has(k)) byKey.set(k, hit); continue; }
    const copy = { ...r, seenIn: r.seenIn ? [...r.seenIn] : [r.source] };
    out.push(copy); for (const k of ks) byKey.set(k, copy);
  }
  return out;
}
// The same eBay item id on the same day is the same sale even if one source has the accepted offer and the other the ask.
const samePrice = (a, b, key) => key.startsWith('id:') || key.startsWith('ebay:') || Math.abs(a.price - b.price) <= 0.02 * Math.max(a.price, b.price);
// Keep the most exact price: an accepted Best Offer beats a list price; fill any field the first source lacked.
function merge(keep, other) {
  if (!keep.seenIn.includes(other.source)) keep.seenIn.push(other.source);
  if (keep.priceNote === 'best-offer-unknown' && other.priceNote !== 'best-offer-unknown') { keep.price = other.price; keep.priceNote = other.priceNote || null; keep.saleType = other.saleType || keep.saleType; }
  for (const f of ['cert', 'grader', 'grade', 'url', 'bids', 'saleType', 'title']) if (keep[f] == null || keep[f] === '') keep[f] = other[f];
}

/** Flag sales far from the typical price of the same card+grade (likely a different card, a lot, or a typo). Uses log-MAD. */
export function flagOutliers(rows, groupKey) {
  const g = new Map();
  for (const r of rows) { const k = groupKey(r); if (!k) continue; if (!g.has(k)) g.set(k, []); g.get(k).push(r); }
  for (const list of g.values()) {
    if (list.length < 5) continue;
    const l = list.map(r => Math.log(r.price)).sort((a, b) => a - b), med = l[l.length >> 1];
    const mad = [...l.map(x => Math.abs(x - med))].sort((a, b) => a - b)[l.length >> 1] || 0.1;
    for (const r of list) if (Math.abs(Math.log(r.price) - med) > Math.max(5 * 1.4826 * mad, Math.log(3))) r.outlier = true;
  }
  return rows;
}
