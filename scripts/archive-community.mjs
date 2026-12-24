// Copies every shared sale (site/data/community-sales.json, which keeps only the newest 2,000) into the permanent
// archive in the private store, so none is ever lost. Prints counts only.
import { readFile } from 'node:fs/promises';
const URL_ = (process.env.PRIVATE_COMPS_URL || '').replace(/\/+$/, ''), TOKEN = process.env.OWNER_TOKEN || '';
if (!URL_ || !TOKEN) { console.log('Private store not configured; skipping.'); process.exit(0); }
let sales = [];
try { const j = JSON.parse(await readFile('site/data/community-sales.json', 'utf8')); sales = Array.isArray(j) ? j : j.sales || []; } catch { console.log('No shared sales file yet.'); process.exit(0); }
let added = 0, dup = 0, refused = 0;
for (let i = 0; i < sales.length; i += 2000) {
  const r = await fetch(URL_ + '/archive', { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify({ origin: 'community', sales: sales.slice(i, i + 2000) }) });
  if (!r.ok) { console.log(`::warning::Archive HTTP ${r.status}`); process.exit(1); }
  const j = await r.json(); added += j.added; dup += j.duplicates; refused += j.refused;
}
console.log(`Shared sales: ${sales.length} in file, ${added} newly archived, ${dup} already there, ${refused} refused.`);
