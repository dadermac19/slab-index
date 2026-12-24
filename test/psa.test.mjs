import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromPsa, psaLookup, lookup } from '../scripts/cert-lookup.mjs';
// Shape from the PSA Cert API docs; population numbers are made up.
const SAMPLE = { number: '24311536', issuerName: 'PSA', status: 'Valid', gradeValue: 7, gradeLongDescription: 'NEAR MINT', gradeShortDescription: 'NM', flags: { valid: true }, dnaDetails: { autographAuthenticated: false },
  specDetails: { id: 1, type: 'Card', description: '2003 UPPER DECK MVP 205 DWYANE WADE', itemNumber: '205', categoryDetails: { setName: 'UPPER DECK MVP', sport: 'BASKETBALL CARDS', yearIssued: '2003' }, subjectDetails: [{ name: 'DWYANE WADE' }] },
  populationDetails: { grade6: 9, grade7: 20, grade7Q: 3, grade7_5: 1, grade8: 40, grade8_5: 2, grade9: 50, grade9Q: 5, grade10: 10 } };
const answer = (status, body) => async () => ({ status, ok: status === 200, text: async () => typeof body === 'string' ? body : JSON.stringify(body) });
test('PSA cert maps to the app\'s fields, qualifiers left out of population', () => {
  const c = fromPsa('24311536', SAMPLE);
  assert.equal(c.grade, 7); assert.equal(c.subject, 'DWYANE WADE'); assert.equal(c.year, '2003'); assert.equal(c.cardNumber, '205');
  assert.equal(c.population, 20); assert.equal(c.populationHigher, 103);
  const h = fromPsa('1', { ...SAMPLE, gradeValue: 7.5 }); assert.equal(h.population, 1); assert.equal(h.populationHigher, 102);
  assert.equal(fromPsa('1', { ...SAMPLE, populationDetails: undefined }).population, null);
});
test('PSA key goes in x-api-key', async () => {
  let seen; await psaLookup('24311536', 'k', async (u, o) => { seen = [u, o.headers['x-api-key']]; return answer(200, SAMPLE)(); });
  assert.deepEqual(seen, ['https://api.collectors.com/v1/developer/certificate/24311536?sections=pop', 'k']);
});
test('only a real "no such cert" is recorded as not found', async () => {
  for (const s of [401, 403, 429]) assert.ok((await psaLookup('1', 'k', answer(s, 'no'))).stop);
  for (const [s, b] of [[500, 'x'], [404, '<html>'], [200, 'oops'], [200, {}]]) { const r = await psaLookup('1', 'k', answer(s, b)); assert.ok(r.retry && !r.notFound); }
  assert.ok((await psaLookup('1', 'k', answer(404, { message: 'Certificate not found' }))).notFound);
  assert.ok((await psaLookup('1', 'k', async () => { throw new Error('offline'); })).retry);
});
test('no provider: nothing is stored', async () => {
  const store = { certs: {} }; await lookup([{ grader: 'PSA', cert: '1', key: 'PSA:1' }], store, () => {}); assert.deepEqual(store.certs, {});
});
