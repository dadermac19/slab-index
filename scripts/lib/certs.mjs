// Pure cert helpers shared by the Cert lookups job (scripts/cert-lookup.mjs) and the private store Worker.
export function parseCert(s) {
  const m = String(s || '').trim().toUpperCase().match(/^(?:(PSA|BGS|BECKETT|SGC|CGC)\s*[:#\s]\s*)?([0-9][0-9\- ]{4,14}[0-9])$/);
  if (!m) return null;
  const grader = m[1] === 'BECKETT' ? 'BGS' : (m[1] || 'PSA');
  const cert = m[2].replace(/[\s]/g, '');
  // SGC labels may print a dash (1234567-001); everyone else is digits only.
  if (grader !== 'SGC' && /-/.test(cert)) return null;
  return { grader, cert, key: `${grader}:${cert}` };
}

// Response fields as documented on the portal (developer.collectors.com, "PSA Cert API", read Dec 2026).
export function fromPsa(cert, b) {
  const spec = b.specDetails || {}, cat = spec.categoryDetails || {}, grade = b.gradeValue ?? null;
  const dna = !!(b.dnaDetails && b.dnaDetails.autographAuthenticated), pop = (dna && b.populationDetailsDna) || b.populationDetails || null;
  // Population keys are grade1, grade1_5 … grade10; the ones ending in Q are cards with a qualifier (OC, MK…), left out here.
  const at = (g) => Number(pop['grade' + String(g).replace('.', '_')]) || 0;
  let population = null, populationHigher = null;
  if (pop && grade > 0) { population = at(grade); populationHigher = 0; for (let g = 1; g <= 10; g += 0.5) if (g > grade) populationHigher += at(g); }
  return { via: 'PSA', grader: 'PSA', cert, specId: spec.id ?? null, description: spec.description || '', year: cat.yearIssued || cat.startYear || null, brand: cat.setName || null, category: cat.sport || null,
    cardNumber: spec.itemNumber || null, subject: (spec.subjectDetails || []).map(x => x.name).filter(Boolean).join(' / ') || null, variety: spec.variety || null,
    grade, gradeDescription: b.gradeLongDescription || null, population, populationHigher, autographAuthenticated: dna };
}
// The docs only describe a 200. Anything that isn't clearly "no such cert" must not be saved as one, or certs tried before
// PSA approves the key would look missing: 401/403/429 end the run's PSA lookups, other errors are retried next run.
export async function psaLookup(cert, key, get = fetch) {
  let res, text;
  try {
    res = await get(`https://api.collectors.com/v1/developer/certificate/${encodeURIComponent(cert)}?sections=pop`, { headers: { Accept: 'application/json', 'x-api-key': key } });
    text = await res.text();
  } catch (e) { return { retry: `PSA request failed for ${cert}: ${e.message}` }; }
  if (res.status === 401 || res.status === 403) return { stop: `PSA rejected the key (HTTP ${res.status}): ${text.slice(0, 160)}` };
  if (res.status === 429) return { stop: 'PSA request limit reached' };
  if (res.status === 404) {
    // A 404 with no JSON body can also mean a wrong address, so only a JSON answer counts as "no such cert".
    try { const j = JSON.parse(text); return { notFound: true, message: (j && (j.message || j.detail || j.title)) || 'not found' }; } catch { return { retry: `PSA answered 404 without details for ${cert}` }; }
  }
  if (!res.ok) return { retry: `PSA HTTP ${res.status} for ${cert}: ${text.slice(0, 160)}` };
  let b = null; try { b = JSON.parse(text); } catch {}
  if (!b || !b.specDetails) return { retry: `PSA sent an unexpected answer for ${cert}: ${text.slice(0, 160)}` };
  if (b.flags && b.flags.valid === false) return { notFound: true, message: `PSA lists this cert as ${b.status || 'not valid'}` };
  return fromPsa(cert, b);
}
