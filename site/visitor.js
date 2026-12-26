// The app for visitors: nobody signs in and no sales are downloaded. Finished results (grade and parallel ratios, indexes and
// card values) come from the store's public routes, one screen or one card at a time, through SlabData.publicData.
// The grade and parallel screens are the same ones the full model draws; this file hands them objects of the same shape.
// While the public routes are switched off everything here answers "nothing yet" and the app keeps its empty state.
(function (root) {
  'use strict';
  const DAY = 864e5;
  let H = null, on = false, grade = null, list = null, players = [], sports = [], updatedAt = '';
  const seen = new Map(), waiting = new Map(); // key → { body, at } and key → screens to redraw once it answers

  const keyOf = (path, params) => path + '?' + new URLSearchParams(params);
  /** What a route answered: the body, or undefined while it is on its way. Asks once, then redraws the screens that wanted it. */
  function peek(path, params, screen) {
    const k = keyOf(path, params), hit = seen.get(k);
    if (hit && Date.now() - hit.at < (hit.body ? 30 : 2) * 60e3) return hit.body;
    if (waiting.has(k)) waiting.get(k).add(screen);
    else {
      waiting.set(k, new Set([screen]));
      ask(path, params).then(body => { seen.set(k, { body, at: Date.now() }); const s = waiting.get(k); waiting.delete(k); redraw(s); });
    }
    return hit ? hit.body : undefined;
  }
  // The store allows 60 requests a minute from one person, so a big collection is priced a few cards at a time.
  const line = []; let busy = 0, sent = [];
  function ask(path, params) { return new Promise(done => { line.push({ path, params, done }); pump(); }); }
  function pump() {
    sent = sent.filter(t => Date.now() - t < 60e3);
    while (busy < 4 && line.length) {
      if (sent.length >= 50) { setTimeout(pump, 60e3 - (Date.now() - sent[0]) + 50); return; }
      const j = line.shift(); busy++; sent.push(Date.now());
      root.SlabData.publicData(j.path, j.params).then(r => { busy--; if (r.error === 'slow down') { line.unshift(j); sent = new Array(50).fill(Date.now()); } else j.done(r.data || null); pump(); });
    }
  }
  let drawT = null; const dirty = new Set();
  function redraw(screens) { for (const s of screens) dirty.add(s); clearTimeout(drawT); drawT = setTimeout(() => { const d = [...dirty]; dirty.clear(); d.forEach(H.redraw); }, 60); }

  /** Finds out whether the public routes have anything. Resolves true when the visitor version should be shown. */
  async function start(helpers) {
    H = helpers;
    const [g, p, x] = await Promise.all([ask('ratios', { kind: 'grade' }), ask('ratios', { kind: 'parallel-list' }), ask('indexes', {})]);
    grade = g && g.t0 && g.grade && Object.keys(g.grade).length > 1 ? gradeModel(g) : null;
    list = p && p.versions && p.versions.length > 1 ? p : null;
    const names = ((x && x.players) || []).map(r => r.player);
    sports = names.filter(n => n.startsWith('sport:') && n !== 'sport:All').map(n => n.slice(6)); players = names.filter(n => !n.startsWith('sport:'));
    updatedAt = [g, p, x].map(r => (r && r.updatedAt) || '').sort().pop();
    return on = !!(grade || list || players.length || sports.length);
  }

  // ---------- models for the grade and parallel screens
  const weekDateOf = (t0) => (w) => new Date(t0 + (w * 7 + 6) * DAY).toISOString().slice(0, 10);
  function gradeModel(g) {
    const base = (Object.entries(g.grade).find(([, v]) => v.src === 'base') || ['PSA 9'])[0];
    return { T: g.T, t0: g.t0, weekDate: weekDateOf(g.t0), grade: g.grade, ...root.CardEngine.gradeRatios({ base, grade: g.grade, series: g.series || {} }) };
  }
  const SETS_READY = 15; // the store works out pairs for the 15 sets with the most sales
  function parallelModel(set) {
    const scope = set ? { set } : {}, now = peek('ratios', { kind: 'parallel-now', ...scope }, 'grades'), pairs = (now && now.now) || {};
    const has = new Set(Object.keys(pairs).flatMap(k => k.split('|')));
    const pair = (a, b) => peek('ratios', { kind: 'parallel', a, b, ...scope }, 'grades');
    const T = grade ? grade.T : 0, wd = grade ? grade.weekDate : (w) => new Date(Date.now() - (T - w) * 7 * DAY).toISOString().slice(0, 10);
    return { T, weekDate: wd, loading: now === undefined, pooled: list.pooled || null, parallel: Object.fromEntries((list.sets || []).slice(0, SETS_READY).map(s => [s.key, 1])),
      versions: now === undefined ? list.versions : list.versions.filter(v => has.has(v.key)), inSet: () => true,
      versionNow: (a, b) => { const r = pairs[a + '|' + b]; return r ? { ...r, se: r.se == null ? NaN : r.se } : null; },
      versionSeries: (a, b) => { const r = has.has(a) && has.has(b) ? pair(a, b) : null; return (r && r.series) || []; } };
  }
  /** The model behind one Indexes tab, or null when there is nothing for it yet. */
  const model = (tab, set) => !on ? null : tab === 'grades' ? grade : tab === 'parallels' ? list && parallelModel(set) : null;

  // ---------- sport and player indexes
  const points = (r) => ((r && r.values) || []).map(v => ({ x: Date.parse(v.date) / (7 * DAY), y: v.value, date: v.date, label: 'Week of ' + H.fmtDate(v.date) }));
  const within = (pts, weeks) => { const end = pts.length ? pts[pts.length - 1].x : 0; return pts.filter(p => p.x >= end - weeks); };
  const change = (pts) => pts.length > 1 ? pts[pts.length - 1].y / pts[0].y - 1 : NaN;
  const indexOf = (name, sport, screen = 'grades') => peek('index', sport ? { sport: name } : { player: name }, screen);
  const st = { sport: '', player: '' };
  function viewIndex(kind) {
    if (!on) return null; // signed in, but the sales didn't load: the caller has its own screen for that
    const { esc, pct, cls, idxNum } = H, names = kind === 'sport' ? [...sports, 'All'] : players;
    if (!on || !(kind === 'sport' ? sports : players).length) return null;
    if (!names.includes(st[kind])) st[kind] = names[0];
    const cur = st[kind], got = indexOf(cur, kind === 'sport'), all = points(got), pts = within(all, H.rangeWeeks()), f = pts[0], l = pts[pts.length - 1];
    const sel = `<div class="pair"><span class="selbox"><select data-vx="${kind}" aria-label="${kind === 'sport' ? 'Sport' : 'Player'}">${names.map(n => `<option value="${esc(n)}" ${n === cur ? 'selected' : ''}>${esc(n === 'All' ? 'All cards' : n)}</option>`).join('')}</select></span>${H.infoBtn('pindex')}</div>`;
    const hero = pts.length > 1 ? `<div class="v" id="ix-v" style="margin-top:12px">${idxNum(l.y)}</div><div class="sub" id="ix-s"><span class="${cls(l.y - f.y)}">${pct(l.y / f.y - 1, 1)}</span> <span class="muted">since ${esc(H.fmtDate(f.date))}</span></div>`
      : `<div class="v muted" style="margin-top:12px">–</div><div class="sub muted">${got === undefined ? 'Loading…' : 'Not enough sales to draw this one yet'}</div>`;
    const chart = pts.length > 1 ? H.lineChart('ix', pts, { fmt: idxNum, sub: (p, f0) => `<span class="${cls(p.y - f0.y)}">${pct(p.y / f0.y - 1, 1)}</span> <span class="muted">${esc(p.label)}</span>`, label: `${cur === 'All' ? 'All cards' : cur} index over time` }) + H.ranges('ixRange', ['3M', '6M', '1Y', 'All']) : '<div class="ghostchart"></div>';
    const tiles = kind === 'sport' ? `<div class="sec"><div class="sec-h"><h2>Every sport</h2><span class="more">${esc(H.rangeTxt())}</span></div><div class="grid3">${sports.map(s => { const p = within(points(indexOf(s, true)), H.rangeWeeks()), ch = change(p); return `<button class="tile" data-vsport="${esc(s)}" aria-pressed="${s === cur}"><span class="k">${esc(s)}</span><span class="v">${p.length ? Math.round(p[p.length - 1].y).toLocaleString('en-US') : '–'}</span><span class="c ${cls(ch)}">${p.length > 1 ? pct(ch, 1) : '&nbsp;'}</span></button>`; }).join('')}</div></div>` : '';
    return `<div class="${pts.length > 1 ? H.trendOf(l.y, f.y) : 'trend-up'}"><div class="hero">${sel}${hero}</div>${chart}
      <p class="note" style="padding:0 20px;margin:2px 0 0">Every index began at 1,000. Each sale is put on a common footing with our grade and parallel ratios first, so a rare card and a base card of the same player both count.</p></div>${tiles}${kind === 'player' ? '' : H.lineup()}
      <div class="sec"><p class="note" style="margin:0">${esc(stamp())} <a class="link" href="#about" data-about="pindex">How these indexes work</a></p></div>`;
  }
  function bindIndex(rootEl) {
    rootEl.querySelectorAll('[data-vx]').forEach(s => { s.onchange = () => { st[s.dataset.vx] = s.value; H.redraw('grades'); }; });
    rootEl.querySelectorAll('[data-vsport]').forEach(b => { b.onclick = () => { st.sport = b.dataset.vsport; H.redraw('grades'); }; });
  }
  /** The all-cards index for the Home screen, or null. */
  function market() { const p = on && sports.length ? points(indexOf('All', true, 'home')) : []; return p.length > 1 ? p : null; }
  const stamp = () => updatedAt ? `Updated ${H.fmtDate(updatedAt)}.` : '';

  // ---------- one card
  const cardParams = (c, gk) => ({ player: c.player, year: c.year || '', set: c.set, parallel: c.parallel || 'Base', gk });
  /** { value, summary, weekly, sales }, null when we have nothing on it, undefined while it loads. */
  function card(c, gk, screen = 'layer') {
    if (!on || !c || !c.set || !gk) return null;
    const r = peek('card', cardParams(c, gk), screen); if (!r) return r;
    return r.value || (r.weekly && r.weekly.length) || (r.sales && r.sales.length) || (r.summary && r.summary.n90) ? r : null;
  }
  /** Best single number for a card: our value, else its 30 or 90 day median. null when there is none, undefined while it loads. */
  function price(c, gk, screen) { const r = card(c, gk, screen); return r ? (r.value && r.value.value) || (r.summary && (r.summary.median30 || r.summary.median90)) || null : r; }

  function viewCard(c, gk, extra) {
    const { esc, money, pct, cls } = H, r = card(c, gk), v = r && r.value, s = r && r.summary, sales = (r && r.sales) || [];
    const wk = ((r && r.weekly) || []).map(p => ({ x: Date.parse(p.date) / (7 * DAY), y: p.median, date: p.date, label: `Week to ${H.fmtDate(p.date)} · median of ${p.n}` })), pts = within(wk, H.cardWeeks());
    const grades = [...new Set(['PSA 10', 'PSA 9', 'PSA 8', 'BGS 9.5', 'SGC 10', 'CGC 10', 'Raw', gk])].sort(H.gradeOrder);
    const chips = `<div class="sec" style="padding:2px 20px 0"><div class="chips" role="group" aria-label="Grade">${grades.map(g => `<button data-gk="${esc(g)}" aria-pressed="${g === gk}">${esc(g)}</button>`).join('')}</div></div>`;
    const last = sales[0], big = last ? last.price : s && s.median30 ? s.median30 : v ? v.value : s && s.median90, f = pts[0], l = pts[pts.length - 1];
    const lbl = last ? 'Last sold ' + H.fmtDate(last.date) : s && s.median30 ? 'Median sale, past 30 days' : v ? 'Our value' : 'Median sale, past 90 days';
    const top = `<div class="hero" style="padding-top:14px"><div class="lbl">${esc(H.cardName(c))}</div>
      ${big ? `<div class="lbl" style="font-size:13px;margin-top:2px">${esc(lbl)}</div><div class="v" id="cv-v">${money(big)}</div><div class="sub" id="cv-s">${pts.length > 1 ? `<span class="muted">Weekly median</span> <span class="${cls(l.y - f.y)}">${pct(l.y / f.y - 1, 1)}</span> <span class="muted">since ${esc(H.fmtDate(f.date))}</span>` : ''}</div>`
        : `<div class="v muted">${r === undefined ? 'Loading…' : 'No value yet'}</div>`}</div>`;
    const chart = pts.length > 1 ? H.lineChart('cv', pts, { fmt: money, straight: true, dots: pts.map(p => ({ x: p.x, y: p.y, tip: p.label })), sub: (p, f0) => `<span class="${cls(p.y - f0.y)}">${pct(p.y / f0.y - 1, 1)}</span> <span class="muted">${esc(p.label)}</span>`, label: gk + ' weekly median sale price' }) + H.ranges('cardRange', ['3M', '6M', '1Y'])
      : wk.length > 1 ? H.ranges('cardRange', ['3M', '6M', '1Y']) : '';
    const why = pts.length > 1 || r === undefined ? '' : r ? '<div class="setup"><b>Not enough sales for a graph yet</b><p class="note">The graph shows weeks where this card sold at least three times in this grade.</p></div>'
      : `<div class="setup"><b>No recent ${esc(gk)} sales of this card</b><p class="note">Try another grade above, or add it anyway and it gets a value when one sells.</p></div>`;
    const nowSec = s && s.n90 ? `<div class="sec"><div class="sec-h"><h2>Price now</h2><span class="more">${s.n90.toLocaleString('en-US')} sale${s.n90 === 1 ? '' : 's'}, 90 days</span></div><div class="kv"><div><span>30-day median</span><span>${s.median30 ? money(s.median30) : '–'}</span></div><div><span>90-day median</span><span>${s.median90 ? money(s.median90) : '–'}</span></div><div><span>30-day sales</span><span>${s.n30}</span></div><div><span>90-day sales</span><span>${s.n90}</span></div></div></div>` : '';
    const used = v ? (v.groups || []).filter(g => g.n && g.share > 0).sort((a, b) => b.share - a.share) : [];
    const valSec = v ? `<div class="sec"><div class="sec-h"><h2>Our value</h2><span class="more">${esc(H.confidence(v)[0])} confidence</span></div><div style="font-size:32px;font-weight:600;letter-spacing:-0.03em;line-height:1.15">${money(v.value)}</div>
      <p class="note" style="margin-top:4px">8 in 10 sales should land between ${money(v.lo)} and ${money(v.hi)}. Worked out from ${v.n.toLocaleString('en-US')} sales, each converted into this exact card and grade.</p>
      ${used.length ? `<h3 style="margin-top:16px">How we got it</h3>${used.map(g => `<div class="row" style="padding:10px 0"><span><span class="t" style="font-weight:500">${esc(g.label)}</span><span class="s">${g.n.toLocaleString('en-US')} sale${g.n === 1 ? '' : 's'}${g.est ? ', points to ' + money(g.est) : ''}</span></span><span class="r">${(g.share * 100).toFixed(0)}%</span><span class="hbar"><i style="width:${(g.share * 100).toFixed(1)}%"></i></span></div>`).join('')}` : ''}</div>` : '';
    const comps = sales.length ? `<div class="sec"><div class="sec-h"><h2>Comps</h2><span class="more">Latest ${sales.length}</span></div>${sales.map(x => `<div class="row"><span><span class="t">${money(x.price)}</span><span class="s">${esc([H.fmtDate(x.date), x.market].filter(Boolean).join(' · '))}</span></span><span class="r">${/^https:\/\//.test(x.url || '') ? `<a class="link" href="${esc(x.url)}" target="_blank" rel="noopener">View ›</a>` : ''}</span></div>`).join('')}</div>` : '';
    const by = r && (s && s.source || sales.length) ? `<div class="sec"><p class="note" style="margin:0">Sales data from ${esc((s && s.source) || sales[0].source)}. ${r.updatedAt ? 'Updated ' + esc(H.fmtDate(r.updatedAt)) + '.' : ''}</p></div>` : '';
    return `<div class="${pts.length > 1 ? H.trendOf(l.y, f.y) : 'trend-up'}">${chips}${top}${chart}${why}${nowSec}${valSec}${extra.owned}${comps}${extra.asks}${by}</div>`;
  }

  // ---------- search
  /** Cards that match: an array, or undefined while it loads. */
  function search(q, screen) { const r = peek('cards', { q }, screen); return r === undefined ? undefined : (r && r.cards) || []; }

  root.SlabVisitor = { start, on: () => on, model, viewIndex, bindIndex, market, stamp, card, price, viewCard, search };
})(typeof window !== 'undefined' ? window : globalThis);
