// Accuracy report: how close the app's values come to real sales it had not seen.
// For each of the last two weeks of sales, fit the model on earlier sales only, value every card that sold that week, and
// compare with what it really sold for. Runs in the browser on whatever real sales are loaded; there is no stored figure.
(function (root) {
  'use strict';
  const DAY = 864e5, MIN = 30; // below MIN test sales nothing is reported, since a few lucky sales would set the number
  const mid = (a) => { const v = [...a].sort((x, y) => x - y), n = v.length; return n ? (n % 2 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2) : NaN; };
  const breathe = () => new Promise(r => setTimeout(r, 0)); // lets the screen draw between fits

  /** Print-run band, so a card is compared with cards about as scarce. */
  const band = (c) => !c.run ? 'Not numbered' : c.run >= 100 ? 'Numbered /100 and up' : c.run > 25 ? 'Numbered /26 to /99' : 'Numbered /25 or less';

  /** Returns { from, to, tests: [{ miss, inside, base, gk, own, band }] }. `miss` and `base` are absolute log errors. */
  async function run(E, sales) {
    const last = sales.reduce((a, s) => s.date > a ? s.date : a, ''), tests = [];
    const day = (n) => new Date(Date.parse(last) + n * DAY).toISOString().slice(0, 10);
    if (!last) return { from: '', to: '', tests };
    for (const [from, to] of [[day(-13), day(-7)], [day(-6), last]]) {
      await breathe();
      const known = sales.filter(s => s.date < from); if (!known.length) continue;
      const M = E.buildModel(known), seen = new Map();
      for (const s of sales) {
        if (s.date < from || s.date > to || !M.byPlayer.has(s.player)) continue;
        const gk = E.gradeKey(s.grader, s.grade), key = [s.player, s.year, s.set, s.parallel, s.run, gk].join('|');
        if (!seen.has(key)) seen.set(key, M.value({ player: s.player, year: s.year, set: s.set, parallel: s.parallel, run: s.run, gk }));
        const v = seen.get(key); if (!v || !(v.value > 0)) continue;
        tests.push({ miss: Math.abs(Math.log(s.price / v.value)), inside: s.price >= v.lo && s.price <= v.hi, base: v.baseline ? Math.abs(Math.log(s.price / v.baseline.value)) : null, gk, own: !!v.baseline, band: band(s) });
      }
    }
    return { from: day(-13), to: last, tests };
  }

  /** Numbers for one group of tests, or just { n } when there are too few. */
  function score(tests) {
    const n = tests.length; if (n < MIN) return { n };
    const b = tests.filter(t => t.base != null), pc = (xs, k) => Math.exp(mid(xs.map(t => t[k]))) - 1;
    return { n, miss: pc(tests, 'miss'), inside: tests.filter(t => t.inside).length / n, versus: b.length >= MIN ? { n: b.length, ours: pc(b, 'miss'), last: pc(b, 'base') } : null };
  }

  /** The report for one card: the closest group with enough tests, then each group on its own. */
  function forCard(tests, c, gk, own) {
    const is = { own: (t) => t.own === own, band: (t) => t.band === band(c), gk: (t) => t.gk === gk };
    const ownName = own ? 'Cards with earlier sales in the same grade' : 'Cards with no earlier sales in that grade';
    const rows = [['All cards', () => true], [ownName, is.own], [band(c), is.band], [gk, is.gk]].map(([name, f]) => ({ name, ...score(tests.filter(f)) }));
    const tries = [[`${band(c)}, ${own ? 'with' : 'without'} earlier sales in the same grade`, (t) => is.own(t) && is.band(t)], [ownName, is.own], ['All cards', () => true]];
    for (const [name, f] of tries) { const s = score(tests.filter(f)); if (s.miss != null) return { best: { name, ...s }, rows }; }
    return { best: null, rows };
  }
  root.SlabAccuracy = { run, score, forCard, band, MIN };
})(typeof window !== 'undefined' ? window : globalThis);
