// Market, sport and player indexes built from named cards, and the page that shows what each one is made of (#index).
// The card lists are in indexes.json. The numbers are finished results from the owner's private store (SlabData.insights('index')):
// nothing is calculated here, and no index method belongs in this file, because it is public. `H` is the set of helpers index.html passes in.
(function (root) {
  'use strict';
  const S = { sport: 'Market', player: null, make: 'Market' };
  const got = new Map(); // key → result, or 'loading'
  let wasOn = null;
  const RANGES = ['1M', '3M', '6M', 'All'], WEEKS = { '1M': 4, '3M': 13, '6M': 26, All: 1e9 };
  try { Object.assign(S, JSON.parse(localStorage.getItem('slab-cardix') || '{}')); } catch { /* first visit */ }
  const keep = () => { try { localStorage.setItem('slab-cardix', JSON.stringify({ sport: S.sport, player: S.player })); } catch { /* private window */ } };

  // One index's data, or null while it loads or when there is none. The screen is drawn again when it arrives.
  function get(H, name) {
    const now = root.SlabData.privateOn(); if (now !== wasOn) { got.clear(); wasOn = now; }
    const key = name === 'Market' ? 'market' : 'sport:' + name, r = got.get(key); if (r) return r === 'loading' ? null : r.data || null;
    got.set(key, 'loading'); root.SlabData.insights('index', key).then(x => { got.set(key, x || {}); H.refresh(); });
    return null;
  }
  const loading = (name) => got.get(name === 'Market' ? 'market' : 'sport:' + name) === 'loading';
  const sportsIn = (H) => Object.keys((H.lineup() || {}).sports || {});
  const listed = (H, sport) => ((H.lineup() || {}).sports || {})[sport] || [];
  const plural = (n, w) => `${n.toLocaleString('en-US')} ${w}${n === 1 ? '' : 's'}`;
  const share = (w) => (w * 100).toFixed(w < 0.0995 ? 1 : 0) + '%';
  const range = (H) => RANGES.includes(H.state.cixRange) ? H.state.cixRange : (H.state.cixRange = '3M');
  /** The change over the range asked for; a newer index falls back to its whole life. */
  const move = (change, k) => !change ? NaN : k in change ? change[k] : change.All;
  const startOf = (level) => level.findIndex(v => v != null);
  function points(H, dates, level, k) {
    const first = startOf(level), from = Math.max(first, level.length - 1 - WEEKS[k]), out = [];
    for (let w = from; w < level.length; w++) out.push({ x: w, y: level[w], label: 'Week to ' + H.fmtDate(dates[w]) });
    return out;
  }
  const since = (H, dates, level, k) => { const first = startOf(level), from = level.length - 1 - WEEKS[k]; return from >= first ? H.rangeTxt(k) : 'Since ' + H.fmtDate(dates[first]); };
  const small = (level) => { const v = level.filter(x => x != null).slice(-14); return v.length > 1 ? v : null; };

  function hero(H, id, { head, dates, level, change, ref }) {
    const k = range(H), pts = points(H, dates, level, k), f = pts[0], l = pts[pts.length - 1], ch = move(change, k);
    const line = ref && ref.level[f.x] != null ? pts.map(p => f.y * ref.level[p.x] / ref.level[f.x]) : null;
    return `<div class="${H.trendOf(l.y, f.y)}"><div class="hero">${head}<div class="v" id="${id}-v" style="margin-top:12px">${H.idxNum(l.y)}</div>
      <div class="sub" id="${id}-s"><span class="${H.cls(ch)}">${H.pct(ch, 1)}</span> <span class="muted">${H.esc(since(H, dates, level, k))}${line ? ` · ${H.esc(ref.name)} ${H.pct(line[line.length - 1] / f.y - 1, 1)}` : ''}</span></div></div>
      ${H.lineChart(id, pts, { fmt: H.idxNum, ref: line, sub: (p, f0) => `<span class="${H.cls(p.y - f0.y)}">${H.pct(p.y / f0.y - 1, 1)}</span> <span class="muted">${H.esc(p.label)}</span>`, label: 'Index over time' })}
      ${H.ranges('cixRange', RANGES)}</div>`;
  }
  const makeLink = (H, name, sub) => `<div class="sec" style="padding-top:14px"><a class="row" href="#index" data-push data-make="${H.esc(name)}" style="border-bottom:0;padding:8px 0"><span><span class="t">What this index is made of</span><span class="s">${H.esc(sub)}</span></span><span class="r muted">›</span></a></div>`;
  const sizeOf = (c) => `${plural(c.cards, 'card')} · ${plural(c.players, 'player')}`;
  // Before an index has enough sales: how far along it is. Its card list is already open to look at.
  function waiting(H, name, d) {
    const list = name === 'Market' ? sportsIn(H).flatMap(s => listed(H, s)) : listed(H, name), cards = list.reduce((a, p) => a + p.cards.reduce((b, c) => b + c.grades.length, 0), 0);
    return `<div class="v muted" style="margin-top:12px">–</div><div class="sub muted">${loading(name) ? 'Loading…' : d ? `Collecting sales · ${d.counts.cards} of ${d.counts.ofCards} cards ready` : `Collecting sales for ${plural(cards, 'card')}`}</div>`;
  }

  // ---------- Home
  const change3 = (d) => move(d.change, '3M');
  /** The market index as the main number and chart of Home, or '' without data. */
  function homeHero(H) {
    const d = get(H, 'Market'); if (!d || !d.level) return '';
    return hero(H, 'hc', { head: `<div class="lbl">Slab Index Market ${H.infoBtn('pindex')}</div>`, dates: d.dates, level: d.level, change: d.change }) + sportTiles(H, d);
  }
  /** The market index as one block of Home, under a collection. '' without data. */
  function homeCard(H) {
    const d = get(H, 'Market'); if (!d || !d.level) return '';
    const ch = change3(d), v = small(d.level);
    return `<div class="sec"><div class="sec-h"><h2>Card market</h2><span class="more">${H.esc(since(H, d.dates, d.level, '3M'))}</span></div>
      <a class="row sp" href="#index" data-push data-make="Market"><span><span class="t">Slab Index Market</span><span class="s">${sizeOf(d.counts)}</span></span>${H.spark(v)}<span class="r">${H.idxNum(d.level[d.level.length - 1])}<small class="${H.cls(ch)}">${H.pct(ch, 1)}</small></span></a></div>${sportTiles(H, d, true)}`;
  }
  function sportTiles(H, d, bare) {
    const on = d.sports.filter(s => s.level); if (!on.length) return '';
    return `<div class="sec"${bare ? ' style="padding-top:4px"' : ''}><div class="hs">${on.map(s => `<button class="tile" data-ixsport="${H.esc(s.name)}"><span class="k">${H.esc(s.name)}</span><span class="v">${Math.round(s.level[s.level.length - 1]).toLocaleString('en-US')}</span><span class="c ${H.cls(change3(s))}">${H.pct(change3(s), 1)} 3M</span></button>`).join('')}</div></div>`;
  }

  // ---------- Indexes tab: Sports and Players
  function view(H, kind) {
    if (!H.lineup()) return '<div class="empty" role="status">Loading…</div>';
    return kind === 'player' ? viewPlayer(H) : viewSport(H);
  }
  function viewSport(H) {
    const names = ['Market', ...sportsIn(H)]; if (!names.includes(S.sport)) S.sport = 'Market';
    const name = S.sport, k = range(H), d = get(H, name), M = get(H, 'Market');
    const head = `<div class="pair"><span class="selbox"><select id="cix-sport" aria-label="Index">${names.map(n => `<option value="${H.esc(n)}" ${n === name ? 'selected' : ''}>${n === 'Market' ? 'Whole market' : H.esc(n === 'Basketball' ? 'Basketball (NBA)' : n)}</option>`).join('')}</select></span>${H.infoBtn('pindex')}</div>`;
    const count = d ? sizeOf(d.counts) : '';
    let o = d && d.level ? hero(H, 'ix', { head, dates: d.dates, level: d.level, change: d.change, ref: name !== 'Market' && M && M.level ? { name: 'Market', level: M.level } : null }) + makeLink(H, name, count)
      : `<div class="hero">${head}${waiting(H, name, d)}</div>${makeLink(H, name, count || plural(name === 'Market' ? sportsIn(H).length : listed(H, name).length, name === 'Market' ? 'sport' : 'player'))}`;
    if (name === 'Market') {
      const rows = sportsIn(H).map(n => (M && M.sports.find(s => s.name === n)) || { name: n });
      o += `<div class="sec"><div class="sec-h"><h2>Sports</h2></div>${rows.map(s => `<button class="row sp" data-ixsport="${H.esc(s.name)}"><span><span class="t">${H.esc(s.name)}</span><span class="s">${s.level ? `${share(s.weight || 0)} of the market` : 'Collecting sales'}</span></span>${s.level ? H.spark(small(s.level)) : '<span></span>'}${s.level ? H.pill(H.pct(move(s.change, k), 1), move(s.change, k)) : '<span class="r muted">–</span>'}</button>`).join('')}</div>`;
    } else {
      const list = d ? d.players : listed(H, name).map(p => ({ player: p.player }));
      o += `<div class="sec"><div class="sec-h"><h2>Players</h2></div>${list.map(p => playerRow(H, p, k)).join('')}</div>`;
    }
    return o;
  }
  const playerRow = (H, p, k) => `<button class="row sp" data-ixplayer="${H.esc(p.player)}"><span><span class="t">${H.esc(p.player)}</span><span class="s">${p.live ? (p.weight ? share(p.weight) + ' of the index' : plural(p.cards.filter(c => c.live).length, 'card')) : 'Collecting sales'}</span></span>${p.live ? H.spark(small(p.level)) : '<span></span>'}${p.live ? H.pill(H.pct(move(p.change, k), 1), move(p.change, k)) : '<span class="r muted">–</span>'}</button>`;
  function viewPlayer(H) {
    const all = sportsIn(H), sportOfP = (n) => all.find(s => listed(H, s).some(p => p.player === n));
    if (!sportOfP(S.player)) S.player = listed(H, all[0])[0].player;
    const sport = sportOfP(S.player), d = get(H, sport), p = d && d.players.find(x => x.player === S.player), k = range(H);
    const head = `<div class="pair"><span class="selbox"><select id="cix-player" aria-label="Player">${all.map(s => `<optgroup label="${H.esc(s)}">${listed(H, s).map(x => x.player).sort((a, b) => a.localeCompare(b)).map(n => `<option ${n === S.player ? 'selected' : ''}>${H.esc(n)}</option>`).join('')}</optgroup>`).join('')}</select></span>${H.infoBtn('pindex')}</div>`;
    const base = listed(H, sport).find(x => x.player === S.player);
    if (!p) return `<div class="hero">${head}<div class="v muted" style="margin-top:12px">–</div><div class="sub muted">${loading(sport) ? 'Loading…' : 'Collecting sales'}</div></div><div class="sec"><div class="sec-h"><h2>Cards</h2></div>${plainCards(H, base)}</div>`;
    const top = p.live ? hero(H, 'ix', { head, dates: d.dates, level: p.level, change: p.change, ref: d.level ? { name: sport, level: d.level } : null })
      : `<div class="hero">${head}<div class="v muted" style="margin-top:12px">–</div><div class="sub muted">Collecting sales · ${plural(p.sales, 'sale')} so far</div></div>`;
    return `${top}<div class="sec"><div class="sec-h"><h2>Cards in this index</h2><span class="more">${H.esc(H.rangeTxt(k))}</span></div>${cardRows(H, S.player, p, k)}</div>`;
  }
  function bind(H, el) {
    const pick = (id, key) => { const s = el.querySelector(id); if (s) s.onchange = () => { S[key] = s.value; keep(); H.paint(); }; };
    pick('#cix-sport', 'sport'); pick('#cix-player', 'player'); bindLinks(H, el);
  }
  function bindLinks(H, el) {
    el.querySelectorAll('[data-ixsport]').forEach(b => { b.onclick = () => { S.sport = b.dataset.ixsport; keep(); H.open('sport'); }; });
    el.querySelectorAll('[data-ixplayer]').forEach(b => { b.onclick = () => { S.player = b.dataset.ixplayer; keep(); H.open('player'); }; });
    el.querySelectorAll('[data-make]').forEach(b => b.addEventListener('click', () => { S.make = b.dataset.make; if (H.route() === 'index') H.remake(); }));
  }

  // ---------- What an index is made of
  const title = (c) => `${c.year} ${c.set}${c.parallel === 'Base' ? '' : ' ' + c.parallel}`;
  function cardRows(H, player, p, k) {
    const on = p.cards.filter(c => c.live), off = p.cards.filter(c => !c.live);
    const row = (c) => `<button class="row" data-card="${H.cardData({ player, year: c.year, set: c.set, parallel: c.parallel, run: null }, c.grade)}"><span><span class="t">${H.esc(title(c))}</span><span class="s">${H.esc(c.grade)} · ${plural(c.sales, 'sale')}</span></span>${c.live ? `<span class="r">${H.money(c.price)}<small class="${H.cls(move(c.change, k))}">${H.pct(move(c.change, k), 1)}</small></span>` : '<span class="r muted">–</span>'}</button>`;
    return on.map(row).join('') + (off.length ? `<details class="wait"><summary class="link" style="padding:12px 0;cursor:pointer">${on.length ? `${off.length} more collecting sales` : `${plural(off.length, 'card')} collecting sales`}</summary>${off.map(row).join('')}</details>` : '');
  }
  const plainCards = (H, p) => p.cards.map(c => `<div class="row"><span><span class="t">${H.esc(title(c))}</span><span class="s">${H.esc([...c.grades].sort((x, y) => +y.slice(4) - +x.slice(4)).join(', '))}</span></span></div>`).join('');
  function viewMake(H) {
    const names = ['Market', ...sportsIn(H)]; if (!H.lineup()) return { title: 'Index', body: '<div class="empty" role="status">Loading…</div>' };
    if (!names.includes(S.make)) S.make = 'Market';
    const name = S.make, d = get(H, name), k = range(H), head = name === 'Market' ? 'Slab Index Market' : `${name === 'Basketball' ? 'NBA basketball' : name} index`;
    const facts = d ? `<div class="sec" style="padding-top:10px"><div class="kv one"><div><span>Cards</span><span>${d.counts.cards.toLocaleString('en-US')} of ${d.counts.ofCards.toLocaleString('en-US')} ready</span></div><div><span>Players</span><span>${d.counts.players}${d.counts.ofPlayers ? ` of ${d.counts.ofPlayers}` : ''}</span></div>
      ${d.oneOfEach ? `<div><span>One of every card</span><span>${H.money(d.oneOfEach)}</span></div>` : ''}${d.dollars30 ? `<div><span>Sold in the past 4 weeks</span><span>${H.moneyShort(d.dollars30)}</span></div>` : ''}
      ${d.level ? `<div><span>${H.esc(since(H, d.dates, d.level, k))}</span><span class="${H.cls(move(d.change, k))}">${H.pct(move(d.change, k), 1)} <span class="muted" style="font-weight:500">± ${(100 * move(d.error, k)).toFixed(1)}</span></span></div>` : ''}</div></div>` : '';
    if (name === 'Market') {
      const rows = sportsIn(H).map(n => (d && d.sports.find(s => s.name === n)) || { name: n });
      return { title: head, body: facts + `<div class="sec">${rows.map(s => { const list = listed(H, s.name); return `<button class="row" data-make="${H.esc(s.name)}"><span><span class="t">${H.esc(s.name)}</span><span class="s">${s.counts ? sizeOf(s.level ? s.counts : { cards: s.counts.ofCards, players: s.counts.ofPlayers }) : plural(list.length, 'player')}${s.level ? '' : ' · collecting sales'}</span></span><span class="r">${s.level ? share(s.weight || 0) : '–'}${s.level ? `<small class="${H.cls(move(s.added, k))}">${points100(H, move(s.added, k))}</small>` : ''}</span></button>`; }).join('')}</div>${foot(H)}` };
    }
    const players = d ? d.players : null;
    const body = players ? players.map(p => `<div class="sec"><div class="sec-h"><h2>${H.esc(p.player)}</h2><span class="more">${p.live && p.weight ? `${share(p.weight)} of the index` : p.live ? '' : 'Collecting sales'}</span></div>${p.live && p.added && isFinite(move(p.added, k)) ? `<div class="kv one"><div><span>Moved the index</span><span class="${H.cls(move(p.added, k))}">${points100(H, move(p.added, k))}</span></div></div>` : ''}${cardRows(H, p.player, p, k)}</div>`).join('')
      : listed(H, name).map(p => `<div class="sec"><div class="sec-h"><h2>${H.esc(p.player)}</h2></div>${plainCards(H, p)}</div>`).join('');
    return { title: head, body: facts + body + foot(H) };
  }
  const points100 = (H, v) => `${v >= 0 ? '+' : '−'}${Math.abs(v * 100).toFixed(1)} pts`;
  const foot = (H) => `<div class="sec"><a class="link" href="#about" data-about="pindex">How the indexes work ›</a></div>`;
  root.SlabCardIndexes = { homeHero, homeCard, view, bind, bindLinks, viewMake, open: (kind, name) => { S[kind] = name; keep(); } };
})(typeof window !== 'undefined' ? window : globalThis);
