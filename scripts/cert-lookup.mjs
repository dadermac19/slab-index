// Cert lookups for PSA, BGS (Beckett), SGC and CGC. Results go to site/data/certs.json for the app; tokens stay in secrets.
//   PSA  → PSA Public API (secret PSA_TOKEN; PSA must approve the account). Moving to developer.collectors.com ("PSA Cert API", 25 free calls/day); its docs need a sign-in, so the endpoint here is still the old one.
//   all  → GemRate Partner API (secret GEMRATE_API_KEY), which covers psa, beckett, sgc and cgc certs plus population.
// Which certs: config/certs.json ("12345678" = PSA, or "BGS:0012345678", "SGC:1234567", "CGC:1234567001"),
// plus any passed on the command line: node scripts/cert-lookup.mjs BGS:0012345678
import { readFile, writeFile, mkdir } from 'node:fs/promises';
const OUT = "site/data/certs.json", MAX = 25; // PSA's new platform (developer.collectors.com) allows 25 free calls a day
const PSA = (process.env.PSA_TOKEN || '').trim().replace(/^bearer\s+/i, '');
const GEM = (process.env.GEMRATE_API_KEY || '').trim();
const GRADERS = ['PSA', 'BGS', 'SGC', 'CGC'];
const GEM_NAME = { PSA: 'psa', BGS: 'beckett', SGC: 'sgc', CGC: 'cgc' };

export function parseCert(s) {
  const m = String(s || '').trim().toUpperCase().match(/^(?:(PSA|BGS|BECKETT|SGC|CGC)\s*[:#\s]\s*)?([0-9][0-9\- ]{4,14}[0-9])$/);
  if (!m) return null;
  const grader = m[1] === 'BECKETT' ? 'BGS' : (m[1] || 'PSA');
  const cert = m[2].replace(/[\s]/g, '');
  // SGC labels may print a dash (1234567-001); everyone else is digits only.
  if (grader !== 'SGC' && /-/.test(cert)) return null;
  return { grader, cert, key: `${grader}:${cert}` };
}

async function psaLookup(cert) {
  const res = await fetch(`https://api.psacard.com/publicapi/cert/GetByCertNumber/${encodeURIComponent(cert)}`, { headers: { Accept: 'application/json', authorization: `bearer ${PSA}`, 'User-Agent': 'slab-index/1.0' } });
  const text = await res.text(); let body = null; try { body = JSON.parse(text); } catch {}
  if (res.status === 401 || res.status === 403) return { stop: `PSA rejected the token (HTTP ${res.status}): ${text.slice(0, 160)}` };
  if (res.status === 429) return { stop: 'PSA daily limit reached' };
  const c = body && (body.PSACert || body.psaCert);
  if (!c) return { notFound: true, message: (body && (body.ServerMessage || body.message)) || `HTTP ${res.status}` };
  return { via: 'PSA', grader: 'PSA', cert, specId: c.SpecID ?? null, year: c.Year, brand: c.Brand, category: c.Category, cardNumber: c.CardNumber, subject: c.Subject, variety: c.Variety,
    grade: c.CardGrade, gradeDescription: c.GradeDescription, population: c.TotalPopulation ?? null, populationHigher: c.PopulationHigher ?? null, labelType: c.LabelType ?? null };
}
async function gemLookup(grader, cert) {
  const res = await fetch(`https://api.gemrate.com/v1/certs/${GEM_NAME[grader]}/${encodeURIComponent(cert)}?parsed_description=true`, { headers: { 'x-api-key': GEM, Accept: 'application/json' } });
  const text = await res.text(); let body = null; try { body = JSON.parse(text); } catch {}
  if (res.status === 401 || res.status === 403) return { stop: `GemRate rejected the key (HTTP ${res.status})` };
  if (res.status === 429) return { stop: 'GemRate rate limit' };
  if (res.status === 404 || !body || !body.data) return { notFound: true, message: (body && (body.message || body.error)) || `HTTP ${res.status}` };
  const d = body.data, g = d.grader_data || {}, p = d.parsed_description || {}, pop = g.population_context || {};
  return { via: 'GemRate', grader, cert, description: d.description || '', parsed: p, year: p.year ?? null, subject: p.player || p.subject || null, brand: p.set || p.brand || null,
    variety: p.parallel || p.variety || null, cardNumber: p.card_number || p.cardNumber || null, grade: g.grade ?? null, gradeDescription: g.grade_label || null,
    subgrades: g.subgrades || null, population: pop.grade_population ?? null, populationHigher: pop.population_higher ?? null, populationTotal: pop.total_population ?? null,
    specId: g.spec_id ?? null, gemrateUrl: d.gemrate_url || null };
}

export async function lookup(want, store, log = console.log) {
  let ok = 0; const stopped = new Set();
  for (const { grader, cert, key } of want) {
    let r = null;
    if (grader === 'PSA' && PSA && !stopped.has('PSA')) { r = await psaLookup(cert); if (r.stop) { log('::warning::' + r.stop); stopped.add('PSA'); r = null; } }
    if ((!r || r.notFound) && GEM && !stopped.has('GEM')) { const g = await gemLookup(grader, cert); if (g.stop) { log('::warning::' + g.stop); stopped.add('GEM'); } else if (!r || !g.notFound) r = g; }
    if (!r) continue; // no provider could answer; try again next run
    store.certs[key] = { ...r, grader, cert, notFound: !!r.notFound, checkedAt: new Date().toISOString() };
    if (!r.notFound) ok++;
    await new Promise(res => setTimeout(res, 400));
  }
  return ok;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await mkdir('site/data', { recursive: true });
  let store = { updatedAt: '', certs: {} };
  try { store = JSON.parse(await readFile(OUT, 'utf8')); } catch {}
  // Older files keyed PSA certs by number alone.
  for (const [k, v] of Object.entries(store.certs)) if (/^\d+$/.test(k)) { delete store.certs[k]; store.certs['PSA:' + k] = { ...v, grader: 'PSA', cert: k, via: v.via || 'PSA' }; }
  const cfg = JSON.parse(await readFile('config/certs.json', 'utf8'));
  const all = [...process.argv.slice(2), ...(cfg.certs || [])].map(x => typeof x === 'object' ? parseCert(`${x.grader}:${x.cert}`) : parseCert(x)).filter(Boolean);
  const seen = new Set(), week = Date.now() - 7 * 864e5;
  // New certs, plus not-found ones again after a week (a freshly graded card can take days to show up).
  const todo = all.filter(c => !seen.has(c.key) && seen.add(c.key) && (!store.certs[c.key] || (store.certs[c.key].notFound && Date.parse(store.certs[c.key].checkedAt || 0) < week))).slice(0, MAX);
  if (!PSA && !GEM) { console.log('No PSA_TOKEN or GEMRATE_API_KEY secret; skipping.'); process.exit(0); }
  if (!todo.length) { console.log('No new certs to look up.'); process.exit(0); }
  const ok = await lookup(todo, store);
  store.updatedAt = new Date().toISOString();
  await writeFile(OUT, JSON.stringify(store, null, 1));
  console.log(`Looked up ${ok} of ${todo.length} certs; ${Object.keys(store.certs).length} stored.`);
}
