// Asks the live PSA Cert API about one real cert and one made-up number, and prints what came back. Uses 2 of the 25 free calls a day.
// Run it from Actions → Cert lookups → Run workflow → check PSA. Cert details are public on psacard.com; the key is never printed.
import { psaLookup } from './lib/certs.mjs';
const key = (process.env.PSA_API_KEY || '').trim(); if (!key) { console.log('No PSA_API_KEY.'); process.exit(1); }
const shape = (v) => Array.isArray(v) ? v.slice(0, 1).map(shape) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shape(x)])) : v === null ? null : typeof v;
let bad = 0;
for (const cert of [process.env.CERT || '24311536', '999999999']) {
  let raw = null;
  const r = await psaLookup(cert, key, async (...a) => { const res = await fetch(...a), text = await res.clone().text(); raw = { status: res.status, type: res.headers.get('content-type'), limits: Object.fromEntries([...res.headers].filter(([k]) => /limit|quota|remaining|retry/i.test(k))), text }; return res; });
  console.log(`\ncert ${cert}: HTTP ${raw && raw.status} ${raw && raw.type}`, JSON.stringify(raw && raw.limits));
  try { const j = JSON.parse(raw.text); console.log('answer shape:', JSON.stringify(raw.status === 200 ? shape(j) : j).slice(0, 3000)); if (raw.status === 200) console.log('spec:', JSON.stringify(j.specDetails), 'status:', j.status, 'flags:', JSON.stringify(j.flags)); } catch { console.log('not JSON:', raw && raw.text.slice(0, 300)); }
  console.log('read as:', JSON.stringify(r)); if (r.stop || r.retry) bad++;
}
process.exit(bad ? 1 : 0);
