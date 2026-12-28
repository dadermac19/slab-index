// Data quality for pulled sales (used by the private store Worker): keep only sales that are really this player's single card at a believable price.
const fold = (t) => { let x = String(t || ''); if (/[^\x00-\x7f]/.test(x)) x = x.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); return x.toLowerCase().replace(/[^a-z0-9/]+/g, ' '); };
// The store reads thousands of rows inside a 10 ms processing limit, so each title is cleaned once and each name is prepared once.
const names = new Map();
const ALIAS = { vinicius: [' vini jr ', ' vini junior '] }; // one-name players' common short forms
function nameOf(player) {
  let n = names.get(player); if (n) return n;
  const parts = fold(player).split(/\s+/).filter(Boolean); if (parts.length > 1 && /^(jr|junior|sr|ii|iii|iv)$/.test(parts[parts.length - 1])) parts.pop(); // "Bobby Witt Jr": titles often drop the Jr
  const last = parts[parts.length - 1] || '';
  // First-name spellings: "CJ" also as "C.J."/"C J", "Ja'Marr" also as "JaMarr" (the apostrophe folds to a space).
  const f = parts.length > 1 ? parts[0] : null, raw = parts.length > 1 ? String(player).split(/\s+/)[0].toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '') : '';
  const firsts = f ? [...new Set([f, raw.replace(/[^a-z0-9]/g, ''), raw.replace(/[^a-z0-9]+/g, ' ').trim(), f.length <= 3 ? f.split('').join(' ') : f])].filter(Boolean).map(x => ' ' + x + ' ') : null;
  n = { last, word: ' ' + last + ' ', alias: ALIAS[last] || null, firsts, initial: f ? new RegExp(' ' + f[0] + '\\.? ' + last) : null };
  if (names.size > 5000) names.clear(); names.set(player, n); return n;
}
const named = (t, n) => !n.last || ((t.includes(n.word) || (n.alias && n.alias.some(a => t.includes(a)))) && (!n.firsts || n.firsts.some(x => t.includes(x)) || n.initial.test(t))); // t: cleaned title with a space at both ends
// Title must name the player: last name always, and the first name (or its initial) when the search is a full name.
// "Josh Allen Bills" must not keep a Grayson Allen; "Luka Dončić" matches "Luka Doncic".
export const namesPlayer = (title, player) => named(' ' + fold(title) + ' ', nameOf(player)); // whole last name: Williams is not Williamson
const JUNK = /\b(reprint|rp|custom|digital|nft|proxy|replica|facsimile|novelty|art card|you pick|u pick|pick your|choose your|lot of|\d+ card lot|team set|complete set|checklist|break|case break|box break|pack|hobby box|blaster|empty)\b/;
// A title that also names another tracked player is a different card (a rookie-class, dual or checklist card), even when ours is on it.
const lastNames = new WeakMap(); // roster → one word → the names that end in it, so a title costs one lookup per word, not one per tracked player
function other(t, player, roster) {
  if (!roster || !roster.length) return false;
  let by = lastNames.get(roster); if (!by) { by = new Map(); for (const o of roster) { const n = nameOf(o); if (!n.last) continue; if (!by.has(n.last)) by.set(n.last, []); by.get(n.last).push(n); } lastNames.set(roster, by); }
  const mine = nameOf(player).last; for (const w of t.split(' ')) { const l = by.get(w); if (l && w !== mine && l.some(n => named(t, n))) return true; } return false;
}
export const namesOther = (title, player, roster) => other(' ' + fold(title) + ' ', player, roster);
// Cards with two or more players on them are other cards (dual/trio cards, "Bedard / Michkov" style titles).
const MULTI = /\bdual\b(?! (patch|jersey|relic|swatch|swatches|materials?|memorabilia|game used))|\b(duo|trio)\b|\btriple\b(?! threads)/; // slash titles are mostly colors (Red/White/Blue) or PSA/DNA, so they are not used
// Raise this whenever keepRow's answers change: apps that saved a copy of the sales then load a fresh one.
export const QUALITY_V = 4; // 4: Jr/Junior dropped from two-word names too ("Vinicius Jr"), "Vini Jr" read as Vinicius; // 2: a Jr/Sr suffix in a player's name is optional in the title; 3: C.J./Ja'Marr spellings, players off the index list hidden
export function keepRow(x, w) {
  if (!(x.price >= 1 && x.price <= 5_000_000)) return false;
  const t = fold(x.title), whole = ' ' + t + ' ';
  if (JUNK.test(t)) return false;
  if (w.mustContain && !t.includes(fold(w.mustContain))) return false;
  if (w.player && !named(whole, nameOf(w.player))) return false;
  if (w.player && other(whole, w.player, w.roster)) return false;
  if (MULTI.test(t)) return false;
  return true;
}

