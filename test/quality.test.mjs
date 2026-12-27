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

test('a title naming another tracked player is not our card; checklists dropped', () => {
  const roster = ['Connor Bedard', 'Matvei Michkov', 'Leo Carlsson'];
  assert.equal(keepRow({ price: 50, title: '2023 Upper Deck Young Guns Connor Bedard PSA 10' }, { player: 'Connor Bedard', roster }), true);
  assert.equal(keepRow({ price: 50, title: '2023 Upper Deck Rookie Class Connor Bedard Leo Carlsson PSA 10' }, { player: 'Connor Bedard', roster }), false);
  assert.equal(keepRow({ price: 5, title: '2023 Upper Deck Connor Bedard Checklist PSA 10' }, { player: 'Connor Bedard', roster }), false);
});

test('multi-player cards and partial surnames are dropped', () => {
  assert.equal(keepRow({ price: 50, title: '2023 Upper Deck Dual Connor Bedard Matvei Michkov PSA 10' }, { player: 'Connor Bedard' }), false);
  assert.equal(keepRow({ price: 50, title: '2024 Prizm Zion Williamson PSA 10' }, { player: 'Zion Williams' }), false);
  assert.equal(keepRow({ price: 50, title: '2024 Prizm Caleb Williams Silver /199 PSA 10' }, { player: 'Caleb Williams' }), true);
});

test('single-player slash titles and Triple Threads are kept', () => {
  assert.equal(keepRow({ price: 50, title: '2024 Topps Chrome Caleb Williams Red/White/Blue PSA/DNA 10' }, { player: 'Caleb Williams' }), true);
  assert.equal(keepRow({ price: 50, title: '2024 Topps Triple Threads Caleb Williams Auto /99' }, { player: 'Caleb Williams' }), true);
});

test('one player with a dual patch is kept', () => {
  assert.equal(keepRow({ price: 50, title: '2024 Prizm Caleb Williams Dual Patch Auto /25' }, { player: 'Caleb Williams' }), true);
});

test('checking a page of sales stays well inside the store\'s 10 ms processing limit', () => {
  const roster = Array.from({ length: 34 }, (_, i) => `First${i} Last${i}`), rows = Array.from({ length: 5000 }, (_, i) => ({ price: 20, title: `2018 Panini Prizm First${i % 34} Last${i % 34} #${i} Silver Prizm PSA 10 GEM MINT Basketball Card RC` }));
  const go = () => rows.filter((x, i) => keepRow(x, { player: `First${i % 34} Last${i % 34}`, roster })).length; go();
  const t = performance.now(); assert.equal(go(), 5000); const per500 = (performance.now() - t) / 10;
  assert.ok(per500 < 10, `${per500.toFixed(1)} ms for 500 rows`); // about 2 ms here; the version that broke the store took about 35
});

test('a Jr suffix is optional in the title', () => {
  assert.equal(namesPlayer('2024 Topps Chrome Bobby Witt PSA 10', 'Bobby Witt Jr'), true);
  assert.equal(namesPlayer('1989 Upper Deck Ken Griffey Jr. #1 PSA 9', 'Ken Griffey Jr'), true);
});

test('first-name spellings: C.J., JaMarr, one-word names', () => {
  assert.equal(namesPlayer('2023 Prizm C.J. Stroud Silver PSA 10', 'CJ Stroud'), true);
  assert.equal(namesPlayer('2023 Prizm CJ Stroud Silver PSA 10', 'CJ Stroud'), true);
  assert.equal(namesPlayer('2021 Prizm JaMarr Chase PSA 10', "Ja'Marr Chase"), true);
  assert.equal(namesPlayer("2021 Prizm Ja'Marr Chase PSA 10", "Ja'Marr Chase"), true);
  assert.equal(namesPlayer('2024 Topps Chrome Estevao Willian PSA 10', 'Estevao'), true);
  assert.equal(namesPlayer('2021 Prizm Joe Chase PSA 10', "Ja'Marr Chase"), false);
});

test('Vinicius Jr in all spellings', () => {
  for (const t of ['2018 Topps Chrome Vinicius Junior PSA 10', '2018 Topps Chrome Vinícius Júnior PSA 10', '2019 Topps Chrome Vini Jr PSA 10', '2018 Topps Chrome Vinicius Jr. PSA 10']) assert.equal(namesPlayer(t, 'Vinicius Jr'), true, t);
  assert.equal(namesPlayer('2024 Topps Chrome Bobby Witt PSA 10', 'Bobby Witt Jr'), true);
});
