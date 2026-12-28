// Owner-only screens in the Tools drawer: price curves, mispriced cards and the scorecard (#insights).
// They draw finished results from the owner's private store (SlabData.insights). Nothing is calculated here, and no pricing
// method belongs in this file: it is public. `H` is the set of helpers index.html passes in.
(function (root) {
  'use strict';
  const S = { tab: 'ratios', side: 'cheap', key: null, view: 'grade', pick: {}, sel: null, q: '', all: false };
  const got = new Map(); // `${kind}|${key}` → result, or 'loading'
  const TABS = [['ratios', 'Ratios'], ['curve', 'Curves'], ['mispriced', 'Mispriced'], ['scorecard', 'Score']];
  const MIN_SCORED = 30;

  let wasOn = null;
  function load(H, kind, key = '') {
    const now = root.SlabData.privateOn(); if (now !== wasOn) { got.clear(); wasOn = now; } // signed in or out since last time
    const id = kind + '|' + key, r = got.get(id); if (r) return r === 'loading' ? null : r;
    got.set(id, 'loading');
    root.SlabData.insights(kind, key).then(x => { got.set(id, x || { error: 'unreachable' }); H.refresh(); });
    return null;
  }
  const whole = (v) => (v >= 0 ? '+' : '−') + Math.abs(v * 100).toFixed(0) + '%';
  const err = (v) => (v * 100).toFixed(1) + '%';
  const plural = (n, w) => `${n.toLocaleString('en-US')} ${w}${n === 1 ? '' : 's'}`;
  const localDay = (iso) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const box = (t, p, extra = '') => `<div class="sec"><div class="setup"><b>${t}</b>${p ? `<p class="note">${p}</p>` : ''}${extra}</div></div>`;

  // What to show instead of a screen: signed out, unreachable, still loading, or not enough sales. '' = the result is usable.
  function gate(r, st) {
    if (r && r.error === 'off') return box('Sold prices aren’t live yet.', '', '<button class="link" data-owner style="padding:12px 0;margin:0">Owner sign-in</button>');
    if (r && r.error) return box('Couldn’t load this', r.error === 'wrong token' ? 'Your private store did not accept the saved token. Sign in again.' : 'Your private store did not answer.', r.error === 'wrong token' ? '<button class="link" data-owner style="padding:12px 0;margin:0">Owner sign-in</button>' : '<button class="link" data-in-retry>Try again</button>');
    if (!r || !st) return '<div class="empty" role="status">Loading…</div>';
    if (st.error) return gate(st, st);
    if (r.data) return '';
    const d = st.data;
    if (d && !d.ready) return box('Not enough sales yet', `This needs at least ${d.needSales.toLocaleString('en-US')} usable sales over ${d.needWeeks} weeks. So far there ${d.sales === 1 ? 'is' : 'are'} ${plural(d.sales, 'sale')} over ${plural(d.weeks, 'week')}. It updates every day.`);
    return box('Nothing here yet', 'The first results appear after the next morning update, once your private store has enough sales.');
  }

  // ---------- ratios: each row says how many sales it rests on, and has no number until that is enough
  const times = (v) => (v >= 10 ? v.toFixed(0) : v >= 2 ? v.toFixed(1) : v.toFixed(2)) + 'x', version = (k) => k.replace(/^\/1(?=$| )/, '1/1');
  function ratioRow(H, x, unit, name = version, more = '') {
    const why = x.sales ? `${plural(x.sales, 'sale')}, ${plural(x.groups, unit)} with both` : `No ${unit} sold in both yet`;
    return `<div class="row"><span><span class="t" style="white-space:normal">${H.esc(name(x.a))} vs ${H.esc(name(x.b))}</span><span class="s">${why}</span>${more}</span><span class="r">${x.ok ? `${times(x.ratio)}<small>${times(x.lo)} to ${times(x.hi)}</small>` : '<span class="muted" style="font-weight:500">Not enough yet</span>'}</span></div>`;
  }
  function viewRatios(H) {
    const r = load(H, 'ratios'), stop = gate(r, { data: { ready: false, sales: 0, weeks: 0, needSales: 100, needWeeks: 1 } }); if (r && !r.error && !r.data) return box('No ratios yet', 'They appear after the next pricing run, once your private store has at least 100 usable sales.'); if (stop) return stop;
    const d = r.data, sec = (t, list, unit, note, name, more) => { const ok = list.filter(x => x.ok), rest = list.filter(x => !x.ok), key = t; return `<div class="sec"><div class="sec-h"><h2>${t}</h2><span class="more">${ok.length} of ${list.length} ready</span></div><p class="note" style="margin-top:0">${note}</p>${ok.map(x => ratioRow(H, x, unit, name, more && more(x))).join('')}${(S.all ? rest : rest.slice(0, 4)).map(x => ratioRow(H, x, unit, name)).join('') || (ok.length ? '' : '<p class="note">No sales to compare yet.</p>')}${!S.all && rest.length > 4 ? `<button class="link" data-in-all style="padding:12px 0" aria-label="Show all ${key.toLowerCase()}">Show all ${list.length}</button>` : ''}</div>`; };
    return `<div class="sec" style="padding-top:8px"><p class="note" style="margin:0">From ${plural(d.sales, 'real sale')} of ${plural(d.players, 'player')} over ${plural(d.weeks, 'week')}, updated ${localDay(r.updatedAt)}. A ratio shows once there are at least ${d.need.sales} sales on each side from ${d.need.groups} or more cards or players with both, and the sales agree closely enough.</p></div>
      ${sec('Grades', d.grades, 'card', 'Inside the same card, so only the grade differs.')}
      ${sec('Print runs', d.runs, 'player', 'Same player and product. Autographs are compared only with autographs.')}
      ${sec('Products', d.products, 'player', 'Same player, year and grade. The main number compares base cards. Products with few sales lean on their family, such as Topps Chrome.', (k) => k, (x) => { const old = x.history && x.history.length > 1 ? x.history[x.history.length - 1] : null; return (x.at5 ? `<span class="s">Estimated at /5: ${times(x.at5)}</span>` : '') + (old ? `<span class="s">${old.q * 3} months ago: ${times(old.ratio)}</span>` : ''); })}`;
  }

  // ---------- price curves
  const label = (p) => S.view === 'grade' ? p.gk : p.parallel;
  const groupOf = (p) => S.view === 'grade' ? p.parallel : p.gk;
  function groups(c) {
    const m = new Map(); for (const p of c.points) { const g = groupOf(p); if (!m.has(g)) m.set(g, []); m.get(g).push(p); }
    return [...m].filter(([, a]) => a.length >= 2).sort((a, b) => b[1].length - a[1].length || b[1].reduce((x, p) => x + p.n, 0) - a[1].reduce((x, p) => x + p.n, 0));
  }
  const short = (p) => S.view === 'grade' ? p.gk : p.parallel.length <= 9 ? p.parallel : p.run ? (p.auto ? 'Auto ' : '') + '/' + p.run : p.parallel.slice(0, 8) + '…';
  const mark = (p) => p.flag === 'cheap' ? 'var(--up)' : p.flag === 'rich' ? 'var(--down)' : 'var(--ink)';
  function ticks(lo, hi) {
    const all = []; for (let e = Math.floor(Math.log10(lo)); e <= Math.ceil(Math.log10(hi)); e++) for (const k of [1, 2, 5]) all.push(k * 10 ** e);
    let t = all.filter(v => v >= lo && v <= hi); while (t.length > 5) t = t.filter((_, i) => i % 2 === 0); return t;
  }
  function curveChart(H, pts) {
    const W = Math.max(350, pts.length * 54 + 56), HT = 250, L = 46, R = 14, T = 14, B = 30;
    const lo = Math.min(...pts.map(p => Math.min(p.price, p.lo))) / 1.12, hi = Math.max(...pts.map(p => Math.max(p.price, p.hi))) * 1.12;
    const x = (i) => L + 22 + i * (W - L - R - 44) / Math.max(1, pts.length - 1), y = (v) => T + (1 - Math.log(v / lo) / Math.log(hi / lo)) * (HT - T - B);
    const path = (k) => pts.map((p, i) => x(i).toFixed(1) + ',' + y(p[k]).toFixed(1));
    let o = `<div style="overflow-x:auto;scrollbar-width:none"><svg viewBox="0 0 ${W} ${HT}" style="display:block;width:${W > 350 ? W + 'px' : '100%'}" role="group" aria-label="Actual and expected price by ${S.view === 'grade' ? 'grade' : 'version'}. The same numbers are listed below.">`;
    for (const v of ticks(lo, hi)) o += `<line x1="${L}" x2="${W - R}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="var(--line)"/><text x="${L - 7}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="var(--muted)">$${v >= 1e6 ? v / 1e6 + 'M' : v >= 1000 ? v / 1000 + 'K' : v}</text>`;
    o += `<path d="M${path('hi').join('L')}L${path('lo').reverse().join('L')}Z" fill="var(--ink)" opacity="0.07"/><path d="M${path('line').join('L')}" fill="none" stroke="var(--muted)" stroke-width="2" stroke-dasharray="5 4"/>`;
    pts.forEach((p, i) => {
      const on = S.sel === i;
      if (on) o += `<line x1="${x(i)}" x2="${x(i)}" y1="${T}" y2="${HT - B}" stroke="var(--faint)"/>`;
      o += `<circle cx="${x(i).toFixed(1)}" cy="${y(p.price).toFixed(1)}" r="${on ? 7 : 5.5}" fill="${p.thin ? 'var(--bg)' : mark(p)}" stroke="${p.thin ? mark(p) : 'var(--bg)'}" stroke-width="2"/>`;
      o += `<text x="${x(i).toFixed(1)}" y="${HT - 9}" text-anchor="middle" font-size="11" font-weight="${on ? 700 : 400}" fill="var(--${on ? 'ink' : 'muted'})">${H.esc(short(p))}</text>`;
      o += `<rect data-in-pt="${i}" tabindex="0" role="button" aria-label="${H.esc(`${label(p)}: ${H.money(p.price)}, expected ${H.money(p.line)}`)}" x="${(x(i) - 24).toFixed(1)}" y="0" width="48" height="${HT}" fill="transparent" style="cursor:pointer;outline-offset:-2px"/>`;
    });
    return o + '</svg></div>';
  }
  const legend = `<div class="note" style="display:flex;flex-wrap:wrap;gap:4px 16px;margin-top:10px"><span>● Recent price</span><span>○ Only 1 or 2 sales</span><span>┄ Expected from the other cards</span><span>▒ Expected range</span></div>`;
  function viewCurve(H) {
    const st = load(H, 'status'), list = load(H, 'curve-list'), stop = gate(list, st); if (stop) return stop;
    const all = list.data; if (!all.length) return box('No curves yet', 'A curve needs one player and set with recent sales in at least three versions or grades.');
    if (!S.key || !all.some(c => c.key === S.key)) {
      const missing = S.key ? '<div class="sec" style="padding-bottom:0"><p class="note" style="margin:0">That set doesn’t have enough recent sales for a curve yet. These do:</p></div>' : '';
      const words = S.q.toLowerCase().split(/\s+/).filter(Boolean), hit = all.filter(c => words.every(w => `${c.player} ${c.year} ${c.set}`.toLowerCase().includes(w)));
      return `${missing}<div class="sec" style="padding-top:12px"><label class="search"><input id="in-q" type="search" autocomplete="off" placeholder="Player, year or set" aria-label="Find a price curve" value="${H.esc(S.q)}"></label>
        ${hit.slice(0, S.all ? 300 : 30).map(c => `<button class="row" data-in-key="${H.esc(c.key)}"><span><span class="t">${H.esc(c.player)}</span><span class="s">${H.esc(`${c.year} ${c.set}`)}</span></span><span class="r">${c.points} points<small>${plural(c.sales, 'recent sale')}</small></span></button>`).join('') || '<p class="note">No curve matches that.</p>'}
        ${!S.all && hit.length > 30 ? `<button class="link" data-in-all style="padding:12px 0">Show all ${hit.length}</button>` : ''}</div>`;
    }
    const r = load(H, 'curve', S.key), wait = gate(r, st); if (wait) return wait;
    const c = r.data; let gs = groups(c);
    if (!gs.length) { S.view = S.view === 'grade' ? 'version' : 'grade'; gs = groups(c); }
    const head = `<div class="sec" style="padding:8px 20px 0"><button class="row" data-in-key="" style="padding-top:0"><span><span class="t">${H.esc(c.player)}</span><span class="s">${H.esc(`${c.year} ${c.set}`)}</span></span><span class="r muted">Change ›</span></button>
      <div class="seg" role="group" aria-label="Curve across"><button data-in-view="grade" aria-pressed="${S.view === 'grade'}">By grade</button><button data-in-view="version" aria-pressed="${S.view === 'version'}">By print run</button></div></div>`;
    if (!gs.length) return head + box('Not enough points', 'This set doesn’t have two versions or grades with recent sales to compare.');
    const pick = gs.some(g => g[0] === S.pick[S.view]) ? S.pick[S.view] : gs[0][0], pts = gs.find(g => g[0] === pick)[1].slice().sort((a, b) => a.line - b.line);
    if (S.sel == null || S.sel >= pts.length) S.sel = Math.max(0, pts.findIndex(p => p.flag));
    const p = pts[S.sel], word = p.flag === 'cheap' ? 'Cheap' : p.flag === 'rich' ? 'Expensive' : p.thin ? 'Too few sales to call' : 'In its normal range';
    return `${head}<div class="sec" style="padding-top:8px"><div class="chips" role="group" aria-label="${S.view === 'grade' ? 'Version' : 'Grade'}">${gs.map(g => `<button data-in-pick="${H.esc(g[0])}" aria-pressed="${g[0] === pick}">${H.esc(g[0])}</button>`).join('')}</div>
      <div style="padding:16px 0 8px" aria-live="polite"><div class="note" style="margin:0">${H.esc(label(p))} · ${plural(p.n, 'recent sale')}, last ${H.fmtDate(p.last)}</div><div style="font-size:30px;font-weight:700;letter-spacing:-0.02em">${H.money(p.price)}</div>
      <div style="font-size:14px;font-weight:600"><span class="${p.flag === 'cheap' ? 'up' : p.flag === 'rich' ? 'down' : ''}">${word}</span> <span class="muted">· ${p.flag && p.normal ? `${whole(p.price / p.normal - 1)} from its normal ${H.money(p.normal)}` : `${whole(p.gap)} from ${H.money(p.line)} expected`}</span></div></div>
      ${curveChart(H, pts)}${legend}</div>
      <div class="sec"><div class="sec-h"><h2>Every point</h2><span class="more">vs expected</span></div>
      ${pts.map((x, i) => `<button class="row" data-in-pt="${i}"><span><span class="t">${H.esc(label(x))}</span><span class="s">Expected ${H.money(x.lo)} to ${H.money(x.hi)}</span></span><span class="r">${H.money(x.price)}<small>${x.flag ? (x.flag === 'cheap' ? 'Cheap ' : 'Expensive ') : ''}${whole(x.gap)}</small></span></button>`).join('')}
      <button class="btn block" style="margin-top:14px" data-card="${H.cardData({ ...c, ...p }, p.gk)}">Sales and value for ${H.esc(p.gk)} ${H.esc(p.parallel)}</button>
      <p class="note">Expected prices come from this player’s other cards in the set. “Cheap” and “expensive” compare a card with its own usual spot.</p></div>`;
  }

  // ---------- mispriced
  const CONF = { high: 'High confidence', medium: 'Medium confidence', low: 'Low confidence' };
  const curveKey = (i) => `${i.player}|${i.year} ${i.set}`;
  function checkBox(k) {
    if (!k) return '';
    const line = (o, w) => o.n >= 10 ? `<div><span>${w}</span><span>${whole(o.move)} <span class="muted" style="font-weight:500">(${plural(o.n, 'card')})</span></span></div>` : '';
    const rows = line(k.cheap, 'Flagged cheap') + line(k.rich, 'Flagged expensive') + line(k.rest, 'Not flagged');
    // Flags have to beat the unflagged cards by a clear margin on 30+ cards before we call them useful.
    const beat = (o, sign) => o.n >= 30 && k.rest.n >= 30 && sign * (o.move - k.rest.move) >= 0.03;
    const verdict = beat(k.cheap, 1) || beat(k.rich, -1) ? '' : '<b>Not proven yet.</b> There are too few past flags, or flagged cards haven’t clearly moved more than the others. Treat this list as leads to check. ';
    return `<div class="sec"><div class="sec-h"><h2>Did past flags work?</h2></div>${k.cheap.n >= 10 || k.rich.n >= 10 ? `<div class="kv one">${rows}</div><p class="note">${verdict}Typical moves over the next ${k.weeksAhead} weeks, beyond the player’s own trend, before fees.</p>` : '<p class="note">There isn’t enough history yet to test whether past flags came true. Treat this list as leads to check, not as proof.</p>'}</div>`;
  }
  function viewMispriced(H) {
    const st = load(H, 'status'), r = load(H, 'mispriced'), stop = gate(r, st); if (stop) return stop;
    const d = r.data, items = d.items.filter(i => S.side === 'cheap' ? i.gap < 0 : i.gap > 0), show = items.slice(0, S.all ? 200 : 20);
    return `<div class="sec" style="padding-top:8px"><div class="seg" role="group" aria-label="Which side"><button data-in-side="cheap" aria-pressed="${S.side === 'cheap'}">Selling cheap</button><button data-in-side="rich" aria-pressed="${S.side === 'rich'}">Selling high</button></div>
      <p class="note">${plural(d.checked, 'graded card')} checked.</p>
      ${show.map(i => `<button class="row" data-in-item="${d.items.indexOf(i)}"><span><span class="t">${H.esc(i.player)}</span><span class="s">${H.esc(H.cardName(i))} · ${H.nb(i.gk)}</span><span class="s">${CONF[i.conf]} · ${plural(i.sales, 'recent sale')}</span></span><span class="r">${H.money(i.market)}<small><span class="${i.gap < 0 ? 'up' : 'down'}">${whole(i.gap)}</span> vs ${H.money(i.value)}</small></span></button>`).join('') || `<p class="note" style="padding:14px 0">No graded card is selling unusually ${S.side === 'cheap' ? 'cheap' : 'high'} right now.</p>`}
      ${!S.all && items.length > show.length ? `<button class="link" data-in-all style="padding:12px 0">Show all ${items.length}</button>` : ''}</div>
      ${checkBox(d.check)}<div class="sec"><p class="note" style="margin:0">Updated ${localDay(r.updatedAt)}.</p></div>`;
  }
  function itemSheet(H, i) {
    H.openSheet(`<div class="grab"></div><h2>${H.esc(i.player)}</h2><p class="note" style="margin-top:0">${H.esc(H.cardName(i))} · ${H.esc(i.gk)}</p>
      <div class="kv one"><div><span>Selling for lately</span><span>${H.money(i.market)}</span></div><div><span>Its normal price now</span><span>${H.money(i.value)}</span></div><div><span>Normal range</span><span>${H.money(i.lo)} to ${H.money(i.hi)}</span></div>
      ${i.history ? `<div><span>Its usual spot vs the curve</span><span>${whole(i.usual)}</span></div>` : ''}<div><span>Based on</span><span>${plural(i.sales, 'recent sale')}, last ${H.fmtDate(i.last)}</span></div><div><span>Compared with</span><span>${plural(i.comps, 'other card')}, ${plural(i.compSales, 'sale')}</span></div><div><span>Confidence</span><span>${CONF[i.conf].split(' ')[0]}</span></div></div>
      <p class="note">${i.history ? 'Its usual spot is already counted, so this is a change from normal.' : 'There is no earlier history for this card, so it may always sell this far from the curve.'} Check the actual sales before acting: a misread title can look like a bargain.</p>
      <button class="btn block" data-go-card>See its sales and value</button><button class="link" data-go-curve style="display:block;margin:14px auto 0">See the price curve</button>`, () => {
      const s = document.querySelector('#sheet');
      s.querySelector('[data-go-card]').onclick = () => { H.closeSheet(); H.openCard(i, i.gk); };
      s.querySelector('[data-go-curve]').onclick = () => { H.closeSheet(); Object.assign(S, { tab: 'curve', key: curveKey(i), view: 'grade', sel: null }); S.pick.grade = i.parallel; H.refresh(true); };
    });
  }

  // ---------- scorecard
  function errorChart(H, days) {
    const W = 350, HT = 150, L = 38, B = 22, T = 8, max = Math.max(...days.map(d => d.error)) * 1.15 || 0.1, bw = Math.min(28, (W - L) / days.length);
    const y = (v) => T + (1 - v / max) * (HT - T - B), step = max > 0.6 ? 0.25 : max > 0.25 ? 0.1 : 0.05;
    let o = `<svg viewBox="0 0 ${W} ${HT}" style="display:block;width:100%" role="img" aria-label="Typical miss for each day of sales">`;
    for (let v = 0; v <= max; v += step) o += `<line x1="${L}" x2="${W}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end" font-size="11" fill="var(--muted)">${Math.round(v * 100)}%</text>`;
    days.forEach((d, i) => { const h = y(0) - y(d.error); o += `<path d="M${L + i * bw + 1},${y(0)}v${-Math.max(0, h - 3)}q0,-3 3,-3h${bw - 8}q3,0 3,3v${Math.max(0, h - 3)}z" fill="var(--ink)"><title>${H.esc(`${H.fmtDate(d.date)}: ${err(d.error)} on ${plural(d.n, 'sale')}`)}</title></path>`; });
    return o + `<text x="${L}" y="${HT - 5}" font-size="11" fill="var(--muted)">${H.fmtDate(days[0].date).replace(/, \d+$/, '')}</text><text x="${Math.max(L + days.length * bw, L + 110)}" y="${HT - 5}" text-anchor="end" font-size="11" fill="var(--muted)">${H.fmtDate(days[days.length - 1].date).replace(/, \d+$/, '')}</text></svg>`;
  }
  // Replay of the past: values given with only the sales known on earlier dates, scored against what the cards sold for later.
  const CUTS = [['ahead', 'Time ahead'], ['comps', 'Earlier sales'], ['grade', 'Grade'], ['sport', 'Sport'], ['price', 'Price'], ['kind', 'Card type']];
  function viewReplay(H) {
    const r = load(H, 'accuracy', 'overtime'), d = r && r.data; if (!d || !d.all || !d.all.enough) return '';
    const p = (v) => `${Math.round(v)}%`, a = d.all, b = a.sold, by = d[S.cut] ? S.cut : 'ahead', V = d.verdicts || {}, last = (V['ours vs last'] || {}).verdict;
    const row = (x) => `<div class="row"><span><span class="t">${H.esc(x.label)}</span><span class="s">${plural(x.sales, 'sale')}, ${plural(x.cards, 'card')}</span></span>${x.enough ? `<span class="r">${p(x.ours)}${x.sold ? `<small>sold before: ${p(x.sold.ours)} vs ${p(x.sold.last)}</small>` : ''}</span>` : '<span class="r muted">Too few</span>'}</div>`;
    return `<div class="hero" style="padding-top:12px"><div class="lbl">Typical miss, replaying the past</div><div class="v">${p(a.ours)}</div><div class="sub"><span class="muted">${plural(a.sales, 'later sale')} of graded cards, up to 12 weeks ahead</span></div></div>
      <div class="sec" style="padding-top:14px">${b ? `<div class="kv one"><div><span>Our miss, cards sold before</span><span>${p(b.ours)}</span></div><div><span>Just using the last sale</span><span>${p(b.last)}</span></div><div><span>Typical of the last 5 sales</span><span>${p(b.recent)}</span></div></div>
      <p class="note">${last === 'better' ? 'Our value has been clearly closer than the last sale.' : last === 'worse' ? 'The last sale has been clearly closer than our value. Check it first when a card has sold before.' : 'For cards sold before, our value and the last sale are about equally close.'}</p>` : ''}</div>
      <div class="sec"><div class="sec-h"><h2>Where values hold up</h2></div><div class="pair"><span class="selbox"><select id="in-cut" aria-label="Compare by">${CUTS.map(([k, n]) => `<option value="${k}"${k === by ? ' selected' : ''}>${n}</option>`).join('')}</select></span></div>
      ${d[by].map(row).join('')}<p class="note">The large number is our typical miss. The small line covers only cards with an earlier sale of the same grade: our miss vs the last sale’s.</p></div>
      ${viewMoves(H, d.moves)}<div class="sec"><p class="note" style="margin:0">On ${plural(d.dates.length, 'past date')} from ${H.fmtDate(d.dates[0])} to ${H.fmtDate(d.dates[d.dates.length - 1])}, we valued each card using only the sales known by then, and scored it against sales made afterward. Tested ${localDay(d.testedAt)}.</p></div>`;
  }
  // Can the next price move be forecast from recent moves and sales volume?
  function viewMoves(H, m) {
    if (!m || !m.enough || !m.test) return '';
    const t = m.test, w = m.span / 7;
    return `<div class="sec"><div class="sec-h"><h2>Can the next move be predicted?</h2></div><p style="margin:0 0 6px">${t.better ? 'A little, so far.' : 'Not so far.'}</p><p class="note" style="margin-top:0">We tried to forecast each card’s move over ${w} weeks from its player’s other cards, its sport, sales volume and its own last move.</p>
      <div class="kv one"><div><span>Typical miss of the forecast</span><span>${t.miss.toFixed(1)}%</span></div><div><span>Assuming no change</span><span>${t.noChange.toFixed(1)}%</span></div></div>
      <p class="note">Tested on ${plural(t.sales, 'later move')} across ${plural(m.players, 'player')}, graded cards only. ${t.better ? 'Treat it as a lean, not a promise.' : 'Don’t buy or sell just because a card has been rising or falling.'}</p></div>`;
  }
  const viewScore = (H) => viewReplay(H) + viewLive(H);
  function viewLive(H) {
    const st = load(H, 'status'), r = load(H, 'scorecard'), stop = gate(r, st); if (stop) return stop;
    const d = r.data, s = d.summary, how = `<div class="sec"><div class="sec-h"><h2>How it’s kept honest</h2></div><p class="note">Every day the store saves the app’s value for ${d.valuing ? plural(d.valuing, 'card and grade').replace(/grades$/, 'grade') : 'each card'}, with its own timestamp, and nothing in the app can change it afterward. A sale is scored only against a value saved on an earlier day. Every scored sale counts, good or bad.${d.unpriced ? ` ${plural(d.unpriced, 'sale')} had no saved value and couldn’t be scored.` : ''}</p></div>`;
    if (!d.method) return box('Keeping score', 'The score is being worked out again for the method the app uses now. It updates with the next daily run.') + how; // saved before the new method was scored
    if (!s || s.n < MIN_SCORED) return box('Keeping score', `${d.started ? `Values have been saved since ${localDay(d.started)}. ` : ''}${s ? plural(s.n, 'sale') + (s.n === 1 ? ' has' : ' have') : 'No sales have'} come in after a saved value so far. The score shows once there are ${MIN_SCORED}, so a few lucky or unlucky sales don’t set it.`) + how;
    const enough = (x) => x && x.n >= MIN_SCORED ? x : null, l = enough(s.last), f = enough(s.first), raw = enough(d.raw), days = d.days.filter(x => x.n >= 5).slice(-30), gap = l && l.last - l.ours, kv = (a, b) => `<div><span>${a}</span><span>${b}</span></div>`;
    return `<div class="hero" style="padding-top:12px"><div class="lbl">Live score, graded cards</div><div class="v">${err(s.error)}</div><div class="sub"><span class="muted">Typical miss on ${plural(s.n, 'sale')} made after we saved a value</span></div></div>
      <div class="sec" style="padding-top:14px"><div class="kv one">${l ? kv('Our miss, cards sold before', err(l.ours)) + kv('Just using the last sale', err(l.last)) : ''}${f ? kv('The app’s first method', err(f.first)) : ''}${s.ranged >= MIN_SCORED ? kv('Landed inside our 80% range', (s.inRange * 100).toFixed(0) + '%') : ''}${kv('Sales vs our value', whole(s.bias) + ' typical')}${raw ? kv('Raw cards, scored apart', err(raw.error)) : ''}</div>
      ${l ? `<p class="note">${Math.abs(gap) < 0.01 ? 'So far our value is about as close as the last sale adjusted for the market.' : gap > 0 ? 'So far our value has been closer than the last sale adjusted for the market.' : 'So far the last sale adjusted for the market has been closer than our value.'}</p>` : ''}</div>
      ${days.length >= 3 ? `<div class="sec"><div class="sec-h"><h2>Typical miss by day</h2><span class="more">lower is better</span></div>${errorChart(H, days)}</div>` : ''}
      <div class="sec"><div class="sec-h"><h2>Latest scored sales</h2></div>${d.examples.slice(0, S.all ? 60 : 12).map(x => `<button class="row" data-card="${H.cardData(x, x.gk)}"><span><span class="t">${H.esc(x.player)}</span><span class="s">${H.esc(H.cardName(x))} · ${H.nb(x.gk)}</span><span class="s">Valued ${H.money(x.value)} on ${H.fmtDate(x.valued)}</span></span><span class="r">${H.money(x.price)}<small>${whole(x.price / x.value - 1)}</small></span></button>`).join('')}${!S.all && d.examples.length > 12 ? '<button class="link" data-in-all style="padding:12px 0">Show more</button>' : ''}</div>${how}`;
  }

  // ---------- selling guide (its own entry in the Tools drawer)
  const FORMAT = { auction: 'Auction', 'best-offer': 'Accepted offer', fixed: 'Fixed price' };
  const name = (k) => FORMAT[k] || k;
  // One comparison: the size when it is clear, otherwise plainly that it isn't.
  function versus(H, c) {
    const what = `${H.esc(name(c.a))} vs ${H.esc(FORMAT[c.b] ? FORMAT[c.b].toLowerCase() : c.b)}`;
    if (!c.enough) return `<div class="row"><span><span class="t">${what}</span><span class="s" style="white-space:normal">${plural(c.cards, 'card')} sold both ways, needs 15</span></span><span class="r muted">Too few</span></div>`;
    return `<div class="row"><span><span class="t">${what}</span><span class="s" style="white-space:normal">${plural(c.cards, 'card')} sold both ways, ${plural(c.sales, 'sale')}</span></span><span class="r"><span class="${c.clear ? (c.diff > 0 ? 'up' : 'down') : ''}">${c.clear ? whole(c.diff) : 'No clear gap'}</span><small>${whole(c.lo)} to ${whole(c.hi)}</small></span></div>`;
  }
  function viewSelling(H) {
    const st = load(H, 'status'), r = load(H, 'selling'), stop = gate(r, st), title = 'Selling guide'; if (stop) return { title, body: stop };
    const d = r.data, f = d.formats[0], b = d.bounce, bands = d.bands.filter(x => x.formats.some(y => y.enough));
    const lead = !f.enough ? 'Not enough cards sold both ways yet' : !f.clear ? 'Auction or fixed price: no clear winner' : f.diff < 0 ? 'Fixed price has brought more' : 'Auctions have brought more';
    return { title, body: `<div class="hero" style="padding-top:12px"><div class="v" style="font-size:28px;line-height:1.15">${lead}</div><p class="note" style="font-size:15px">${f.enough && f.clear ? `The same card and grade sold for about ${Math.abs(f.diff * 100).toFixed(0)}% ${f.diff < 0 ? 'less' : 'more'} at auction.` : 'Compared on the same graded card over the past year. Raw cards are left out because their prices mostly reflect condition.'}</p></div>
      <div class="sec" style="padding-top:14px"><div class="sec-h"><h2>How it was sold</h2></div>${d.formats.map(c => versus(H, c)).join('')}
      <p class="note">We only see listings that sold. A fixed price that nobody paid never shows up, so fixed prices look a little better here than they are.</p></div>
      ${bands.length ? `<div class="sec"><div class="sec-h"><h2>By price</h2></div>${bands.map(x => `<h3>${H.esc(x.label)}</h3>${x.formats.filter(c => c.enough).map(c => versus(H, c)).join('')}`).join('')}</div>` : ''}
      ${d.markets.length ? `<div class="sec"><div class="sec-h"><h2>Where it was sold</h2></div>${d.markets.map(c => versus(H, c)).join('')}<p class="note">Before fees.</p></div>` : ''}
      ${b.enough ? `<div class="sec"><div class="sec-h"><h2>What patience is worth</h2></div><div class="kv one"><div><span>Cheapest quarter of sales</span><span>${whole(b.low)} or lower</span></div><div><span>Dearest quarter of sales</span><span>${whole(b.high)} or higher</span></div></div><p class="note">Against the typical price of the same card and grade in the same 3 months. One in four buyers paid at least that much less. ${plural(b.cards, 'group')} of 5 or more sales.</p></div>` : ''}
      <div class="sec"><p class="note" style="margin:0">Updated ${localDay(r.updatedAt)}.</p></div>` };
  }

  root.SlabInsights = {
    viewSelling,
    /** '#curve/<encoded "player|year set">' opens that curve. Returns true when the address was one of these. */
    openRoute() {
      const m = location.hash.match(/^#curve\/(.+)$/); if (!m) return false;
      let k; try { k = decodeURIComponent(m[1]); } catch { return false; }
      Object.assign(S, { tab: 'curve', key: k, sel: null, pick: {} }); history.replaceState(null, '', '#insights'); return true;
    },
    curveHash: (c) => '#curve/' + encodeURIComponent(curveKey(c)),
    reset() { got.clear(); },
    view(H) { return { title: 'Ratios & accuracy', body: `<div class="sec" style="padding:4px 20px 0"><div class="seg" role="group" aria-label="Screen">${TABS.map(([k, n]) => `<button data-in-tab="${k}" aria-pressed="${S.tab === k}">${n}</button>`).join('')}</div></div>${{ ratios: viewRatios, curve: viewCurve, mispriced: viewMispriced, scorecard: viewScore }[S.tab](H)}` }; },
    bind(H, el) {
      const on = (a, f) => el.querySelectorAll(`[data-in-${a}]`).forEach(b => { b.onclick = () => f(b.getAttribute('data-in-' + a)); if (b.tagName === 'rect') b.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); b.onclick(); } }; });
      on('tab', v => { S.tab = v; S.all = false; H.refresh(true); }); on('side', v => { S.side = v; S.all = false; H.refresh(); });
      on('key', v => { S.key = v || null; S.sel = null; S.pick = {}; S.all = false; H.refresh(true); }); on('view', v => { S.view = v; S.sel = null; H.refresh(); });
      on('pick', v => { S.pick[S.view] = v; S.sel = null; H.refresh(); }); on('pt', v => { S.sel = +v; H.refresh(); });
      on('all', () => { S.all = true; H.refresh(); }); on('retry', () => { got.clear(); H.refresh(); });
      on('item', v => { const r = got.get('mispriced|'); if (r && r.data) itemSheet(H, r.data.items[+v]); });
      const cut = el.querySelector('#in-cut'); if (cut) cut.onchange = () => { S.cut = cut.value; H.refresh(); };
      const q = el.querySelector('#in-q'); if (q) q.oninput = () => { S.q = q.value; H.refresh(); const n = document.querySelector('#in-q'); if (n) { n.focus(); n.setSelectionRange(S.q.length, S.q.length); } };
    },
  };
})(typeof window !== 'undefined' ? window : globalThis);
