// Data quality for pulled sales (used by the private store Worker): keep only sales that are really this player's single card at a believable price.
const fold = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9/ ]+/g, ' ').replace(/\s+/g, ' ');
// Title must name the player: last name always, and the first name (or its initial) when the search is a full name.
// "Josh Allen Bills" must not keep a Grayson Allen; "Luka Dončić" matches "Luka Doncic".
export function namesPlayer(title, player) {
  const t = ' ' + fold(title) + ' ', parts = fold(player).split(/\s+/).filter(Boolean); if (!parts.length) return true;
  const lastN = parts[parts.length - 1]; if (!t.includes(' ' + lastN + ' ')) return false; // whole word: Williams is not Williamson
  if (parts.length < 2) return true;
  const first = parts[0]; return t.includes(' ' + first + ' ') || new RegExp(' ' + first[0] + '\\.? ' + lastN).test(t);
}
const JUNK = /\b(reprint|rp|custom|digital|nft|proxy|replica|facsimile|novelty|art card|you pick|u pick|pick your|choose your|lot of|\d+ card lot|team set|complete set|checklist|break|case break|box break|pack|hobby box|blaster|empty)\b/;
// A title that also names another tracked player is a different card (a rookie-class, dual or checklist card), even when ours is on it.
export function namesOther(title, player, roster) {
  if (!roster || !roster.length) return false;
  const mine = fold(player).split(/\s+/).pop();
  return roster.some(o => { const last = fold(o).split(/\s+/).pop(); return last !== mine && namesPlayer(title, o); });
}
// Cards with two or more players on them are other cards (dual/trio cards, "Bedard / Michkov" style titles).
const MULTI = /\bdual\b(?! (patch|jersey|relic|swatch|swatches|materials?|memorabilia|game used))|\b(duo|trio)\b|\btriple\b(?! threads)/; // slash titles are mostly colors (Red/White/Blue) or PSA/DNA, so they are not used
export function keepRow(x, w) {
  if (!(x.price >= 1 && x.price <= 5_000_000)) return false;
  const t = fold(x.title);
  if (JUNK.test(t)) return false;
  if (w.mustContain && !t.includes(fold(w.mustContain))) return false;
  if (w.player && !namesPlayer(x.title, w.player)) return false;
  if (w.player && namesOther(x.title, w.player, w.roster)) return false;
  if (MULTI.test(t)) return false;
  return true;
}

