// Look up PSA cert numbers with the PSA Public API and publish them for the app.
// Needs repo secret PSA_TOKEN. The token never reaches the browser; only the results do.
import { readFile, writeFile } from 'node:fs/promises';
const TOKEN = (process.env.PSA_TOKEN || '').trim().replace(/^bearer\s+/i, '');
const OUT = 'site/data/certs.json';
const MAX = 90; // free tier is 100 calls/day
if (!TOKEN) { console.log('No PSA_TOKEN secret; skipping.'); process.exit(0); }

const want = JSON.parse(await readFile('config/certs.json', 'utf8')).certs.map(String).map(s => s.replace(/\D/g, '')).filter(Boolean);
let store = { updatedAt: '', certs: {} };
try { store = JSON.parse(await readFile(OUT, 'utf8')); } catch {}

async function lookup(cert, auth = `bearer ${TOKEN}`) {
  const headers = { Accept: 'application/json', 'User-Agent': 'slab-index/1.0' };
  if (auth) headers.authorization = auth;
  const res = await fetch(`https://api.psacard.com/publicapi/cert/GetByCertNumber/${cert}`, { headers });
  const text = await res.text();
  let body = null; try { body = JSON.parse(text); } catch {}
  return { status: res.status, body, text };
}

const todo = want.filter(c => !store.certs[c]).slice(0, MAX);
if (!todo.length) {
  // Nothing to look up: make one call so a bad or expired token shows up in the run log.
  const r = await lookup('10000000');
  console.log(`Token check: HTTP ${r.status}${r.status === 401 || r.status === 403 ? ' (rejected)' : ' (token accepted)'}; token length ${TOKEN.length}`);
  console.log('Response starts: ' + (r.text || '').replace(/\s+/g, ' ').slice(0, 300));
  if (r.status === 401 || r.status === 403) {
    // Compare with no token and a made-up token, to tell an account problem from a blocked network.
    for (const [name, auth] of [['no token', ''], ['made-up token', 'bearer not-a-real-token']]) {
      const x = await lookup('10000000', auth);
      console.log(`Control (${name}): HTTP ${x.status}; ${(x.text || '').replace(/\s+/g, ' ').slice(0, 200)}`);
    }
    const shape = TOKEN.split('.').length === 3 ? 'three-part (JWT-like)' : 'single string';
    console.log(`Token shape: ${shape}; has whitespace inside: ${/\s/.test(TOKEN)}; has quotes: ${/["']/.test(TOKEN)}`);
    console.log("::warning::PSA refused the token; see the control calls above.");
  }
  process.exit(0);
}
let ok = 0;
for (const cert of todo) {
  const r = await lookup(cert);
  if (r.status === 401 || r.status === 403) { console.log('::warning::PSA rejected the request (account not approved for API access?); stopping.'); break; }
  if (r.status === 429) { console.error('PSA daily limit reached; the rest wait for tomorrow.'); break; }
  const c = r.body && (r.body.PSACert || r.body.psaCert);
  if (!c) { store.certs[cert] = { notFound: true, checkedAt: new Date().toISOString(), message: (r.body && (r.body.ServerMessage || r.body.message)) || `HTTP ${r.status}` }; continue; }
  store.certs[cert] = {
    cert, year: c.Year, brand: c.Brand, category: c.Category, cardNumber: c.CardNumber, subject: c.Subject, variety: c.Variety,
    grade: c.CardGrade, gradeDescription: c.GradeDescription, population: c.TotalPopulation, populationHigher: c.PopulationHigher,
    labelType: c.LabelType, checkedAt: new Date().toISOString(),
  };
  ok++;
  await new Promise(r => setTimeout(r, 400));
}
store.updatedAt = new Date().toISOString();
await writeFile(OUT, JSON.stringify(store, null, 1));
console.log(`Looked up ${ok} of ${todo.length} certs; ${Object.keys(store.certs).length} stored.`);
