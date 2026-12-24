// Offer check (Tools drawer, #offer): is this asking price good, and what is the most to pay? Plain arithmetic on sold prices the
// app already has: where the price ranks among recent sales of the same card and grade, and what is left after fees on a resale.
(function (root) {
  'use strict';
  const WEEKS = 26, MIN = 5, DAY = 864e5;
  const quantile = (sorted, q) => { const i = (sorted.length - 1) * q, a = Math.floor(i); return sorted[a] + (sorted[Math.min(a + 1, sorted.length - 1)] - sorted[a]) * (i - a); };

  /** M: engine model. it: { player, year, set, parallel, run, gk }. ask in dollars; fee and profit in percent; ship in dollars.
   *  Prices are moved to today with the player's own index before they are ranked. → null when the player has no sales. */
  function check(M, it, { ask = null, fee = 13, ship = 5, profit = 15 } = {}) {
    const v = M.value(it); if (!v || !(v.value > 0)) return null;
    const d = M.d.get(it.player), same = (M.byPlayer.get(it.player) || []).filter(s => s.year === it.year && s.set === it.set && s.parallel === it.parallel && s.gk === it.gk && s.week > M.T - WEEKS);
    const p = same.map(s => s.price * Math.exp(d[M.T] - s.d)).sort((a, b) => a - b), n = p.length, enough = n >= MIN;
    const typical = enough ? quantile(p, 0.5) : v.value, keep = Math.max(0.01, 1 - Math.min(90, Math.max(0, fee)) / 100), cost = Math.max(0, ship);
    const out = { n, enough, value: v.value, lo: v.lo, hi: v.hi, typical, low: enough ? quantile(p, 0.25) : null, high: enough ? quantile(p, 0.75) : null,
      max: Math.max(0, (typical * keep - cost) / (1 + Math.max(0, profit) / 100)), even: Math.max(0, typical * keep - cost), last: same.length ? same.reduce((a, s) => s.t > a.t ? s : a) : null, perMonth: n / Math.min(WEEKS, M.T + 1) * (365.25 / 12 / 7) };
    if (!(ask > 0)) return out;
    const under = p.filter(x => x < ask).length, need = (ask + cost) / keep;
    // With enough sales the price is ranked against them; otherwise only against the range around our value.
    const word = enough ? (ask <= out.low ? 'good' : ask <= out.high ? 'normal' : 'high') : ask < v.lo ? 'good' : ask <= v.hi ? 'normal' : 'high';
    return { ...out, ask, word, under, need, clears: p.filter(x => x >= need).length, left: typical * keep - cost - ask };
  }

  const st = { it: null, ask: '', fee: 13, ship: 5, profit: 15 };
  let loaded = false;
  const save = (H) => H.localSet('slab-offer', { it: st.it, fee: st.fee, ship: st.ship, profit: st.profit });
  function view(H, M) {
    if (!loaded) { Object.assign(st, H.localGet('slab-offer', {}) || {}); loaded = true; }
    const { esc, money } = H, title = 'Offer check';
    if (!st.it) return { title, body: `<div class="empty" style="padding-top:40px"><h2 style="margin:0">Is this a good price?</h2><p class="note" style="max-width:310px">Pick a card and type what the seller wants. You see how that compares with recent sales, and the most you can pay and still make your profit.</p><button class="btn" id="of-pick">Choose a card</button></div>` };
    const it = st.it, ask = parseFloat(String(st.ask).replace(/[^0-9.]/g, '')) || null, r = check(M, it, { ask, fee: +st.fee, ship: +st.ship, profit: +st.profit });
    const head = `<div class="sec" style="padding-top:4px;padding-bottom:6px"><button class="row" id="of-pick" style="padding-top:0"><span><span class="t">${esc(it.player)}</span><span class="s">${esc(H.cardName(it))} · ${esc(it.gk)}</span></span><span class="r muted">Change ›</span></button>
      <label class="f" style="margin-top:12px">Asking price<input id="of-ask" inputmode="decimal" autocomplete="off" placeholder="$0.00" value="${esc(st.ask)}" style="font-size:22px;font-weight:700"></label></div>`;
    if (!r) return { title, body: `${head}<div class="sec"><p class="note">There are no sales of this player yet, so there is nothing to compare the price with.</p></div>` };
    const words = { good: ['Good price', 'up'], normal: ['Normal price', ''], high: ['High price', 'down'] }, basis = r.enough ? 'recent sales of this card and grade' : 'our value';
    const verdict = r.word ? `<div class="hero" style="padding-top:8px"><div class="v ${words[r.word][1]}" style="font-size:32px">${words[r.word][0]}</div><div class="sub"><span class="muted">${r.enough ? (r.under === 0 ? `None of the ${r.n} recent sales went for less` : r.under === r.n ? `All ${r.n} recent sales went for less` : `${r.under} of ${r.n} recent sales went for less`) : `Our value is ${money(r.value)}, likely ${money(r.lo)} to ${money(r.hi)}`}</span></div></div>` : '';
    const few = r.enough ? '' : `<p class="note">${r.n ? `Only ${r.n} sale${r.n === 1 ? '' : 's'} of this card and grade in the last 6 months` : 'No sales of this card and grade in the last 6 months'}, so this uses our value, which comes from the player’s other cards too. Treat it as a rough guide.</p>`;
    const body = `${head}${verdict}<div class="sec" style="padding-top:14px"><div class="sec-h"><h2>The most to pay</h2></div>
      <div style="font-size:30px;font-weight:700;letter-spacing:-0.02em">${money(r.max)}</div><p class="note" style="margin-top:2px">Leaves a ${esc(st.profit)}% profit if it resells at the typical price, after ${esc(st.fee)}% selling fees and ${money(+st.ship)} shipping. Above ${money(r.even)} you would lose money on that sale.</p>${few}
      ${r.enough ? `<div class="kv one"><div><span>Cheapest quarter sold under</span><span>${money(r.low)}</span></div><div><span>Typical price</span><span>${money(r.typical)}</span></div><div><span>Top quarter sold over</span><span>${money(r.high)}</span></div><div><span>Our value</span><span>${money(r.value)}</span></div><div><span>How often it sells</span><span>${r.perMonth >= 1 ? `About ${Math.round(r.perMonth)} a month` : 'Less than once a month'}</span></div></div>` : ''}</div>
      ${ask ? `<div class="sec"><div class="sec-h"><h2>If you pay ${money(ask)}</h2></div><div class="kv one"><div><span>You need to resell for</span><span>${money(r.need)}</span></div>${r.enough ? `<div><span>Recent sales that reached that</span><span>${r.clears} of ${r.n}</span></div>` : ''}<div><span>${r.left >= 0 ? 'Profit' : 'Loss'} at the typical price</span><span class="${r.left >= 0 ? 'up' : 'down'}">${r.left >= 0 ? '+' : '−'}${money(Math.abs(r.left))}</span></div></div></div>` : ''}
      <div class="sec"><h3 style="margin-top:0">Your numbers</h3><div class="form2"><label class="f">Profit you want %<input id="of-profit" type="number" inputmode="decimal" min="0" value="${esc(st.profit)}"></label><label class="f">Selling fees %<input id="of-fee" type="number" inputmode="decimal" min="0" max="90" value="${esc(st.fee)}"></label><label class="f">Shipping you pay $<input id="of-ship" type="number" inputmode="decimal" min="0" value="${esc(st.ship)}"></label></div>
      <button class="btn block" style="margin-top:14px" data-card="${H.cardData(it, it.gk)}">See the sales</button>
      <p class="note">Based on ${basis}, moved to today with the player’s own price trend.${it.gk === 'Raw' ? ' Raw cards vary a lot with condition, so check corners, edges and surface first.' : ''} Fees differ by marketplace, so type yours.</p></div>`;
    return { title, body };
  }
  function bind(H, M, el) {
    const $ = (s) => el.querySelector(s), redraw = () => { save(H); H.refresh(); };
    const pick = $('#of-pick'); if (pick) pick.onclick = () => H.pickCard(M, 'Which card?', (it) => { st.it = { player: it.player, year: it.year, set: it.set, parallel: it.parallel, run: it.run ?? null, gk: it.gk }; st.ask = ''; redraw(); });
    const ask = $('#of-ask'); if (ask) ask.oninput = () => { st.ask = ask.value; H.refresh(); const n = document.querySelector('#of-ask'); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } };
    for (const k of ['profit', 'fee', 'ship']) { const i = $('#of-' + k); if (i) i.onchange = () => { const x = parseFloat(i.value); st[k] = isFinite(x) && x >= 0 ? x : 0; redraw(); }; }
  }
  root.SlabOffer = { check, view, bind };
})(typeof window !== 'undefined' ? window : globalThis);
