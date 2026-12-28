import { test } from 'node:test';
import assert from 'node:assert/strict';
await import('../site/engine.js');
const E = globalThis.CardEngine, p = (t) => { const r = E.parseTitle(t); return [r.parallel, r.run ?? null, r.grader, r.grade]; };
test('season years are not print runs, and do not hide a real one', () => {
  assert.deepEqual(p('23/24 Prizm Wembanyama Silver PSA 10'), ['Silver', null, 'PSA', 10]);
  assert.deepEqual(p('2018/19 Prizm Luka Doncic Blue 12/199 PSA 10'), ['Blue /199', 199, 'PSA', 10]);
  assert.deepEqual(p('2018 Prizm Luka Gold 24/25 PSA 10'), ['Gold /25', 25, 'PSA', 10]);
  assert.deepEqual(p('2018 Prizm Luka Doncic Gold 7/10 PSA 9'), ['Gold /10', 10, 'PSA', 9]);
});
test('a slab grade with an autograph grade is a grade, not a print run', () => {
  assert.deepEqual(p('2018 National Treasures Luka RPA 45/99 BGS 9/10'), ['Patch /99 Auto', 99, 'BGS', 9]);
  assert.deepEqual(p('2019 Prizm Luka Auto BGS 9.5/10'), ['Auto', null, 'BGS', 9.5]);
  assert.deepEqual(p('2019 Prizm Gold 5/10 PSA 10'), ['Gold /10', 10, 'PSA', 10]);
});
test('inserts are not base cards', () => {
  assert.equal(p('2017 Donruss Mahomes Downtown PSA 10')[0], 'Downtown'); assert.equal(p('2018 Prizm Emergent Luka PSA 10')[0], 'Emergent'); assert.equal(p('2018 Prizm Luka Doncic RC #280 PSA 10')[0], 'Base');
});
test('inserts and Select levels seen in real sales', () => {
  assert.equal(p('2018 Panini Prizm Luka Doncic Freshman Phenoms RC #23 PSA 10')[0], 'Freshman Phenoms'); assert.equal(p('2018 Select Luka Doncic Premier Level Silver PSA 10')[0], 'Premier Level Silver');
});
test('an autograph and the same print run without one are compared as two versions', () => {
  const rows = []; for (let w = 0; w < 20; w++) for (let q = 0; q < 4; q++) for (const [par, m] of [['Gold /25', 1], ['Gold /25 Auto', 4]]) rows.push({ date: new Date(Date.UTC(2026, 0, 5 + 7 * w)).toISOString().slice(0, 10), player: 'P' + q, year: 2020, set: 'Prizm', parallel: par, run: 25, grader: 'PSA', grade: 9, price: 100 * m });
  const M = E.buildModel(rows); assert.deepEqual(M.versions.map(v => [v.key, v.run]).sort(), [['/25 Auto', 25], ['/25', 25]]);
  assert.ok(Math.abs(M.versionNow('/25 Auto', '/25').ratio - 4) < 0.1);
});

test('costly inserts and short prints are not base', () => {
  const par = (t) => E.parseTitle(t).parallel;
  assert.equal(par('2023-24 Upper Deck Young Guns Connor Bedard #201 PSA 10'), 'Young Guns');
  assert.equal(par('2024 Topps Chrome Uptown Shohei Ohtani PSA 9'), 'Uptowns');
  assert.equal(par('2024 Topps Series 1 Elly De La Cruz Image Variation SSP PSA 10'), 'Image Variation SSP');
  assert.equal(par('2024 Topps Heritage Jackson Holliday SP PSA 10'), 'SP');
  assert.equal(par('2023 SP Authentic Connor Bedard PSA 10').includes('SP'), false);
  assert.equal(par('2024 Prizm Zebra Caitlin Clark PSA 10'), 'Zebra');
  assert.equal(par('2024 Topps Chrome Wemby UV-12 PSA 10'), 'UV');
  assert.equal(par('2024 Topps Chrome Caleb Williams PSA 10'), 'Base');
});

test('World Cup and 1st Edition are separate products; second list of costly words', () => {
  const r = (t) => E.parseTitle(t);
  assert.equal(r('2022 Panini Prizm World Cup Lionel Messi PSA 10').set, 'Prizm World Cup');
  assert.equal(r('2024 Bowman 1st Edition Jackson Holliday PSA 10').set, 'Bowman 1st Edition');
  assert.equal(r('2024 Prizm Draft Picks Caleb Williams PSA 10').set, 'Prizm Draft Picks');
  assert.equal(r("2023 Topps Chrome Season's Best Elly De La Cruz PSA 10").parallel, "Season's Best");
  assert.equal(r('2023 Prizm Victor Wembanyama Selections PSA 10').parallel, 'Selections');
  assert.equal(r('2023 Topps Chrome Ohtani Copper PSA 10').parallel, 'Copper');
});

test('third round: Sapphire and Chrome read when split from the brand; more inserts', () => {
  const r = (t) => E.parseTitle(t);
  assert.equal(r('2024 Topps Caleb Williams Chrome PSA 10').set, 'Topps Chrome');
  assert.equal(r('2024 Topps Chrome Elly De La Cruz Sapphire PSA 10').set, 'Topps Chrome Sapphire');
  assert.equal(r('2023 Donruss Optic Wembanyama Kings PSA 10').parallel, 'Kings');
  assert.equal(r('2023 Donruss Optic De\'Aaron Fox Sacramento Kings PSA 10').parallel, 'Base');
  assert.equal(r('2023 Mosaic Wembanyama Visionary PSA 10').parallel, 'Visionary');
});

test('short maker names, Tiffany sets and the all-/999 2009 Topps Chrome base set read as the right card', () => {
  const card = (t) => { const r = E.parseTitle(t); return [r.set, r.parallel]; };
  assert.deepEqual(card('1979 OPC Wayne Gretzky Rookie PSA 6'), ['O-Pee-Chee', 'Base']);
  assert.deepEqual(card('1979-80 O Pee Chee Wayne Gretzky #18 PSA 7'), ['O-Pee-Chee', 'Base']);
  assert.equal(E.parseTitle('2021 O-Pee-Chee Platinum Connor McDavid PSA 10').set, 'O-Pee-Chee Platinum');
  assert.deepEqual(card('2025-26 UD Young Guns Matthew Schaefer PSA 10'), ['Upper Deck', 'Young Guns']);
  assert.deepEqual(card('2004-05 Panini Megacracks Lionel Messi #71 PSA 8'), ['Mega Cracks', 'Base']);
  assert.equal(E.parseTitle('1989 Bowman Tiffany Ken Griffey Jr PSA 9').set, 'Bowman Tiffany');
  assert.deepEqual(card('2009 Topps Chrome Stephen Curry RC /999 #101 PSA 10'), ['Topps Chrome', 'Base']);
  assert.deepEqual(card('2009 Topps Chrome Stephen Curry Refractor /500 PSA 10'), ['Topps Chrome', 'Refractor /500']);
});

test('cards that sold far from the regular one are read as their own version', () => {
  const card = (t) => { const r = E.parseTitle(t); return [r.set, r.parallel]; };
  assert.deepEqual(card('1987 Fleer Michael Jordan #59 PSA 8 (OC)'), ['Fleer', 'Qualifier']);
  assert.deepEqual(card('1996 Topps NBA at 50 Kobe Bryant #138 PSA 9'), ['Topps', 'NBA at 50']);
  assert.deepEqual(card('2018 Donruss Optic Luka Doncic Silver Prizm PSA 10'), ['Optic', 'Holo']);
  assert.deepEqual(card('2017 Panini Donruss Optic Patrick Mahomes Prizm #177 PSA 10'), ['Optic', 'Holo']);
  assert.deepEqual(card('2018 Donruss Optic Luka Doncic Shock Prizm PSA 10'), ['Optic', 'Shock']);
  assert.deepEqual(card('2018 Donruss Optic Luka Doncic Rated Rookie #177 PSA 10'), ['Optic', 'Base']);
  assert.deepEqual(card('2003 Upper Deck City Heights LeBron James PSA 9'), ['Upper Deck', 'City Heights']);
  assert.deepEqual(card('2020 Panini Mosaic Prizm Joe Burrow RC PSA 10'), ['Mosaic', 'Prizm']);
  assert.deepEqual(card('2018 Panini Prizm Mosaic Luka Doncic PSA 10'), ['Mosaic', 'Base']);
  assert.deepEqual(card('2020 Panini Mosaic Joe Burrow RC #201 PSA 10'), ['Mosaic', 'Base']);
  assert.deepEqual(card('2020 Panini Select Joe Burrow Concourse Maroon Die-Cut Prizm PSA 10'), ['Select', 'Concourse Maroon Die Cut']);
  assert.equal(E.parseTitle('2023 Topps Merlin Chrome Lamine Yamal PSA 10').set, 'Topps Merlin');
});

test('inserts found by their card numbers are read as their own cards, and regular cards stay regular', () => {
  const card = (t) => { const r = E.parseTitle(t); return [r.set, r.parallel]; };
  assert.deepEqual(card('2024 Topps Chrome Football Caleb Williams Fortune 15 #F-3'), ['Topps Chrome Football', 'Fortune 15']);
  assert.deepEqual(card('2025-26 Topps Chrome Basketball Victor Wembanyama Power Players #PP-4 Refractor'), ['Topps Chrome', 'Power Players Refractor']);
  assert.deepEqual(card('2025 Topps Chrome Update Shohei Ohtani All-Star Game #ASGC-1'), ['Topps Chrome Update', 'All-Star Game']);
  assert.deepEqual(card('2023 Panini Prizm World Cup Lionel Messi Scorers Club #2'), ['Prizm World Cup', 'Scorers Club']);
  assert.deepEqual(card('2024 Donruss Optic Jayden Daniels Alter Ego PSA 10'), ['Optic', 'Alter Ego']);
  assert.deepEqual(card('2020 Panini Mosaic Joe Burrow Stained Glass PSA 10'), ['Mosaic', 'Stained Glass']); // not "Glass" as well
  assert.deepEqual(card('2021 Mosaic Tom Brady Super Bowl MVPs #283'), ['Mosaic', 'Super Bowl MVPs']);
  assert.deepEqual(card('2003 Upper Deck LeBron James Box Set #12 PSA 9'), ['Upper Deck', 'Box Set']);
  assert.deepEqual(card('2024 Topps Chrome Shohei Ohtani #USC50 PSA 10'), ['Topps Chrome Update', 'Base']);
  assert.deepEqual(card('2023 Bowman Draft Chrome Paul Skenes #BDC-1 PSA 10'), ['Bowman Chrome Draft', 'Base']);
  assert.equal(E.parseTitle('2020 Panini Prestige Joe Burrow Rookie PSA 10').set, 'Prestige');
  assert.deepEqual(card('2025 Topps Chrome Cooper Flagg #201 PSA 10'), ['Topps Chrome', 'Base']);
  assert.deepEqual(card('2023 Prizm Victor Wembanyama #136 PSA 10'), ['Prizm', 'Base']);
});
