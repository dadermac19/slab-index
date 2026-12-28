/* Card valuation engine: grade index, parallel index, player index and comp-based valuation.
 * Runs entirely in the browser on whatever sales are loaded (sample or imported).
 * Mirrors valuation-prototype/model.py. Constants marked GUESS should be calibrated on real holdouts. */
(function (root) {
  'use strict';
  const DAY = 86400000;
  const BASE_GRADE = 'PSA 9';
  // Fallback multiples vs PSA 9, used only when the data can't estimate a grade. GUESS.
  const PRIOR_GRADE = {
    'PSA 10': 2.0, 'PSA 9': 1, 'PSA 8': 0.55, 'PSA 7': 0.4, 'PSA 6': 0.3, 'PSA 5': 0.24, 'PSA 4': 0.2,
    'PSA 3': 0.16, 'PSA 2': 0.13, 'PSA 1': 0.1, 'Raw': 0.33,
    'BGS 10': 4, 'BGS 9.5': 1.6, 'BGS 9': 0.8, 'SGC 10': 1.5, 'SGC 9.5': 1.1, 'SGC 9': 0.8,
    'CGC 10': 1.4, 'CGC 9.5': 1.0, 'CGC 9': 0.75,
  };
  const POOLED_DEFAULT = { other: 0.9, num: 1.3, slope: 0.75 }; // GUESS, used if data can't fit the curve
  const V = { // variance budget for translating a comp (log units). GUESS.
    sale: 0.2 ** 2, perWeek: 0.035 ** 2, gradeStep: 0.03 ** 2, parallel: 0.08 ** 2, set: 0.12 ** 2, floor: 0.15 ** 2,
  };
  const Z80 = 1.2816;

  // Suppliers write graders in full ("Professional Sports Authenticator"). One short name each, or one grade splits into two.
  const GRADER_NAMES = [[/^(psa|professional sports auth\w*)\b/i, 'PSA'], [/^(bgs|bvg|beckett)\b/i, 'BGS'], [/^(sgc|sports\s?card guarant\w*)\b/i, 'SGC'],
    [/^(cgc|csg|certified (sports )?(collectibles |guarant)\w*)\b/i, 'CGC'], [/^(tag|technical authentication)\b/i, 'TAG'], [/^hga\b|^hybrid grading/i, 'HGA'], [/^gma\b/i, 'GMA'], [/^(raw|ungraded|none|n\/a)$/i, 'Raw']];
  const graderCode = (g) => { const t = String(g || '').trim(), hit = GRADER_NAMES.find(([re]) => re.test(t)); return hit ? hit[1] : t.toUpperCase(); };
  const gradeKey = (grader, grade) => { const g = graderCode(grader); return !g || g === 'Raw' || !grade ? 'Raw' : `${g} ${grade}`; };
  const gradePos = (k) => k === 'Raw' ? 5 : parseFloat(k.slice(k.lastIndexOf(' ') + 1)) || 5;
  const setKeyOf = (s) => `${s.year} ${s.set}`;
  const cardKeyOf = (s) => `${s.player}|${setKeyOf(s)}|${s.parallel}`;

  // ---------- linear algebra
  /** Solves A x = b for a symmetric positive definite A (n × n, row by row) and gives the diagonal of A's inverse, from one
   *  factorisation (Cholesky). null when A is singular. A product can have hundreds of versions, so one solve per version is far too slow. */
  function solveSym(A, b, n) {
    const L = Float64Array.from(A);
    for (let i = 0; i < n; i++) {
      const I = i * n;
      for (let j = 0; j <= i; j++) {
        const J = j * n; let v = L[I + j];
        for (let k = 0; k < j; k++) v -= L[I + k] * L[J + k];
        if (i === j) { if (!(v > 1e-10)) return null; L[I + i] = Math.sqrt(v); } else L[I + j] = v / L[J + j];
      }
    }
    const x = new Float64Array(n), inv = new Float64Array(n), y = new Float64Array(n);
    for (let i = 0; i < n; i++) { let v = b[i]; for (let k = 0; k < i; k++) v -= L[i * n + k] * x[k]; x[i] = v / L[i * n + i]; }
    for (let i = n - 1; i >= 0; i--) { let v = x[i]; for (let k = i + 1; k < n; k++) v -= L[k * n + i] * x[k]; x[i] = v / L[i * n + i]; }
    for (let c = 0; c < n; c++) { // column c of L's inverse; its squares add up to the inverse's diagonal
      for (let i = c; i < n; i++) { let v = i === c ? 1 : 0; const I = i * n; for (let k = c; k < i; k++) v -= L[I + k] * y[k]; y[i] = v / L[I + i]; inv[c] += y[i] * y[i]; }
    }
    return { x, inv };
  }

  const ONE = [1], NONE = []; // shared rows for withinOLS
  /** OLS with one absorbed fixed effect. rows: [{y, at, x, g}], where column at[i] holds x[i] and every other column is 0.
   *  → {beta, se, ok:[bool]}. Demeaning within each group is done on the totals, X'X = sum(x x') - sum over groups
   *  (sum x)(sum x)' / n: the same numbers as demeaning every row, for far less work. */
  const withinOLS = (rows, k) => fitTotals([withinTotals(rows, k)], k);
  /** The totals withinOLS needs. When no group spans two batches of rows, the totals of the batches simply add up. */
  function withinTotals(rows, k) {
    const G = new Map(), XtX = new Float64Array(k * k), Xty = new Float64Array(k);
    for (const r of rows) {
      let s = G.get(r.g);
      if (!s) { G.set(r.g, { n: 1, y: r.y, first: r, at: null, x: null }); continue; } // most groups hold one sale and say nothing
      if (s.first) { const f = s.first; s.first = null; s.at = []; s.x = []; s.y = 0; s.yy = 0; s.n = 0; add(s, f); }
      add(s, r);
    }
    function add(s, r) {
      s.n++; s.y += r.y; s.yy += r.y * r.y;
      for (let q = 0; q < r.at.length; q++) {
        const p = s.at.indexOf(r.at[q]); if (p < 0) { s.at.push(r.at[q]); s.x.push(r.x[q]); } else s.x[p] += r.x[q];
        Xty[r.at[q]] += r.x[q] * r.y; for (let u = 0; u < r.at.length; u++) XtX[r.at[q] * k + r.at[u]] += r.x[q] * r.x[u];
      }
    }
    let groups = 0, used = 0, yy = 0;
    for (const s of G.values()) {
      if (s.n < 2) continue;
      groups++; used += s.n; yy += s.yy - s.y * s.y / s.n;
      for (let p = 0; p < s.at.length; p++) { Xty[s.at[p]] -= s.x[p] * s.y / s.n; for (let q = 0; q < s.at.length; q++) XtX[s.at[p] * k + s.at[q]] -= s.x[p] * s.x[q] / s.n; }
    }
    return { XtX, Xty, yy, groups, used };
  }
  function fitTotals(list, k) {
    const XtX = new Float64Array(k * k), Xty = new Float64Array(k); let yy = 0, groups = 0, used = 0;
    for (const t of list) { for (let i = 0; i < XtX.length; i++) XtX[i] += t.XtX[i]; for (let i = 0; i < k; i++) Xty[i] += t.Xty[i]; yy += t.yy; groups += t.groups; used += t.used; }
    const ok = Array.from({ length: k }, (_, j) => XtX[j * k + j] > 1e-6);
    const idx = ok.map((v, j) => v ? j : -1).filter(j => j >= 0);
    const beta = new Array(k).fill(NaN), se = new Array(k).fill(NaN);
    if (!idx.length) return { beta, se, ok: ok.map(() => false) };
    const n = idx.length, A = new Float64Array(n * n), b = idx.map(a => Xty[a]);
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) A[i * n + j] = XtX[idx[i] * k + idx[j]];
    const sol = solveSym(A, b, n);
    if (!sol) return { beta, se, ok: ok.map(() => false) };
    const ssr = Math.max(yy - b.reduce((a, v, i) => a + v * sol.x[i], 0), 0); // what the fit leaves unexplained
    const s2 = ssr / Math.max(used - n - groups, 1);
    idx.forEach((j, i) => { beta[j] = sol.x[i]; se[j] = Math.sqrt(Math.max(s2 * sol.inv[i], 0)); });
    return { beta, se, ok, n: used };
  }

  // ---------- grade against grade, from the fitted grades alone (the visitor version has these without the sales)
  function gradeRatios({ base, grade, series }) {
    // ratio of grade a to grade b over time, from the rolling series (base grade = 0)
    const seriesOf = (g) => g === base ? null : series[g];
    const ratioSeries = (a, b) => {
      const sa = seriesOf(a), sb = seriesOf(b);
      const weeks = new Map();
      if (sa) for (const p of sa) weeks.set(p.week, { week: p.week, date: p.date, la: p.logm, sa: p.se });
      else if (sb) for (const p of sb) weeks.set(p.week, { week: p.week, date: p.date, la: 0, sa: 0 });
      const out = [];
      for (const [w, o] of weeks) {
        let lb = 0, sbe = 0;
        if (sb) { const q = sb.find(p => p.week === w); if (!q) continue; lb = q.logm; sbe = q.se; }
        const se = Math.sqrt(o.sa ** 2 + sbe ** 2), r = o.la - lb;
        out.push({ week: w, date: o.date, ratio: Math.exp(r), lo: Math.exp(r - 1.28 * se), hi: Math.exp(r + 1.28 * se) });
      }
      return out.sort((x, y) => x.week - y.week);
    };
    const ratioNow = (a, b) => { const A = grade[a], B = grade[b]; if (!A || !B) return null; return { ratio: Math.exp(A.logm - B.logm), se: Math.sqrt((A.se || 0) ** 2 + (B.se || 0) ** 2), assumed: A.src === 'assumed' || B.src === 'assumed' }; };
    return { ratioSeries, ratioNow };
  }

  // ---------- model
  function buildModel(rawSales) {
    const sales = rawSales.filter(s => s.price > 0 && s.player && s.date).map(s => ({ ...s }));
    if (!sales.length) return null;
    // reduce, not Math.min(...list): spreading more than ~120,000 sales overflows the call stack.
    const t0 = sales.reduce((a, s) => Math.min(a, Date.parse(s.date)), Infinity);
    for (const s of sales) {
      s.t = Date.parse(s.date);
      s.week = Math.floor((s.t - t0) / DAY / 7);
      s.gk = gradeKey(s.grader, s.grade);
      s.setKey = setKeyOf(s);
      s.card = cardKeyOf(s);
      s.lp = Math.log(s.price);
    }
    const T = sales.reduce((a, s) => Math.max(a, s.week), 0);
    const weekDate = (w) => new Date(t0 + (w * 7 + 6) * DAY).toISOString().slice(0, 10);

    // ---- Stage A: grade index (card × week fixed effects)
    const gradeCounts = count(sales, s => s.gk);
    const base = gradeCounts.has(BASE_GRADE) ? BASE_GRADE : [...gradeCounts].sort((a, b) => b[1] - a[1])[0][0];
    const cats = [...gradeCounts.keys()].filter(g => g !== base).sort((a, b) => gradePos(b) - gradePos(a));
    // A group is the exact card in one week, so each week is totalled once and any stretch of weeks is a sum of those totals.
    const cardNo = new Map(), colOf = new Map(cats.map((c, j) => [c, [j]]));
    for (const s of sales) if (!cardNo.has(s.card)) cardNo.set(s.card, cardNo.size);
    const weekRows = new Map();
    for (const s of sales) { let l = weekRows.get(s.week); if (!l) weekRows.set(s.week, l = []); const at = colOf.get(s.gk); l.push({ y: s.lp, g: cardNo.get(s.card), at: at || NONE, x: at ? ONE : NONE }); }
    const weekTotals = new Map([...weekRows].map(([w, rows]) => [w, withinTotals(rows, cats.length)]));
    const fitGrades = (from, to) => { // weeks from..to
      const list = []; for (let w = from; w <= to; w++) if (weekTotals.has(w)) list.push(weekTotals.get(w));
      const r = fitTotals(list, cats.length);
      const out = {};
      cats.forEach((c, j) => { if (r.ok[j] && isFinite(r.beta[j])) out[c] = { logm: r.beta[j], se: r.se[j] }; });
      return out;
    };
    const recent = fitGrades(Math.max(0, T - 11), T);
    const full = fitGrades(0, T);
    const grade = { [base]: { logm: 0, se: 0, src: 'base', n: gradeCounts.get(base) } };
    for (const c of cats) {
      const n = gradeCounts.get(c);
      if (recent[c] && recent[c].se < 0.25) grade[c] = { ...recent[c], src: 'last 12 weeks', n };
      else if (full[c] && full[c].se < 0.35) grade[c] = { ...full[c], src: 'full history', n };
      else grade[c] = { logm: Math.log((PRIOR_GRADE[c] || 0.5) / (PRIOR_GRADE[base] || 1)), se: 0.3, src: 'assumed', n };
    }
    // rolling 8-week series for the main grades (for the index chart and time-correct comp translation)
    const seriesCats = cats.filter(c => grade[c].src !== 'assumed' && gradeCounts.get(c) >= 25);
    const series = {}; seriesCats.forEach(c => series[c] = []);
    const step = T > 120 ? 2 : 1;
    for (let w = Math.min(3, T); w <= T; w += step) { // starts at week 4 so a short history still charts; wide-error weeks are dropped below
      const f = fitGrades(w - 7, w);
      for (const c of seriesCats) if (f[c] && f[c].se < 0.3) series[c].push({ week: w, date: weekDate(w), logm: f[c].logm, se: f[c].se });
    }
    const gradeAt = (gk, week) => {
      if (gk === base) return 0;
      const s = series[gk];
      if (s && s.length) {
        let best = s[0];
        for (const p of s) { if (p.week <= week) best = p; else break; }
        return best.logm;
      }
      return grade[gk] ? grade[gk].logm : Math.log((PRIOR_GRADE[gk] || 0.5) / (PRIOR_GRADE[base] || 1));
    };
    const gradeNow = (gk) => gradeAt(gk, T);
    for (const s of sales) s.g = gradeAt(s.gk, s.week);

    // ---- Stage B: parallel index per set, shrunk toward a pooled print-run curve
    const pw = sales.filter(s => s.week > T - 52);
    const isBase = (p) => p === 'Base';
    const runOf = (s) => s.run ? +s.run : null;
    const pooledFit = withinOLS(pw.map(s => {
      const run = runOf(s);
      return {
        y: s.lp - s.g, g: `${s.player}|${s.setKey}|${Math.floor(s.week / 4)}`,
        ...(run ? { at: [1, 2], x: [1, Math.log(199 / run)] } : isBase(s.parallel) ? { at: NONE, x: NONE } : { at: [0], x: ONE }),
      };
    }), 3);
    const pooled = {
      other: pooledFit.ok[0] ? pooledFit.beta[0] : POOLED_DEFAULT.other,
      num: pooledFit.ok[1] ? pooledFit.beta[1] : POOLED_DEFAULT.num,
      slope: pooledFit.ok[2] && pooledFit.beta[2] > 0 ? pooledFit.beta[2] : POOLED_DEFAULT.slope,
      fitted: pooledFit.ok[2] && pooledFit.beta[2] > 0,
    };
    const pooledVal = (parallel, run) => isBase(parallel) ? 0 : run ? pooled.num + pooled.slope * Math.log(199 / run) : pooled.other;
    const K_SHRINK = 25; // GUESS
    const parallel = {}; // setKey -> parallel -> {...}
    for (const [setKey, ss] of groupBy(pw.length ? pw : sales, s => s.setKey)) {
      const pc = count(ss, s => s.parallel);
      const runs = new Map(ss.map(s => [s.parallel, runOf(s)]));
      const ref = pc.has('Base') ? 'Base' : [...pc].sort((a, b) => b[1] - a[1])[0][0];
      const others = [...pc.keys()].filter(p => p !== ref);
      const col = new Map(others.map((p, j) => [p, [j]]));
      const fit = withinOLS(ss.map(s => ({
        y: s.lp - s.g, g: `${s.player}|${Math.floor(s.week / 4)}`, at: col.get(s.parallel) || NONE, x: col.has(s.parallel) ? ONE : NONE,
      })), others.length);
      const refPrior = pooledVal(ref, runs.get(ref));
      const out = parallel[setKey] = {};
      out[ref] = { logp: refPrior, raw: refPrior, prior: refPrior, n: pc.get(ref), run: runs.get(ref), src: ref === 'Base' ? 'base' : 'pooled curve' };
      others.forEach((p, j) => {
        const prior = pooledVal(p, runs.get(p)), n = pc.get(p);
        if (fit.ok[j] && isFinite(fit.beta[j])) {
          const raw = refPrior + fit.beta[j], w = n / (n + K_SHRINK);
          out[p] = { logp: w * raw + (1 - w) * prior, raw, prior, n, run: runs.get(p), se: fit.se[j], src: 'estimated' };
        } else out[p] = { logp: prior, raw: NaN, prior, n, run: runs.get(p), src: 'pooled curve' };
      });
    }
    const parVal = (setKey, p, run) => (parallel[setKey] && parallel[setKey][p]) ? parallel[setKey][p].logp : pooledVal(p, run);
    for (const s of sales) { s.v = parVal(s.setKey, s.parallel, runOf(s)); s.std = s.lp - s.g - s.v; }

    // ---- Stage C: player-set level (c) and player time index (d)
    const alpha = 1 - Math.pow(0.5, 1 / 3);
    const byPlayer = groupBy(sales, s => s.player);
    const c = new Map(), d = new Map();
    for (const s of sales) s.d = 0;
    // Player-set pairs are numbered once, so the three passes add into arrays instead of looking up text for every sale.
    const psNo = new Map(), pairs = [...byPlayer].map(([pl, ps]) => [pl, ps, ps.map(s => { const k = s.player + '|' + s.setKey; let n = psNo.get(k); if (n === undefined) psNo.set(k, n = psNo.size); return n; })]);
    let level = null;
    for (let it = 0; it < 3; it++) {
      const sum = new Float64Array(psNo.size), num = new Float64Array(psNo.size);
      for (const [, ps, no] of pairs) for (let i = 0; i < ps.length; i++) { sum[no[i]] += ps[i].std - ps[i].d; num[no[i]]++; }
      level = sum.map((x, i) => x / num[i]);
      for (const [pl, ps, no] of pairs) {
        const ws = new Float64Array(T + 1), wn = new Float64Array(T + 1);
        for (let i = 0; i < ps.length; i++) { ws[ps[i].week] += ps[i].std - level[no[i]]; wn[ps[i].week]++; }
        const arr = new Array(T + 1).fill(NaN);
        let st = NaN;
        for (let w = 0; w <= T; w++) {
          if (wn[w]) { const m = ws[w] / wn[w]; st = isNaN(st) ? m : alpha * m + (1 - alpha) * st; }
          arr[w] = st;
        }
        const firstVal = arr.find(v => !isNaN(v));
        for (let w = 0; w <= T; w++) if (isNaN(arr[w])) arr[w] = firstVal;
        d.set(pl, arr);
        for (const s of ps) s.d = arr[s.week];
      }
    }
    for (const [k, n] of psNo) c.set(k, level[n]);
    for (const [, ps, no] of pairs) for (let i = 0; i < ps.length; i++) ps[i].cc = level[no[i]];
    for (const s of sales) { s.resid = s.std - s.cc - s.d; }

    // market index = average player index move (the "sport index" a generic tool would use)
    const players = [...byPlayer.keys()];
    const market = new Array(T + 1).fill(0).map((_, w) => mean(players.map(p => d.get(p)[w])));

    const byCard = groupBy(sales, s => s.card);
    const cards = [...byCard].map(([k, ss]) => ({
      key: k, player: ss[0].player, year: ss[0].year, set: ss[0].set, setKey: ss[0].setKey, parallel: ss[0].parallel,
      run: runOf(ss[0]), n: ss.length, last: ss.reduce((a, s) => s.t > a.t ? s : a, ss[0]),
      grades: [...count(ss, s => s.gk).keys()],
    })).sort((a, b) => b.n - a.n);

    // daily sales totals (every calendar day from first to last sale)
    const dayMap = new Map();
    for (const x of sales) { const k = x.date.slice(0, 10), v = dayMap.get(k) || { total: 0, count: 0, top: null }; v.total += x.price; v.count++; if (!v.top || x.price > v.top.price) v.top = x; dayMap.set(k, v); }
    const daily = [];
    const lastT = sales.reduce((a, x) => Math.max(a, x.t), 0);
    for (let t = t0; t <= lastT; t += DAY) { const k = new Date(t).toISOString().slice(0, 10), v = dayMap.get(k) || { total: 0, count: 0, top: null }; daily.push({ date: k, t, ...v }); }
    const { ratioSeries, ratioNow } = gradeRatios({ base, grade, series });

    // ---- Parallel index: how much more one version sells for than another (/49 vs /149, Silver vs Base).
    // Numbered cards are grouped by print run, whatever the colour is called. Each sale has its grade multiple and its player's
    // price trend taken out, then the two versions are compared inside the same player and set, so only the parallel differs.
    // Autographs are a different product from the same print run without one, so they are never mixed.
    const autoRe = /\bauto\b/i, versionOf = (s) => s.run ? '/' + (+s.run) + (autoRe.test(s.parallel) ? ' Auto' : '') : s.parallel;
    const byVersion = groupBy(sales, versionOf), versions = [...byVersion].map(([key, l]) => ({ key, n: l.length, run: key[0] === '/' ? parseInt(key.slice(1), 10) : null }))
      .sort((a, b) => (a.run || (a.key === 'Base' ? 1e9 : 1e8)) - (b.run || (b.key === 'Base' ? 1e9 : 1e8)) || b.n - a.n);
    const resSd = Math.max(0.15, Math.min(0.6, Math.sqrt(mean(sales.map(s => s.resid * s.resid))) || 0.3));
    // One version's sales in a stretch of weeks: total and count per player and set. Kept, because every comparison with Base needs Base's.
    const sumsOf = new Map(), versionSums = (k, from, to, setKey) => {
      const key = [k, from, to, setKey || ''].join('|'); let m = sumsOf.get(key); if (m) return m;
      m = new Map(); for (const s of byVersion.get(k) || []) { if (s.week < from || s.week > to || (setKey && s.setKey !== setKey)) continue; const c0 = s.player + '|' + s.setKey, x = m.get(c0); if (x) { x[0] += s.lp - s.g - s.d; x[1]++; } else m.set(c0, [s.lp - s.g - s.d, 1]); }
      if (sumsOf.size > 2000) sumsOf.clear(); sumsOf.set(key, m); return m;
    };
    const compareVersions = (a, b, from, to, setKey) => {
      if (a === b) return null;
      const A = versionSums(a, from, to, setKey), B = versionSums(b, from, to, setKey), few = A.size < B.size ? A : B;
      let na = 0, nb = 0, num = 0, den = 0;
      for (const c0 of few.keys()) { const x = A.get(c0), y = B.get(c0); if (!x || !y) continue; const w = x[1] * y[1] / (x[1] + y[1]); num += w * (x[0] / x[1] - y[0] / y[1]); den += w; na += x[1]; nb += y[1]; }
      return den ? { log: num / den, se: resSd / Math.sqrt(den), na, nb } : null;
    };
    const solid = (m) => m && m.se < 0.25 && m.na >= 3 && m.nb >= 3; // otherwise it is a couple of sales, not an index
    const versionNow = (a, b, setKey) => {
      const m = compareVersions(a, b, T - 51, T, setKey);
      if (solid(m)) return { ratio: Math.exp(m.log), se: m.se, n: m.na + m.nb, src: 'sales' };
      const va = versions.find(v => v.key === a), vb = versions.find(v => v.key === b); if (!va || !vb || autoRe.test(a) !== autoRe.test(b)) return null; // the print-run curve says nothing about what an autograph adds
      return { ratio: Math.exp(pooledVal(a, va.run) - pooledVal(b, vb.run)), se: NaN, n: m ? m.na + m.nb : 0, src: 'curve' };
    };
    const versionSeries = (a, b, setKey) => {
      const out = [];
      for (let w = Math.min(3, T); w <= T; w++) { const m = compareVersions(a, b, w - 12, w, setKey); if (solid(m)) out.push({ week: w, date: weekDate(w), ratio: Math.exp(m.log), lo: Math.exp(m.log - 1.28 * m.se), hi: Math.exp(m.log + 1.28 * m.se) }); }
      return out;
    };

    const model = { versions, versionOf, versionNow, versionSeries, sales, T, t0, weekDate, daily, ratioSeries, ratioNow, base, grade, series, gradeNow, gradeAt, parallel, pooled, pooledVal, parVal, c, d, market, cards, players, byPlayer, byCard, recentOf: new Map(), sumsOf: new Map(), meanOf: new Map() };
    model.value = (target) => valueCard(model, target);
    return model;
  }

  const COMP_GROUPS = ['Exact card and grade', 'Same card, other grades', 'Same set, other parallels', 'Other sets of this player'];
  const STRUCT = [0, 0.05 ** 2, 0.10 ** 2, 0.15 ** 2];
  // Sums over a player's recent sales for one target grade, so valuing a card doesn't walk through all of them again.
  // A sale's weight depends on the target only through its grade, and on whether the set and parallel match, so each sale is
  // added up under the four cases: SP = other set and parallel, S = other set only, P = other parallel only, O = both match.
  function gradeSums(M, player, comps, gk) {
    const key = player + '|' + gk, hit = M.sumsOf.get(key); if (hit) return hit;
    const posT = gradePos(gk), posOf = new Map(), out = { all: null, par: new Map(), set: new Map(), both: new Map() };
    const blank = () => ({ n: 0, SPw: 0, SPl: 0, Sw: 0, Sl: 0, Pw: 0, Pl: 0, Ow: 0, Ol: 0, nx: 0, xw: 0, xl: 0 }); // x = also the target's own grade
    const of = (m, k) => { let o = m.get(k); if (!o) m.set(k, o = blank()); return o; }; out.all = blank();
    for (const s of comps) {
      let p = posOf.get(s.gk); if (p === undefined) posOf.set(s.gk, p = V.gradeStep * Math.abs(gradePos(s.gk) - posT));
      const v = V.sale + V.perWeek * (M.T - s.week) + p, x = s.lp - s.g - s.v - s.cc - s.d;
      const sp = 1 / (v + V.parallel + V.set), se = 1 / (v + V.set), pa = 1 / (v + V.parallel), o = 1 / v;
      for (const b of [out.all, of(out.par, s.parallel), of(out.set, s.setKey), of(out.both, s.setKey + '|' + s.parallel)]) {
        b.n++; b.SPw += sp; b.SPl += sp * x; b.Sw += se; b.Sl += se * x; b.Pw += pa; b.Pl += pa * x; b.Ow += o; b.Ol += o * x;
        if (s.gk === gk) { b.nx++; b.xw += o; b.xl += o * x; }
      }
    }
    M.sumsOf.set(key, out); return out;
  }
  const NO_SUMS = { n: 0, SPw: 0, SPl: 0, Sw: 0, Sl: 0, Pw: 0, Pl: 0, Ow: 0, Ol: 0, nx: 0, xw: 0, xl: 0 };
  function valueCard(M, tg) {
    const ps = M.byPlayer.get(tg.player) || [];
    if (!ps.length) return null;
    let comps = M.recentOf.get(tg.player); // the last 26 weeks, or everything when that is under 5 sales
    if (!comps) { comps = ps.filter(s => s.week > M.T - 26); if (comps.length < 5) comps = ps; M.recentOf.set(tg.player, comps); }
    const setKey = `${tg.year} ${tg.set}`;
    const gT = M.gradeNow(tg.gk), vT = M.parVal(setKey, tg.parallel, tg.run);
    const cT = M.c.has(tg.player + '|' + setKey) ? M.c.get(tg.player + '|' + setKey) : M.meanOf.has(tg.player) ? M.meanOf.get(tg.player) : (M.meanOf.set(tg.player, mean(comps.map(s => s.cc))), M.meanOf.get(tg.player));
    const dT = M.d.get(tg.player)[M.T], sumT = gT + vT + cT + dT, posT = gradePos(tg.gk), posOf = new Map();
    const pos = (gk) => { let p = posOf.get(gk); if (p === undefined) posOf.set(gk, p = V.gradeStep * Math.abs(gradePos(gk) - posT)); return p; };
    const groupNo = (s) => s.setKey !== setKey ? 3 : s.parallel !== tg.parallel ? 2 : s.gk === tg.gk ? 0 : 1;
    const weight = (s) => 1 / (V.sale + V.perWeek * (M.T - s.week) + pos(s.gk) + (s.parallel === tg.parallel ? 0 : V.parallel) + (s.setKey === setKey ? 0 : V.set));
    const sums = gradeSums(M, tg.player, comps, tg.gk), A = sums.all, B = sums.par.get(tg.parallel) || NO_SUMS, C = sums.set.get(setKey) || NO_SUMS, D = sums.both.get(setKey + '|' + tg.parallel) || NO_SUMS;
    const n = [D.nx, D.n - D.nx, C.n - D.n, A.n - C.n];
    const w = [D.xw, D.Ow - D.xw, C.Pw - D.Pw, A.SPw - C.SPw - (B.SPw - D.SPw) + (B.Sw - D.Sw)];
    const wl = [D.xl, D.Ol - D.xl, C.Pl - D.Pl, A.SPl - C.SPl - (B.SPl - D.SPl) + (B.Sl - D.Sl)].map((v, g) => v + sumT * w[g]);
    // Two-level blend. Comps in one group share the same translation error (one parallel multiple,
    // one grade multiple), so a group of 300 comps is not 300 independent votes. Each group's
    // variance = sampling variance + a shared structural error (GUESS), then groups are blended.
    const groups = COMP_GROUPS.map((label, g) => n[g] ? { label, n: n[g], w: w[g], logm: wl[g] / w[g], varG: 1 / w[g] + STRUCT[g], est: Math.exp(wl[g] / w[g]) } : { label, n: 0, share: 0, est: null });
    const live = groups.filter(g => g.n);
    const GW = live.reduce((a, g) => a + 1 / g.varG, 0);
    groups.forEach(g => g.share = g.n ? (1 / g.varG) / GW : 0);
    const logEst = live.reduce((a, g) => a + g.share * g.logm, 0);
    const seFair = Math.sqrt(1 / GW + V.floor), seSale = Math.sqrt(seFair ** 2 + V.sale);
    // CardLadder-style baseline: last sale of this exact card & grade × market move since
    const exact = (M.byCard.get(cardKeyOf(tg)) || []).filter(s => s.gk === tg.gk);
    let baseline = null;
    if (exact.length) {
      const last = exact.reduce((a, s) => s.t > a.t ? s : a, exact[0]);
      baseline = { value: last.price * Math.exp(M.market[M.T] - M.market[last.week]), last };
    }
    const exactRecent = exact.filter(s => s.week > M.T - 13).map(s => s.price * Math.exp(dT - s.d));
    let rows = null;
    return {
      value: Math.exp(logEst), lo: Math.exp(logEst - Z80 * seSale), hi: Math.exp(logEst + Z80 * seSale),
      seFair, n: comps.length, groups, baseline,
      get rows() {
        return rows || (rows = comps.map(s => {
          const adj = { grade: gT - s.g, parallel: vT - s.v, set: cT - s.cc, time: dT - s.d }, g = groupNo(s), k = weight(s), within = k / w[g];
          return { s, adj, implied: Math.exp(s.lp + adj.grade + adj.parallel + adj.set + adj.time), w: k, group: COMP_GROUPS[g], within, share: groups[g].share * within };
        }).sort((a, b) => b.share - a.share || b.s.t - a.s.t));
      },
      exactMedian: exactRecent.length ? median(exactRecent) : null, exactCount: exactRecent.length,
      parts: { gT, vT, cT, dT },
    };
  }

  // ---------- parsing imported sales
  // Product variations are separate products (a Sapphire /5 is not a flagship Chrome /5): longest match wins.
  const SETS = ['Topps Chrome Sapphire', 'Topps Sapphire', 'Topps Chrome Update', 'Topps Chrome Black', 'Topps Cosmic Chrome', 'Cosmic Chrome',
    'Topps Chrome Platinum', 'Topps Chrome Logofractor', 'Topps Chrome Ben Baller', 'Topps Chrome Sonic', 'Topps Chrome Football', 'Topps Finest',
    'Topps Heritage', 'Topps Update', 'Topps Inception', 'Topps Dynasty', 'Topps Tier One', 'Topps Tribute', 'Topps Museum Collection',
    'Bowman Chrome Sapphire', 'Bowman Sapphire', 'Bowman Chrome Draft', 'Bowman Draft', 'Bowman Sterling', "Bowman's Best", 'Bowman University Chrome',
    'Bowman University', 'Bowman Platinum', 'Prizm Draft Picks', 'Select Draft', 'Donruss Optic', 'Contenders Optic', 'Prizm Monopoly',
    'National Treasures', 'Topps Chrome', 'Bowman Chrome', 'Mega Cracks', 'Court Kings', 'O-Pee-Chee', 'Upper Deck',
    'Prizm', 'Select', 'Optic', 'Mosaic', 'Chrome', 'Donruss', 'Flawless', 'Immaculate', 'Contenders', 'Fleer',
    'Hoops', 'Prestige', 'Spectra', 'Obsidian', 'Phoenix', 'Certified', 'Revolution', 'Origins', 'Finest', 'Stadium Club',
    'Bowman', 'Topps', 'Leaf', 'Score', 'Metal Universe', 'Exquisite', 'SP Authentic', 'Panini'];
  const BRANDS = ['Panini', 'Topps', 'Bowman', 'Upper Deck', 'Leaf']; // used as set only if nothing more specific matches
  const COLORS = ['Cracked Ice', 'Fast Break', 'Gold Vinyl', 'Superfractor', 'Refractor', 'Snakeskin', 'Shimmer', 'Hyper',
    'Mojo', 'Silver', 'Gold', 'Black', 'Red', 'Blue', 'Green', 'Orange', 'Purple', 'Pink', 'White', 'Wave', 'Holo',
    'Disco', 'Tiger', 'Camo', 'Neon', 'Choice', 'Scope', 'Lazer', 'Ice', 'Velocity', 'Sepia', 'Bronze', 'Teal', 'Aqua', 'Tie-Dye', 'Red White Blue', 'Courtside',
    'X-Fractor', 'Xfractor', 'Prism', 'Speckle', 'Lava', 'Atomic', 'Raywave', 'Mini-Diamond', 'Geometric', 'Pulsar', 'Nebula', 'Galactic',
    'Magenta', 'Yellow', 'Shock', 'Maroon', 'Die-Cut', 'Die Cut', 'Fuchsia', 'Rose Gold', 'Padparadscha'];
  const COLORS_LONGEST_FIRST = [...COLORS].sort((a, b) => b.length - a.length);
  const INSERTS = ['Downtown', 'Uptowns', 'Kaboom', 'Color Blast', 'Stained Glass', 'Case Hit', 'Emergent', 'Instant Impact', 'Fireworks', 'Luck of the Lottery', 'Sensational Swatches', 'Manga', 'Night Moves', 'Thunderbirds', 'Prizmatic', 'Widescreen', 'Groovy', 'Micro Mosaic', 'My House', 'Rookie Signatures', 'Dominance',
    'Freshman Phenoms', 'Get Hyped', 'Go Hard or Go Home', "That's Savage", 'Sensational Signatures', 'Rookie Penmanship', 'Penmanship', 'Global Reach', 'Deep Space', 'Far Out', 'Color Wheel', 'Numbers Game',
    'Artistic Selections', 'En Fuego', 'Turbo Charged', 'Snapshots', 'Phenomenon', 'Will to Win', 'Give and Go', 'Overdrive', 'Montage', 'Stare Masters', 'International Men of Mastery', 'Jam Masters', 'Center Stage',
    'Fantasy Stars', 'Elite Dominators', 'Winner Stays', 'Express Lane', 'T-Minus', 'Rainmakers', 'Lights Out', 'Star Gazing', 'Splash', 'Future Stars', 'Youthquake', 'Helix', 'Rookie Class',
    'Concourse', 'Premier Level', 'Club Level', 'Field Level', 'Mezzanine', // Select's levels: different cards at different prices
    // Measured on real sales as costly when filed as base (Dec 2026): case hits and short prints sell 3-10x base, the rest at 0.4-0.7x.
    'Young Guns', 'Zebra', 'Genesis', 'Renaissance', 'Landmarks', 'Planetary Pursuit', 'Sparkle', 'Canvas', 'Fluorescent', 'Notoriety', 'Chronicles', 'Image Variation', 'Variation', 'SSP', 'Debut',
    "Season's Best", 'Rare', 'Family Affair', 'Terrors', 'Dual', 'Cactus Jack', 'Icons', 'Electric', 'Retro', 'Future Watch', 'Copper', 'Retail', 'DNA', 'Pristine', 'City Heights', 'Elite Series', 'Mystic Nights', 'Sunday', 'Visionary', 'Shadow', 'Etch', 'Negative',
    // Found on real sales by their card numbers (Dec 2026): these name another number than the regular card's.
    'Power Players', 'Wonderkids', 'Touchdown Theory', 'Joga Bonito', 'Tall Tales', 'Clutch Gene', 'Epic Performers', 'Elevate', 'National Pride', 'Got Game', 'Straight Fire', 'Alter Ego', 'Radiating Rookies', 'Turbocharged',
    'Artistic Impressions', 'Light It Up', 'Passing Grade', 'Play Action', 'Phazes', 'Scorers Club', 'Net Finders', 'Screamers', 'Ageless Alchemy', 'National Heroes', 'Space Walk', 'Collaborations', 'Hit the Lights',
    'Nothing But Net', 'Equalizers', 'Fearless Leaders', 'Kaleidoscopic', 'Meteoric'];
  // Words that name an insert in one product only, or that sellers write in several ways.
  const EXTRA = [[/^/, [[/\bextraterrestrial\b/i, 'Extraterrestrial Talent'], [/\blight\s?speed\b/i, 'Lightspeed'], [/\bchamp is here\b/i, 'The Champ Is Here'], [/\bgive (?:&|n|'n'?) go\b/i, 'Give and Go'], [/\broy favou?rites?\b/i, 'ROY Favorites'], [/\bnice list\b/i, 'Nice List'], [/\bmen of mastery\b/i, 'Men of Mastery'], [/\bwild ?style\b/i, 'Wild Style'], [/\bcame to the league\b/i, 'It Came to the League'], [/\bown the game\b/i, 'Own the Game']]],
    [/^Topps Chrome( Football| Update)?$/, [[/\bserenity\b/i, 'Serenity'], [/\bfortune\b/i, 'Fortune 15'], [/\binstinct\b/i, 'Instinct'], [/\bgame time\b/i, 'Game Time'], [/\bdestiny\b/i, 'Destiny'], [/\bfinesse\b/i, 'Finesse'], [/\bticket\b/i, 'Ticket'], [/\bvoices\b/i, 'Voices'], [/\ball[- ]chrome team\b/i, 'All-Chrome Team'],
      [/\bstratospheric\b/i, 'Stratospheric'], [/\bactivators?\b/i, 'Activators'], [/\brivals\b/i, 'Rivals'], [/\bcrushed\b/i, 'Crushed'], [/\bsizzle\b/i, 'Sizzle'], [/\bmoment\b/i, 'Moment'],
      [/\binspirational\b/i, 'Inspirational'], [/\bsummertime\b/i, 'Summertime in the Park'], [/\bstrokes\b/i, 'Strokes'], [/\bjacked\b/i, 'Jacked Up'], [/\broundball\b/i, 'Roundball'], [/\bpreview\b/i, 'Preview'], [/\bgo time\b/i, 'Go Time'], [/\busc?s-?\d{1,3}\b/i, 'USCS']]],
    [/^Topps Chrome Update$/, [[/\ball[- ]star game\b/i, 'All-Star Game'], [/\bhome run derby\b/i, 'Home Run Derby'], [/\bstars in action\b/i, 'Stars in Action'], [/\bimpact\b/i, 'Impact']]],
    [/^Topps Chrome Sapphire$/, [[/\bbundesliga\b/i, 'Bundesliga'], [/\bleaders\b/i, 'Leaders']]], [/^Topps Chrome Platinum$/, [[/\bheaders\b/i, 'Headers']]],
    [/^Mosaic$/, [[/\bsuper bowl mvp'?s?\b/i, 'Super Bowl MVPs'], [/\bmvp'?s\b/i, 'MVPs'], [/\broad to\b/i, 'Road To'], [/\bintroductions\b/i, 'Introductions'], [/\bglass\b/i, 'Glass'], [/\blane\b/i, 'Lane']]],
    [/^Select$/, [[/\blane\b/i, 'Lane'], [/\bclutch\b/i, 'Clutch']]], [/^Optic$/, [[/\brecruits\b/i, 'Recruits'], [/\btribute\b/i, 'Tribute'], [/\billusions?\b/i, 'Illusions']]],
    [/^Bowman Chrome$/, [[/\bscouts'? top\b/i, "Scouts' Top 100"], [/\brockstar\b/i, 'Rockstar'], [/\bimpact\b/i, 'Impact']]], [/^Bowman Draft$/, [[/\bdraft night\b|\bbdn-/i, 'Draft Night'], [/\bsapphire\b/i, 'Sapphire']]],
    [/^Fleer$/, [[/\bmedallion\b/i, 'Medallion'], [/\ball[- ]stars?\b/i, 'All-Star']]], [/^Upper Deck$/, [[/\bbox set\b/i, 'Box Set'], [/\bvictory\b/i, 'Victory']]], [/^SP Authentic$/, [[/\bholofoils?\b/i, 'Holofoil']]],
    [/^Prizm$/, [[/\billumination\b/i, 'Illumination'], [/\brookie introductions?\b/i, 'Rookie Introduction'], [/\bflashback\b/i, 'Flashback'], [/\bbrilliance\b/i, 'Brilliance'], [/\bfearless\b/i, 'Fearless'], [/\bfinalists?\b/i, 'Finalists']]], [/^Prizm World Cup$/, [[/\bnew era\b/i, 'New Era'], [/\bcaptains?\b/i, 'Captains'], [/\bmatchups?\b/i, 'Matchups']]],
    [/^Topps$/, [[/\btopps now\b/i, 'NOW'], [/\bholiday\b/i, 'Holiday'], [/\bopening day\b/i, 'Opening Day'], [/\bballers\b/i, 'Ballers']]], [/^Topps Merlin$/, [[/\bchosen\b/i, 'Chosen One'], [/\bheritage\b/i, 'Heritage']]],
    [/^Panini$/, [[/\bstudio\b/i, 'Studio'], [/\bstickers?\b/i, 'Sticker']]], [/^Stadium Club$/, [[/\bfeeling\b/i, 'Feeling'], [/\bfocus\b/i, 'Focus'], [/\bsquad\b/i, 'Squad']]]];
  const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // One compiled whole-word pattern per name, tried only on titles that contain the name at all: titles are parsed by the 100,000.
  const words = (names) => names.map(s => ({ s, low: s.toLowerCase(), re: new RegExp('\\b' + reEsc(s) + '\\b', 'i') }));
  const SET_WORDS = words(SETS), COLOR_WORDS = words(COLORS_LONGEST_FIRST), INSERT_WORDS = words(INSERTS);

  function parseTitle(title) {
    const t = ' ' + title.replace(/\s+/g, ' ') + ' ', low = t.toLowerCase();
    const out = {};
    const gm = t.match(/\b(PSA|BGS|SGC|CGC|CSG|HGA|TAG)\s*(?:GEM\s*(?:MINT|MT)|MINT|MT|NM-MT|NM|EX-MT|EX|VG-EX|VG|GOOD|PR)?\s*(10|9\.5|[1-9](?:\.5)?)(?:(?!\d|\/)|(?=\/(?:10|9(?:\.5)?)(?!\d)))/i); // "BGS 9.5/10" is card grade / autograph grade
    if (gm) { out.grader = gm[1].toUpperCase(); out.grade = parseFloat(gm[2]); } else { out.grader = 'Raw'; out.grade = 0; }
    const ym = t.match(/\b(19[4-9]\d|20[0-3]\d)(?:[-/](\d{2}))?\b/);
    if (ym) out.year = +ym[1];
    const sm = SET_WORDS.filter(x => low.includes(x.low) && x.re.test(t));
    const specific = sm.filter(x => !BRANDS.includes(x.s));
    const pick = specific.length ? specific : sm;
    if (pick.length) out.set = pick.sort((a, b) => b.s.length - a.s.length)[0].s;
    // Short forms sellers use for the maker's name.
    if (/\bmega\s?cracks\b/i.test(t)) out.set = 'Mega Cracks';
    if (/\b(?:opc|o[- ]pee[- ]chee)\b/i.test(t) && !specific.length) out.set = 'O-Pee-Chee';
    if (out.set === 'O-Pee-Chee' && /\bplatinum\b/i.test(t)) out.set = 'O-Pee-Chee Platinum';
    if (!out.set && /\bUD\b/.test(t)) out.set = 'Upper Deck';
    if (/\bmerlin\b/i.test(t) && /^(Topps( Chrome)?|Chrome)$/.test(out.set || '')) out.set = 'Topps Merlin';
    if (/\badrenalyn\b/i.test(t)) out.set = 'Adrenalyn XL';
    if (/\bchrome\b/i.test(t) && (out.set === 'Topps' || out.set === 'Bowman')) out.set += ' Chrome';
    if (out.set === 'Chrome' && /\b(topps|bowman)\b/i.test(t)) out.set = (/\bbowman\b/i.test(t) ? 'Bowman' : 'Topps') + ' Chrome';
    if (/\bsapphire\b/i.test(t) && out.set && !/sapphire/i.test(out.set)) { if (/^Topps( Chrome)?$/.test(out.set)) out.set = 'Topps Chrome Sapphire'; else if (/^Bowman( Chrome)?$/.test(out.set)) out.set = 'Bowman Chrome Sapphire'; }
    if (out.set === 'Topps Sapphire') out.set = 'Topps Chrome Sapphire'; if (out.set === 'Bowman Sapphire') out.set = 'Bowman Chrome Sapphire';
    if (out.set === 'Cosmic Chrome') out.set = 'Topps Cosmic Chrome';
    if (out.set === 'Topps Chrome Black' && out.year && out.year < 2021) out.set = 'Topps Chrome'; // the Black product started in 2021; earlier "Chrome Black" is a parallel
    if (out.set === 'Donruss Optic') out.set = 'Optic';
    // The card number tells the product when the seller leaves half of its name out: US-, USC- and ASGC- are Update cards, BDC- are Draft's Chrome cards.
    if (out.set === 'Topps Chrome' && /\b(?:usc?|asgc)-?\d{1,3}\b/i.test(t)) out.set = 'Topps Chrome Update';
    if (out.set === 'Bowman Draft' && /\bchrome\b|\bbdc-?\d{1,3}\b/i.test(t)) out.set = 'Bowman Chrome Draft';
    // Tiffany sets (1984-1991) are glossy limited versions worth several times the regular card.
    if (/\btiffany\b/i.test(t) && /^(Topps|Bowman)( Traded)?$/.test(out.set || '')) out.set += ' Tiffany';
    // World Cup editions and 1st Edition runs are their own products, priced apart from the league or flagship release.
    if (out.set && /\bworld cup\b/i.test(t)) out.set += ' World Cup';
    if (out.set && /\b1st edition\b/i.test(t)) out.set += ' 1st Edition';
    if (out.set && /\bdraft\b/i.test(t) && !/draft/i.test(out.set)) out.set += ' Draft';
    // Season years ("2018/19", "23/24") and a slab's autograph grade ("BGS 9/10") are not print runs.
    const nums = (gm ? t.replace(gm[0], (m) => m + ' ').replace(new RegExp(reEsc(gm[0]) + ' \\/(?:10|9(?:\\.5)?)(?!\\d)', 'i'), gm[0]) : t)
      .replace(/\b(?:19|20)\d{2}\s?\/\s?(?:\d{4}|\d{2})\b/g, ' ').replace(/^(\s*)(\d{2})\/(\d{2})(?=\s)/, (m, sp, a, b) => (+a + 1) % 100 === +b ? sp : m);
    const rm = nums.match(/(?:^|[\s#(])(?:\d{1,4})?\s?\/\s?(\d{1,4})(?=[\s),.]|$)/);
    if (rm && +rm[1] > 0 && +rm[1] < 10000 && !(ym && rm[0].includes(ym[1]))) out.run = +rm[1];
    if (out.run === 999 && out.year === 2009 && out.set === 'Topps Chrome') delete out.run; // every base card in that set is /999, and few titles say so
    if (/\b1\s?\/\s?1\b/.test(t) || /superfractor/i.test(t)) out.run = 1;
    const colors = [];
    let rest = t;
    if (out.set) for (const x of sm.filter(x => out.set.includes(x.s))) rest = rest.replace(x.re, ' ');
    for (const { s: c, low: name, re } of COLOR_WORDS) {
      if (low.includes(name) && re.test(rest) && !(c === 'Gold' && /gold\s*standard/i.test(rest))) { colors.push(c); rest = rest.replace(re, ' '); }
    }
    const auto = /\b(auto|autos|autograph|autographs|autographed|signature|signatures|signed|rpa)\b/i.test(t);
    // Inserts and memorabilia cards are different cards, not the base card of the set.
    const inserts = INSERT_WORDS.filter(x => low.includes(x.low) && x.re.test(t)).map(x => x.s);
    if (/\b(patch|rpa|jersey|relic|memorabilia)\b/i.test(t) && !/\bjersey (number|#|no)/i.test(t)) inserts.push('Patch');
    if (/\buptown\b/i.test(t) && !inserts.includes('Uptowns')) inserts.push('Uptowns');
    if (out.set === 'Optic' && /\bkings\b/i.test(t) && !/\b(sacramento|la|los angeles|court) kings\b/i.test(t)) inserts.push('Kings'); // Optic's Kings insert, not the team
    if (/\bselections\b/i.test(t) && !inserts.includes('Artistic Selections')) inserts.push('Selections');
    if (/\baffair\b/i.test(t) && !inserts.includes('Family Affair')) inserts.push('Family Affair');
    if (/\bfuture stars?\b/i.test(t) && !inserts.includes('Future Stars')) inserts.push('Future Stars');
    for (const [set, list] of EXTRA) if (set.test(out.set || '')) for (const [re, name] of list) if (re.test(t) && !inserts.some(x => x.includes(name))) inserts.push(name); // "Stained Glass" is not also "Glass"
    if (inserts.includes('Image Variation')) inserts.splice(inserts.indexOf('Variation'), inserts.includes('Variation') ? 1 : 0);
    if (inserts.includes('SSP') || /\bssp\b/i.test(t)) { /* SSP already listed */ } else if (/\bsp\b/i.test(t) && !/\bsp (authentic|game used|signature|legendary)\b/i.test(t) && !/\bupper deck sp\b/i.test(t)) inserts.push('SP');
    if (/\buv-?\d{1,3}\b/i.test(t)) inserts.push('UV');
    const ordered = colors.sort((a, b) => low.indexOf(a.toLowerCase()) - low.indexOf(b.toLowerCase()));
    if (out.set === 'Optic') { // Optic's silver version is called Holo, Silver or just Prizm in titles; it is one card
      const plain = ordered.filter(c => c !== 'Silver' && c !== 'Holo');
      if (!plain.length && (ordered.length || (!inserts.length && /\bprizms?\b/i.test(t)))) ordered.splice(0, ordered.length, 'Holo');
    }
    if (/^(Select|Mosaic)$/.test(out.set || '') && !ordered.length && /\bprizms?\b(?! mosaic)/i.test(t)) ordered.push('Prizm'); // their shiny version, not the regular card ("Prizm Mosaic" was the product's first name)
    if (out.set === 'Topps' && out.year === 1996 && /\bnba (?:at )?50\b|\b50th\b/i.test(t)) inserts.push('NBA at 50'); // a foil parallel
    if (out.grader === 'PSA' && /\b(?:OC|MC|MK|PD)\b/.test(t)) inserts.push('Qualifier'); // off-center, miscut, marked or print defect: sells far below the clean grade
    let par = inserts.concat(ordered).join(' ').replace('Die-Cut', 'Die Cut');
    if (out.run) par = (par ? par + ' ' : '') + '/' + out.run;
    if (auto) par = (par ? par + ' ' : '') + 'Auto';
    out.parallel = par || 'Base';
    out.lot = /\blot\b|\bx\d\b|\(\d+\)\s*cards/i.test(t);
    return out;
  }

  function parseDate(s) {
    s = s.trim();
    let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
    m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
    if (m) { const y = m[3].length === 2 ? '20' + m[3] : m[3]; return `${y}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`; }
    const p = Date.parse(s);
    return isNaN(p) ? null : new Date(p).toISOString().slice(0, 10);
  }
  const parsePrice = (s) => { const v = parseFloat(String(s).replace(/[^0-9.]/g, '')); return isFinite(v) && v > 0 ? v : null; };

  function splitLine(line) {
    if (line.includes('\t')) return line.split('\t');
    const out = []; let cur = '', q = false;
    for (const ch of line) {
      if (ch === '"') q = !q; else if (ch === ',' && !q) { out.push(cur); cur = ''; } else cur += ch;
    }
    out.push(cur); return out;
  }

  /** Parse pasted text: CSV/TSV with a header row (date, price, title, player, ...) or free lines
   * containing a date, a $price and a listing title. `defaults` fills player/year/set when titles lack them. */
  function parseSalesText(text, defaults = {}) {
    const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const rows = [], skipped = [];
    if (!lines.length) return { rows, skipped };
    const head = splitLine(lines[0]).map(h => h.trim().toLowerCase());
    const hasHeader = head.includes('price') || head.includes('title') || head.includes('sale price');
    const col = (names) => head.findIndex(h => names.includes(h));
    const ci = hasHeader ? {
      date: col(['date', 'sold date', 'sale date', 'end date']), price: col(['price', 'sale price', 'sold price', 'amount']),
      title: col(['title', 'name', 'listing title', 'item']), player: col(['player']), year: col(['year']),
      set: col(['set', 'product']), parallel: col(['parallel', 'variation']), run: col(['print_run', 'print run', 'serial', 'numbered']),
      grader: col(['grader', 'company']), grade: col(['grade']), url: col(['url', 'link']), source: col(['source', 'platform']), cert: col(['cert', 'cert number', 'certification', 'certification number']),
    } : null;
    (hasHeader ? lines.slice(1) : lines).forEach((line, i) => {
      let date, price, title, f = {};
      if (ci) {
        const c = splitLine(line).map(x => x.trim());
        const g = (k) => ci[k] >= 0 ? c[ci[k]] : '';
        date = parseDate(g('date') || ''); price = parsePrice(g('price')); title = g('title');
        f = { player: g('player'), year: +g('year') || undefined, set: g('set'), parallel: g('parallel'), run: +g('run') || undefined,
          grader: g('grader'), grade: g('grade'), url: g('url'), source: g('source'), cert: (g('cert') || '').replace(/[^0-9-]/g, '') };
      } else {
        const dm = line.match(/(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}\/\d{1,2}\/\d{2,4}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.? \d{1,2},? \d{4})/i);
        const pm = line.match(/\$\s?([\d,]+(?:\.\d{1,2})?)/) || line.match(/(?:^|\t|,)\s*([\d,]+\.\d{2})\s*(?:$|\t|,)/);
        date = dm ? parseDate(dm[1]) : null; price = pm ? parsePrice(pm[1]) : null;
        title = line.replace(dm ? dm[0] : '', ' ').replace(pm ? pm[0] : '', ' ').replace(/[\t,]+/g, ' ').replace(/\s+/g, ' ').trim();
      }
      if (!date || !price) { skipped.push({ line: i + 1, text: line.slice(0, 120), reason: !date ? 'no date found' : 'no price found' }); return; }
      const p = parseTitle(title || '');
      let grader = f.grader || p.grader, grade = f.grade !== undefined && f.grade !== '' ? f.grade : p.grade;
      if (/^raw$/i.test(String(grade)) || /^raw$/i.test(grader)) { grader = 'Raw'; grade = 0; }
      grade = parseFloat(grade) || 0; if (!grade) grader = 'Raw';
      const run = f.run || p.run || null;
      const row = {
        date, price, title: title || '', player: f.player || defaults.player || '',
        year: f.year || p.year || +defaults.year || null, set: f.set || p.set || defaults.set || 'Unknown set',
        parallel: f.parallel || p.parallel, run, grader: grader.toUpperCase() === 'RAW' ? 'Raw' : grader.toUpperCase(), grade,
        url: f.url && /^https:\/\//.test(f.url) ? f.url : '', source: f.source || defaults.source || 'Imported',
        cert: f.cert || certFromTitle(title) || null,
      };
      if (!row.player) { skipped.push({ line: i + 1, text: line.slice(0, 120), reason: 'no player (fill in the Player box)' }); return; }
      if (p.lot) { skipped.push({ line: i + 1, text: line.slice(0, 120), reason: 'looks like a lot of several cards' }); return; }
      rows.push(row);
    });
    return { rows, skipped };
  }

  /** Rows pulled by the nightly job: {date, price, title, player, url, source, itemId}. Titles are parsed here. */
  /** A grading cert number written in a listing title: after "cert"/"cert #"/"certification", or a lone 8-10 digit number.
   *  Card numbers (#280), print runs (/99), years and 11+ digit ids (eBay item ids) are not certs. */
  function certFromTitle(title) {
    const t = String(title || '');
    const a = t.match(/\b(?:cert(?:ification)?|serial)\s*(?:no\.?|number|num|#|:)?\s*#?\s*(\d{7,10}(?:-\d{3})?)\b/i);
    if (a) return a[1];
    const b = t.match(/(?:^|[\s(#])(\d{8,10})(?=$|[\s),.])/);
    return b && !/^(19|20)\d{6}$/.test(b[1]) ? b[1] : null; // skip 8-digit dates like 20241201
  }
  // The QR code or barcode on a slab label: a grader's cert page address, or just the digits. Returns { grader, cert } or null.
  function certFromCode(text, fallbackGrader) {
    const t = String(text || '').trim();
    if (/^https?:|^www\./i.test(t)) {
      const g = /psacard\.com/i.test(t) ? 'PSA' : /beckett\.com/i.test(t) ? 'BGS' : /gosgc\.com|sgccard/i.test(t) ? 'SGC' : /cgc(?:cards|grading)?\.com/i.test(t) ? 'CGC' : null;
      const m = t.match(/(?:^|[^\d])(\d{7,10}(?:-\d{3})?)(?!\d)/);
      return g && m ? { grader: g, cert: m[1] } : null;
    }
    return /^\d{7,10}(-\d{3})?$/.test(t) ? { grader: t.includes('-') ? 'SGC' : fallbackGrader || 'PSA', cert: t } : null;
  }
  function rowsFromPulled(list) {
    const out = [];
    for (const r of list || []) {
      if (!r || !r.title || !(r.price > 0) || !r.date || !r.player) continue;
      const p = parseTitle(r.title);
      if (p.lot) continue;
      // A grader/grade the source reports as data beats what the title says; disagreement is kept as a flag.
      const sg = r.grader && r.grade ? { grader: graderCode(r.grader), grade: +r.grade } : null;
      const tg = { grader: p.grader === 'Raw' ? 'Raw' : p.grader, grade: p.grade };
      const g = sg || tg;
      // Archived sales keep the details they were saved with (the owner may have typed them in); others are read from the title.
      const kept = r.archived ? r : {};
      out.push({ date: String(r.date).slice(0, 10), price: +r.price, title: r.title, player: r.player, year: kept.year || p.year || r.year || null,
        set: kept.set || p.set || r.set || 'Unknown set', parallel: kept.parallel || p.parallel, run: kept.run || p.run || +r.run || null, grader: g.grader, grade: g.grade,
        url: /^https:\/\//.test(r.url || '') ? r.url : '', source: r.source || 'eBay API',
        // comps metadata (absent on older feeds)
        id: r.id || (r.itemId ? 'ebay:' + r.itemId : null), market: r.market || (r.source === 'eBay' ? 'eBay' : r.source || null), cert: r.cert || certFromTitle(r.title),
        certFrom: r.cert ? (r.certFrom || 'data') : certFromTitle(r.title) ? 'title' : null,
        saleType: r.saleType || null, bids: r.bids ?? null, priceNote: r.priceNote || null, currency: r.currency || 'USD', origPrice: r.origPrice ?? null,
        seenIn: r.seenIn || null, ucid: r.ucid || null, cardNumber: r.cardNumber || null, gradeConflict: !!(sg && tg.grader && tg.grader !== 'Raw' && (tg.grader !== sg.grader || tg.grade !== sg.grade)) });
    }
    return out;
  }


  // ---------- sports: which sport a player plays
  // A starter list of real players whose cards trade the most. Anyone else is guessed from the set name, or set by hand.
  const KNOWN_SPORT = {
    Soccer: ['Lamine Yamal', 'Kylian Mbappe', 'Erling Haaland', 'Jude Bellingham', 'Lionel Messi', 'Cristiano Ronaldo', 'Vinicius Junior', 'Bukayo Saka', 'Pedri', 'Gavi', 'Jamal Musiala', 'Florian Wirtz', 'Cole Palmer', 'Endrick', 'Mohamed Salah', 'Kevin De Bruyne', 'Christian Pulisic', 'Phil Foden', 'Alejandro Garnacho', 'Pau Cubarsi', 'Arda Guler', 'Kobbie Mainoo', 'Warren Zaire-Emery', 'Rodrygo', 'Harry Kane', 'Neymar', 'Pele', 'Diego Maradona'],
    Basketball: ['Luka Doncic', 'Victor Wembanyama', 'LeBron James', 'Stephen Curry', 'Giannis Antetokounmpo', 'Nikola Jokic', 'Anthony Edwards', 'Shai Gilgeous-Alexander', 'Jayson Tatum', 'Ja Morant', 'Zion Williamson', 'Michael Jordan', 'Kobe Bryant', 'Cooper Flagg', 'Paolo Banchero', 'Chet Holmgren', 'Kevin Durant', 'Tyrese Haliburton', 'Jalen Brunson'],
    Football: ['Patrick Mahomes', 'Josh Allen', 'Joe Burrow', 'Justin Herbert', 'Lamar Jackson', 'C.J. Stroud', 'CJ Stroud', 'Caleb Williams', 'Jayden Daniels', 'Drake Maye', 'Bo Nix', 'Brock Purdy', 'Jalen Hurts', 'Tom Brady', 'Justin Jefferson', "Ja'Marr Chase", 'Bijan Robinson', 'Puka Nacua', 'Marvin Harrison Jr', 'Malik Nabers', 'Brock Bowers', 'Travis Hunter', 'Cam Ward', 'Ashton Jeanty', 'Saquon Barkley', 'Joe Montana', 'Jerry Rice'],
    Baseball: ['Shohei Ohtani', 'Aaron Judge', 'Mike Trout', 'Juan Soto', 'Paul Skenes', 'Elly De La Cruz', 'Gunnar Henderson', 'Julio Rodriguez', 'Bobby Witt Jr', 'Jackson Holliday', 'Ronald Acuna Jr', 'Fernando Tatis Jr', 'Vladimir Guerrero Jr', 'Roki Sasaki', 'Jackson Chourio', 'Wyatt Langford', 'Corbin Carroll', 'Mookie Betts', 'Ken Griffey Jr', 'Derek Jeter', 'Mickey Mantle', 'Babe Ruth', 'Jackie Robinson'],
    Hockey: ['Connor McDavid', 'Connor Bedard', 'Wayne Gretzky', 'Sidney Crosby', 'Alex Ovechkin', 'Macklin Celebrini', 'Auston Matthews', 'Cale Makar', 'Nathan MacKinnon'],
  };
  const fold = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const KNOWN = new Map(); for (const [sp, ps] of Object.entries(KNOWN_SPORT)) for (const p of ps) KNOWN.set(fold(p), sp);
  const SET_SPORT = [[/\b(merlin|uefa|champions league|premier league|la liga|bundesliga|serie a|mls|fifa|world cup|euro 20|copa|naturally|topps chrome uefa|panini prizm (?:epl|premier)|select soccer|donruss soccer|obsidian soccer)\b/i, 'Soccer'],
    [/\b(bowman|topps chrome update|heritage|allen ginter|stadium club baseball|mlb)\b/i, 'Baseball'], [/\b(hoops|court kings|nba|fast break)\b/i, 'Basketball'],
    [/\b(nfl|contenders|score|absolute|playoff|rated rookie)\b/i, 'Football'], [/\b(upper deck young guns|young guns|o-pee-chee|nhl)\b/i, 'Hockey']];
  const SPORTS = ['Soccer', 'Basketball', 'Football', 'Baseball', 'Hockey', 'Other'];
  // Basketball means the NBA here, so these players belong to no index even though their cards share its products.
  const NOT_NBA = new Set(['Caitlin Clark', 'Paige Bueckers', 'Angel Reese', "A'ja Wilson", 'Sabrina Ionescu', 'Cameron Brink'].map(fold));
  /** Best guess at a player's sport: hand override, sample list, known players, then set names / titles. */
  function sportOf(player, hints = [], overrides = {}) {
    if (NOT_NBA.has(fold(player))) return 'WNBA';
    if (overrides[player]) return overrides[player];
    const k = KNOWN.get(fold(player)); if (k) return k;
    const votes = new Map();
    for (const h of hints) for (const [re, sp] of SET_SPORT) if (re.test(h || '')) votes.set(sp, (votes.get(sp) || 0) + 1);
    const best = [...votes].sort((a, b) => b[1] - a[1])[0];
    return best ? best[0] : 'Other';
  }

  // ---------- player and sport indexes
  // A weekly log level b[0..T] fitted to observations with a random-walk smoothness penalty:
  //   minimise  Σ w·(y − (b[t] − b[s]))²  +  λ·Σ (b[w] − b[w−1])²
  // Level observations have s = null (y is a quality-adjusted log price); repeat-sale pairs have s = earlier week
  // (y is the log return of the same card and grade between its two sales, as in a Case-Shiller index).
  const IDX_LAMBDA = 40; // GUESS: (sale noise ≈ 0.25 log)² / (weekly drift ≈ 0.04)², per unit of average weight
  function smoothIndex(T, obs, pairs) {
    const n = T + 1, A = Array.from({ length: n }, () => new Array(n).fill(0)), b = new Array(n).fill(0);
    const wsum = obs.reduce((a, o) => a + o.w, 0) + pairs.reduce((a, o) => a + o.w, 0), cnt = obs.length + pairs.length;
    if (!cnt) return null;
    const scale = cnt / wsum; // weights normalised to mean 1
    for (const o of obs) { const w = o.w * scale; A[o.t][o.t] += w; b[o.t] += w * o.y; }
    for (const o of pairs) {
      const w = o.w * scale; if (o.t === o.s) continue;
      A[o.t][o.t] += w; A[o.s][o.s] += w; A[o.t][o.s] -= w; A[o.s][o.t] -= w; b[o.t] += w * o.y; b[o.s] -= w * o.y;
    }
    for (let i = 1; i < n; i++) { A[i][i] += IDX_LAMBDA; A[i - 1][i - 1] += IDX_LAMBDA; A[i][i - 1] -= IDX_LAMBDA; A[i - 1][i] -= IDX_LAMBDA; }
    if (!obs.length) A[0][0] += 1e6; // pairs only fix differences: pin week 0 at 0
    for (let i = 0; i < n; i++) A[i][i] += 1e-9;
    return solveBanded(A, b);
  }
  function solveBanded(A, b) { // dense Gaussian elimination; n ≈ 100–260 weeks, fast enough
    const n = b.length;
    for (let c = 0; c < n; c++) {
      let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
      if (p !== c) { [A[p], A[c]] = [A[c], A[p]]; [b[p], b[c]] = [b[c], b[p]]; }
      const d = A[c][c]; if (Math.abs(d) < 1e-14) continue;
      for (let r = c + 1; r < n; r++) {
        const f = A[r][c] / d; if (!f) continue;
        const Ar = A[r], Ac = A[c];
        for (let k = c; k < n; k++) Ar[k] -= f * Ac[k];
        b[r] -= f * b[c];
      }
    }
    const x = new Array(n).fill(0);
    for (let r = n - 1; r >= 0; r--) { let s = b[r]; for (let k = r + 1; k < n; k++) s -= A[r][k] * x[k]; x[r] = Math.abs(A[r][r]) > 1e-14 ? s / A[r][r] : 0; }
    return x;
  }
  const TIERS = [['Base & unnumbered', (s) => !s.run], ['Numbered /25 and up', (s) => s.run >= 25], ['Numbered /11 – /24', (s) => s.run > 10 && s.run < 25], ['/10 and under, incl. 1/1', (s) => s.run && s.run <= 10]];
  const tierOf = (s) => TIERS.find(([, f]) => f(s))[0];
  /**
   * Index for any set of sales.
   * method 'adjusted': every sale, translated by its grade and parallel multiple to a common footing, so a 1/1 and a base
   *   PSA 9 of the same player both count. method 'repeat': only pairs of sales of the identical card and grade.
   * weight 'price': each sale weighted by its price (expensive sales move it more); 'volume': each sale counts once;
   *   'equal': each card counts once in total, however often it sells.
   */
  // Card eligibility (Card Ladder's rule): 2+ sales in the last 52 weeks and 1+ in the last 26, as of the week
  // being indexed. Applied as of the latest week, so a card that stops trading drops out instead of going stale.
  function eligibleSales(M, sales) {
    const by = new Map(); for (const s of sales) { const k = s.card + '#' + s.gk; if (!by.has(k)) by.set(k, []); by.get(k).push(s); }
    const out = [];
    for (const ss of by.values()) {
      const yr = ss.filter(s => s.week > M.T - 52).length, recent = ss.some(s => s.week > M.T - 26);
      if (yr >= 2 && recent) out.push(...ss);
    }
    return out.length >= 3 ? out : sales;
  }
  function salesIndex(M, sales, { method = 'adjusted', weight = 'price' } = {}) {
    const perCard = new Map(); for (const s of sales) { const k = s.card + '#' + s.gk; perCard.set(k, (perCard.get(k) || 0) + 1); }
    const wOf = (s) => weight === 'price' ? s.price : weight === 'equal' ? 1 / perCard.get(s.card + '#' + s.gk) : 1;
    let obs = [], pairs = [];
    if (method === 'repeat') {
      const by = new Map(); for (const s of sales) { const k = s.card + '#' + s.gk; if (!by.has(k)) by.set(k, []); by.get(k).push(s); }
      for (const ss of by.values()) {
        ss.sort((a, b) => a.t - b.t);
        for (let i = 1; i < ss.length; i++) { const a = ss[i - 1], z = ss[i], gap = z.week - a.week; pairs.push({ s: a.week, t: z.week, y: z.lp - a.lp, w: wOf(z) / (1 + gap / 26), sale: z }); }
      }
    } else obs = sales.map(s => ({ t: s.week, y: s.lp - s.g - s.v - (s.cc || 0), w: wOf(s), sale: s }));
    const b = smoothIndex(M.T, obs, pairs);
    if (!b) return null;
    const first = sales.reduce((a, s) => Math.min(a, s.week), M.T);
    const anchor = b[first];
    const level = b.map((v, w) => w < first ? 0 : v - anchor); // flat before the first sale
    const used = (method === 'repeat' ? pairs : obs).map(o => ({ sale: o.sale, w: o.w }));
    return { level, first, n: used.length, used };
  }
  /** Chain-link players into one index: each week's move is the weighted average of the players' moves,
   *  weights from trailing 13-week dollar volume ('price'), sale count ('volume') or 1 each ('equal'). */
  const MIN_PLAYER_SALES = 5;
  function chainIndex(M, parts, weight) {
    const T = M.T, out = new Array(T + 1).fill(0), wts = [];
    for (let w = 1; w <= T; w++) {
      let num = 0, den = 0; const row = [];
      for (const p of parts) {
        if (w <= p.idx.first) continue;
        let a = 0; for (const s of p.sales) if (s.week <= w && s.week > w - 13) a += weight === 'price' ? s.price : 1;
        let n13 = 0; for (const s of p.sales) if (s.week <= w && s.week > w - 13) n13++;
        if (n13 < MIN_PLAYER_SALES) continue; // player eligibility: 5+ sales in the trailing 13 weeks
        const om = weight === 'equal' ? 1 : a;
        if (!om) continue;
        num += om * (p.idx.level[w] - p.idx.level[w - 1]); den += om; row.push([p.name, om]);
      }
      out[w] = out[w - 1] + (den ? num / den : 0); wts[w] = row;
    }
    return { level: out, weights: wts };
  }
  function buildIndexes(M, { method = 'adjusted', weight = 'price', overrides = {} } = {}) {
    const hints = new Map();
    for (const s of M.sales) { if (!hints.has(s.player)) hints.set(s.player, new Set()); const h = hints.get(s.player); if (h.size < 12) h.add(s.set + ' ' + (s.title || '')); }
    const players = M.players.map(name => {
      const sales = M.byPlayer.get(name);
      const pool = method === 'repeat' ? sales : eligibleSales(M, sales);
      return { name, sport: sportOf(name, [...hints.get(name)], overrides), sales, idx: salesIndex(M, pool, { method, weight }) };
    }).filter(p => p.idx && p.sport !== 'WNBA');
    const sports = SPORTS.map(sp => {
      const parts = players.filter(p => p.sport === sp);
      return parts.length ? { name: sp, players: parts, ...chainIndex(M, parts, weight) } : null;
    }).filter(Boolean);
    const all = { name: 'All cards', players, ...chainIndex(M, players, weight) };
    return { players, sports, all, method, weight };
  }
  /** Contribution of each card (or tier) to a player index: weight share over a window of weeks. */
  function playerBreakdown(M, P, from, opts) {
    const win = P.sales.filter(s => s.week >= from);
    const byTier = TIERS.map(([label, f]) => {
      const ss = P.sales.filter(f); if (ss.length < 6) return { label, n: ss.filter(s => s.week >= from).length, ch: null };
      const ix = salesIndex(M, ss, opts); const a = ix.level[Math.max(from, ix.first)], z = ix.level[M.T];
      return { label, n: ss.filter(s => s.week >= from).length, ch: Math.exp(z - a) - 1, dollars: ss.filter(s => s.week >= from).reduce((x, s) => x + s.price, 0) };
    });
    const used = P.idx.used.filter(u => u.sale.week >= from), tw = used.reduce((a, u) => a + u.w, 0) || 1;
    const cards = new Map();
    for (const u of used) { const k = u.sale.card + '#' + u.sale.gk; const o = cards.get(k) || { s: u.sale, w: 0, n: 0, dollars: 0 }; o.w += u.w / tw; o.n++; o.dollars += u.sale.price; cards.set(k, o); }
    return { byTier, cards: [...cards.values()].sort((a, b) => b.w - a.w), n: win.length, dollars: win.reduce((a, s) => a + s.price, 0) };
  }

  // ---------- utils
  function count(arr, f) { const m = new Map(); for (const a of arr) { const k = f(a); m.set(k, (m.get(k) || 0) + 1); } return m; }
  function groupBy(arr, f) { const m = new Map(); for (const a of arr) { const k = f(a); if (!m.has(k)) m.set(k, []); m.get(k).push(a); } return m; }
  function mean(a) { const v = a.filter(x => isFinite(x)); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : 0; }
  function median(a) { const v = [...a].sort((x, y) => x - y), n = v.length; return n % 2 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2; }

  root.CardEngine = { gradeRatios, graderCode, certFromTitle, certFromCode, sportOf, SPORTS, salesIndex, chainIndex, buildIndexes, playerBreakdown, tierOf, buildModel, parseSalesText, parseTitle, rowsFromPulled, gradeKey, gradePos, PRIOR_GRADE, BASE_GRADE };
})(typeof window !== 'undefined' ? window : globalThis);
