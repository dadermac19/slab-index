// Data quality for pulled sales (used by the private store Worker): keep only sales that are really this player's single card at a believable price.
const fold = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9/ ]+/g, ' ').replace(/\s+/g, ' ');
// Title must name the player: last name always, and the first name (or its initial) when the search is a full name.
// "Josh Allen Bills" must not keep a Grayson Allen; "Luka Dončić" matches "Luka Doncic".
export function namesPlayer(title, player) {
  const t = ' ' + fold(title) + ' ', parts = fold(player).split(/\s+/).filter(Boolean); if (!parts.length) return true;
  const lastN = parts[parts.length - 1]; if (!t.includes(' ' + lastN + ' ') && !t.includes(' ' + lastN)) return false;
  if (parts.length < 2) return true;
  const first = parts[0]; return t.includes(' ' + first + ' ') || new RegExp(' ' + first[0] + '\\.? ' + lastN).test(t);
}
const JUNK = /\b(reprint|rp|custom|digital|nft|proxy|replica|facsimile|novelty|art card|you pick|u pick|pick your|choose your|lot of|\d+ card lot|team set|complete set|break|case break|box break|pack|hobby box|blaster|empty)\b/;
export function keepRow(x, w) {
  if (!(x.price >= 1 && x.price <= 5_000_000)) return false;
  const t = fold(x.title);
  if (JUNK.test(t)) return false;
  if (w.mustContain && !t.includes(fold(w.mustContain))) return false;
  if (w.player && !namesPlayer(x.title, w.player)) return false;
  return true;
}

