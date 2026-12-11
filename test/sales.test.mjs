import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dedupe, ebayItemId, normGrade, normGrader, flagOutliers } from '../scripts/lib/sales.mjs';
import { fromEbay, fromPsaCard, fromCardHobby, fromGoldin } from '../scripts/sources/sellercomps.mjs';
import { parseCert } from '../scripts/cert-lookup.mjs';

test('eBay item ids from URLs', () => {
  assert.equal(ebayItemId('https://www.ebay.com/itm/256123456789'), '256123456789');
  assert.equal(ebayItemId('https://www.ebay.com/itm/2018-Prizm-Luka/256123456789?hash=x'), '256123456789');
  assert.equal(ebayItemId('https://goldin.co/item/1'), null);
});
test('grades and graders', () => {
  assert.equal(normGrade('GEM MT 10'), 10); assert.equal(normGrade('9.5'), 9.5); assert.equal(normGrade('Authentic'), null);
  assert.equal(normGrader('beckett'), 'BGS'); assert.equal(normGrader('psa'), 'PSA');
});
test('cert parsing', () => {
  assert.deepEqual(parseCert('12345678'), { grader: 'PSA', cert: '12345678', key: 'PSA:12345678' });
  assert.equal(parseCert('BGS:0012345678').key, 'BGS:0012345678');
  assert.equal(parseCert('sgc 1234567-001').key, 'SGC:1234567-001');
  assert.equal(parseCert('PSA:1234-5678'), null);
  assert.equal(parseCert('hello'), null);
});
test('Best Offer: accepted price is used; unknown accepted price is flagged', () => {
  const w = { player: 'Luka Doncic' };
  const rows = fromEbay({ results: [
    { itemId: '1', title: 'a', soldPrice: '500', soldCurrency: 'USD', endedAt: '2026-12-01T10:00:00Z', bestOfferAccepted: true, acceptedOfferPrice: '410' },
    { itemId: '2', title: 'b', soldPrice: '500', soldCurrency: 'USD', endedAt: '2026-12-01T10:00:00Z', bestOfferAccepted: true },
    { itemId: '3', title: 'c', soldPrice: '300', soldCurrency: 'GBP', endedAt: '2026-12-01T10:00:00Z' },
  ] }, w);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].price, 410); assert.equal(rows[0].saleType, 'best-offer'); assert.equal(rows[0].priceNote, null);
  assert.equal(rows[1].priceNote, 'best-offer-unknown');
});
test('dedupe: same eBay sale from two sources keeps the accepted offer and both sources', () => {
  const a = { id: 'ebay:256000000111', source: 'eBay', market: 'eBay', date: '2026-12-01', price: 500, priceNote: 'best-offer-unknown', url: 'https://www.ebay.com/itm/256000000111' };
  const b = { id: 'psa:9', source: 'PSA APR', market: 'eBay', date: '2026-12-01', price: 410, url: 'https://www.ebay.com/itm/256000000111', cert: '555', grader: 'PSA' };
  const out = dedupe([a, b]);
  assert.equal(out.length, 1); assert.equal(out[0].price, 410); assert.equal(out[0].cert, '555'); assert.deepEqual(out[0].seenIn, ['eBay', 'PSA APR']);
});
test('dedupe: same cert same day needs a matching price', () => {
  const a = { id: 'x:1', source: 'A', market: 'Goldin', date: '2026-12-01', price: 1000, cert: '9', grader: 'PSA' };
  assert.equal(dedupe([a, { ...a, id: 'y:1', source: 'B', price: 1010 }]).length, 1);
  assert.equal(dedupe([a, { ...a, id: 'y:2', source: 'B', price: 2000 }]).length, 2);
});
test('dedupe is stable when re-run on its own output', () => {
  const a = { id: 'ebay:1', source: 'eBay', market: 'eBay', date: '2026-12-01', price: 5 };
  const once = dedupe([a, { ...a, source: 'PSA APR' }]);
  assert.deepEqual(dedupe(once)[0].seenIn, ['eBay', 'PSA APR']);
});
test('PSA spec sales carry market and cert; mismatches dropped', () => {
  const rows = fromPsaCard({ card: { specId: 1, year: '2018', setName: 'Panini Prizm', subject: 'Luka Doncic', cardNumber: '280' }, items: [
    { saleId: 's1', saleDate: '2026-11-20', salePrice: 420, marketplace: 'ebay', gradingCompany: 'PSA', grade: '10', certNumber: '123', url: 'https://www.ebay.com/itm/256000000999' },
    { saleId: 's2', saleDate: '2026-11-21', salePrice: 430, marketplace: 'fanatics', gradingCompany: 'PSA', grade: '10' },
    { saleId: 's3', saleDate: '2026-11-21', salePrice: 9, marketplace: 'ebay', grade: '10', possibleMismatch: true },
  ] }, { player: 'Luka Doncic' });
  assert.equal(rows.length, 2); assert.equal(rows[0].id, 'ebay:256000000999'); assert.equal(rows[1].market, 'Fanatics Collect'); assert.equal(rows[0].grade, 10);
});
test('CardHobby keeps CNY and uses the USD conversion', () => {
  const r = fromCardHobby({ items: [{ id: 7, soldPrice: 3600, currency: 'CNY', priceUsd: 497.5, endedAt: '2026-11-30T00:00:00Z', format: 'auction', details: { grader: 'PSA', grade: '10', certNumber: '12345678' } }] }, { player: 'X' })[0];
  assert.equal(r.price, 497.5); assert.equal(r.origPrice, 3600); assert.equal(r.cert, '12345678');
});
test('Goldin lots are dropped', () => {
  assert.equal(fromGoldin({ items: [{ saleId: 1, price: 100, soldAt: '2026-11-01', title: 'Lot of 5 Luka' }, { saleId: 2, price: 100, soldAt: '2026-11-01', title: 'Luka PSA 10' }] }, { player: 'L' }).length, 1);
});
test('outliers', () => {
  const rows = [100, 105, 98, 102, 101, 1000].map((p, i) => ({ price: p, i }));
  flagOutliers(rows, () => 'g');
  assert.deepEqual(rows.filter(r => r.outlier).map(r => r.price), [1000]);
});

test('community submissions: issue form parsed, junk and future dates dropped', async () => {
  const { rowsFromIssue } = await import('../scripts/community-sales.mjs');
  const body = "### Player\n\nLuka Doncic\n\n### Where did they sell?\n\nGoldin\n\n### Sales\n\n```text\nDec 3, 2026  $412.00  2018 Panini Prizm Luka Doncic #280 PSA 10\n2026-11-30 $95.00 2018 Panini Prizm Luka Doncic #280 PSA 9 https://www.ebay.com/itm/256000012345\nhello world\nJan 1, 2099 $50.00 2018 Prizm Luka PSA 9\n```\n\n### Confirm\n\n- [X] These are real completed sales";
  const { rows, skipped } = rowsFromIssue(body, 7);
  assert.equal(rows.length, 2); assert.equal(skipped, 2);
  assert.equal(rows[0].market, 'Goldin'); assert.equal(rows[0].price, 412); assert.equal(rows[0].grader, 'PSA'); assert.equal(rows[0].grade, 10);
  assert.equal(rows[1].id, 'ebay:256000012345'); assert.equal(rows[1].market, 'eBay');
});

test('The Card API rows: unconfirmed Best Offer flagged, eBay id kept', async () => {
  const { rows } = await import('../scripts/sources/thecardapi.mjs');
  const r = rows([
    { id: 1, title: 'Luka PSA 10', platform: 'ebay', listing_type: 'Best Offer', sale_price: 500, sale_date: '2026-12-01', listing_url: 'https://www.ebay.com/itm/256000077777', price_confirmed: false, original_price: 500 },
    { id: 2, title: 'Luka PSA 10', platform: 'goldin', listing_type: 'Auction', sale_price: '612.50', sale_date: '2026-12-02T00:00:00Z' },
  ], { player: 'Luka Doncic' });
  assert.equal(r[0].id, 'ebay:256000077777'); assert.equal(r[0].priceNote, 'best-offer-unknown');
  assert.equal(r[1].market, 'Goldin'); assert.equal(r[1].price, 612.5); assert.equal(r[1].saleType, 'auction');
});

test('cert numbers read from listing titles', async () => {
  await import('../site/engine.js');
  const E = globalThis.CardEngine;
  assert.equal(E.certFromTitle('2018 Prizm Luka Doncic #280 PSA 10 Cert #87654321'), '87654321');
  assert.equal(E.certFromTitle('2018 Prizm Luka #280 PSA 10 44592424'), '44592424');
  assert.equal(E.certFromTitle('SGC 9 cert: 1234567-001'), '1234567-001');
  assert.equal(E.certFromTitle('Luka /99 PSA 9 2018 #280'), null);
  assert.equal(E.certFromTitle('item 256000012345 PSA 10'), null);
  assert.equal(E.certFromTitle('2018 Prizm Luka PSA 10 20241201'), null);
  assert.equal(E.rowsFromPulled([{ date: '2026-12-01', price: 5, title: 'Luka PSA 10 cert 12345678', player: 'Luka Doncic' }])[0].certFrom, 'title');
});
