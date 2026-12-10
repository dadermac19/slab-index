// SportsCardsPro (official paid API, https://www.sportscardspro.com/api-documentation): guide values by grade,
// not individual sales. We show them next to our value as a benchmark, never mix them into comps.
const BASE = 'https://www.sportscardspro.com';
const cents = (v) => (typeof v === 'number' && v > 0) ? v / 100 : null;
// Field meanings from their docs. The 9.5 field is "graded 9.5 by any company", not specifically BGS.
export const FIELDS = { 'loose-price': 'Raw', 'cib-price': 'Grade 7', 'new-price': 'Grade 8', 'graded-price': 'Grade 9', 'box-only-price': 'Grade 9.5', 'manual-only-price': 'PSA 10', 'bgs-10-price': 'BGS 10', 'condition-17-price': 'CGC 10', 'condition-18-price': 'SGC 10' };
export async function search(token, q) {
  const u = new URL(BASE + '/api/products'); u.searchParams.set('t', token); u.searchParams.set('q', q);
  const res = await fetch(u); if (!res.ok) return { error: res.status };
  const j = await res.json(); if (j.status !== 'success') return { error: j['error-message'] || 'error' };
  return { products: (j.products || []).map(p => ({ id: p.id, name: p['product-name'], set: p['console-name'], salesVolume: p['sales-volume'] ?? null,
    prices: Object.fromEntries(Object.entries(FIELDS).map(([k, label]) => [label, cents(p[k])]).filter(([, v]) => v != null)) })) };
}
