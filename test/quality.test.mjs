import test from 'node:test';
import assert from 'node:assert/strict';
const { namesPlayer, keepRow } = await import('../scripts/lib/quality.mjs');
test('player names and junk filter', () => {
  assert.equal(namesPlayer('2018 Prizm Luka Dončić PSA 10', 'Luka Doncic'), true);
  assert.equal(namesPlayer('2024 Prizm Grayson Allen Silver', 'Josh Allen'), false);
  assert.equal(namesPlayer('2018 Prizm J. Allen Bills', 'Josh Allen'), true);
  assert.equal(keepRow({ price: 50, title: '2018 Prizm Luka Doncic RP Reprint' }, { player: 'Luka Doncic' }), false);
  assert.equal(keepRow({ price: 0.5, title: '2018 Prizm Luka Doncic' }, { player: 'Luka Doncic' }), false);
  assert.equal(keepRow({ price: 50, title: '2018 Prizm Luka Doncic Silver PSA 10' }, { player: 'Luka Doncic' }), true);
});
