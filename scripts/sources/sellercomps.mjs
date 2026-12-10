// SellerComps (https://sellercomps.com/docs) — a paid third-party API that returns completed sales from eBay
// (incl. accepted Best Offer prices), CardHobby, Goldin, and PSA's sales-by-grade data (eBay, Fanatics Collect,
// Goldin, Heritage). It collects that data itself (responses carry `scrapedAt`), so it stays OFF until Dade
// turns it on in config/sources.json: using it means relying on data the original sites did not license to us.
import { iso, num, normGrader, normGrade, ebayItemId } from '../lib/sales.mjs';
const BASE = 'https://api.sellercomps.com';

export function client(key, { maxRequests = 3, log = console.log } = {}) {
  let used = 0;
  async function get(path, params) {
    if (used >= maxRequests) return { skipped: true };
    const u = new URL(BASE + path); for (const [k, v] of Object.entries(params)) if (v != null) u.searchParams.set(k, String(v));
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await fetch(u, { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' } });
      if (res.status === 429 || res.status === 502 || res.status === 503) { const w = Math.min(30, +(res.headers.get('retry-after') || 5)); await new Promise(r => setTimeout(r, w * 1000)); continue; }
      used++;
      if (!res.ok) { log(`::warning::SellerComps ${path} HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`); return { error: res.status }; }
      return res.json();
    }
    return { error: 'retries' };
  }
  return { get, used: () => used };
}

// eBay completed sales. soldPrice is the ASK on Best Offer sales; acceptedOfferPrice is what the buyer paid.
export function fromEbay(j, w) {
  return (j.results || []).map(it => {
    const bo = !!it.bestOfferAccepted, acc = num(it.acceptedOfferPrice), sold = num(it.soldPrice);
    const price = bo ? acc : sold;
    if (it.soldCurrency && it.soldCurrency !== 'USD') return null;
    return {
      id: 'ebay:' + (it.itemId || ebayItemId(it.url)), source: 'eBay', market: 'eBay', date: iso(it.endedAt), price: price ?? sold,
      priceNote: bo && acc == null ? 'best-offer-unknown' : null, saleType: bo ? 'best-offer' : /auction/i.test(it.buyingFormat || '') ? 'auction' : 'fixed',
      bids: it.bidCount ?? null, title: it.title, url: it.url, player: w.player, sport: w.sport || '',
    };
  }).filter(r => r && r.price > 0 && r.date);
}

// CardHobby (China). Prices are CNY; priceUsd is CardHobby's own conversion.
export function fromCardHobby(j, w) {
  return (j.items || []).map(it => {
    const usd = num(it.priceUsd), cny = num(it.soldPrice), d = it.details || {};
    return {
      id: 'cardhobby:' + it.id, source: 'CardHobby', market: 'CardHobby', date: iso(it.endedAt), price: usd, currency: it.currency || 'CNY', origPrice: cny,
      priceNote: 'converted-from-CNY', saleType: it.format === 'auction' ? 'auction' : 'fixed', bids: it.bids ?? null, title: it.title, url: it.url,
      player: w.player, sport: w.sport || '', grader: normGrader(d.grader), grade: normGrade(d.grade), cert: d.certNumber ? String(d.certNumber).replace(/\D/g, '') : null,
    };
  }).filter(r => r.price > 0 && r.date);
}

// Goldin. price = hammer + buyer's premium (what the buyer paid). Goldin does not publish cert numbers.
export function fromGoldin(j, w) {
  return (j.items || []).map(it => ({
    id: 'goldin:' + it.saleId, source: 'Goldin', market: 'Goldin', date: iso(it.soldAt), price: num(it.price), saleType: /auction/i.test(it.saleType || '') ? 'auction' : 'fixed',
    bids: it.bids ?? null, title: it.title, url: it.url, player: w.player, sport: w.sport || '', grader: normGrader(it.gradingService), grade: normGrade(it.grade),
  })).filter(r => r.price > 0 && r.date && (!r.title || !/\blot\b/i.test(r.title)));
}

// PSA sales-by-grade for one PSA spec (exact card): each sale carries the market it happened on and usually a cert.
const MARKET = { ebay: 'eBay', fanatics: 'Fanatics Collect', goldin: 'Goldin', heritage: 'Heritage' };
export function fromPsaCard(j, w) {
  const title = j.card ? [j.card.year, j.card.setName, j.card.subject, j.card.cardNumber ? '#' + j.card.cardNumber : ''].filter(Boolean).join(' ') : '';
  return (j.items || []).map(it => {
    const market = MARKET[String(it.marketplace || '').toLowerCase()] || it.marketplace || 'Unknown';
    const eb = market === 'eBay' ? ebayItemId(it.url) : null;
    const grader = normGrader(it.gradingCompany) || 'PSA', grade = normGrade(it.grade);
    return {
      id: eb ? 'ebay:' + eb : 'psa:' + it.saleId, source: 'PSA APR', market, date: iso(it.saleDate), price: num(it.salePrice), saleType: /auction/i.test(it.saleType || '') ? 'auction' : /offer/i.test(it.saleType || '') ? 'best-offer' : 'fixed',
      title: `${title} ${it.gradingCompany || 'PSA'} ${it.grade || ''}`.trim(), url: it.url, player: w.player, sport: w.sport || '', grader, grade, cert: it.certNumber ? String(it.certNumber).replace(/\D/g, '') : null,
      specId: j.card && j.card.specId, possibleMismatch: !!it.possibleMismatch,
    };
  }).filter(r => r.price > 0 && r.date && !r.possibleMismatch);
}
