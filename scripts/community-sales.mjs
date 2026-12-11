// Adds sold listings that people submit through the "Submit sales" issue form to site/data/community-sales.json,
// which every visitor's app loads. The issue text is untrusted: it is only parsed as sales lines (date + price + title),
// using the same parser as the in-app Import page. Prints added=N for the workflow.
import { readFile, writeFile, appendFile, mkdir } from 'node:fs/promises';
import { dedupe, ebayItemId } from './lib/sales.mjs';
await import('../site/engine.js');
const E = globalThis.CardEngine;
const OUT = 'site/data/community-sales.json', MAX_ROWS = 2000;

/** Pull the answers out of a GitHub issue-form body ("### Label\n\nvalue"). */
export function formFields(body) {
  const out = {}, parts = String(body || '').split(/^###\s+/m).slice(1);
  for (const p of parts) { const nl = p.indexOf('\n'); const k = p.slice(0, nl).trim().toLowerCase(); let v = p.slice(nl + 1).trim(); if (v === '_No response_') v = ''; out[k] = v.replace(/^```[a-z]*\n?|\n?```$/g, ''); }
  return out;
}
const SOURCES = ['eBay', 'Goldin', 'Fanatics Collect', 'Heritage', 'PWCC', 'Alt', 'CardHobby', 'MySlabs', 'Whatnot', 'Card show / in person', 'Other'];

export function rowsFromIssue(body, issueNumber) {
  const f = formFields(body);
  const source = SOURCES.find(s => s.toLowerCase() === String(f['where did they sell?'] || '').toLowerCase()) || 'Other';
  const { rows, skipped } = E.parseSalesText(String(f['sales'] || '').slice(0, 200000), { player: String(f['player'] || '').slice(0, 60), source });
  const now = new Date().toISOString().slice(0, 10);
  const ok = rows.filter(r => r.date <= now && r.date >= '2000-01-01' && r.price >= 1 && r.price <= 10_000_000).slice(0, MAX_ROWS);
  return {
    skipped: skipped.length + (rows.length - ok.length),
    rows: ok.map((r, i) => {
      // Free-text lines keep a pasted link inside the title; move it to url.
      const m = String(r.title || '').match(/https:\/\/\S+/); if (m && !r.url) { r.url = m[0]; r.title = r.title.replace(m[0], ' ').replace(/\s+/g, ' ').trim(); }
      const eb = ebayItemId(r.url);
      const title = r.title || [r.year, r.set, r.player, r.parallel !== 'Base' ? r.parallel : '', r.run ? '/' + r.run : '', r.grader !== 'Raw' ? `${r.grader} ${r.grade}` : ''].filter(Boolean).join(' ');
      return { id: eb ? 'ebay:' + eb : `community:${issueNumber}-${i}`, source: 'Community', market: eb ? 'eBay' : source, date: r.date, price: r.price, title, player: r.player,
        year: r.year, set: r.set, url: r.url || '', grader: r.grader !== 'Raw' ? r.grader : null, grade: r.grader !== 'Raw' ? r.grade : null, cert: r.cert || null, submittedIn: issueNumber };
    }),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await mkdir('site/data', { recursive: true });
  const num = +process.env.ISSUE_NUMBER || 0;
  const { rows, skipped } = rowsFromIssue(process.env.ISSUE_BODY || '', num);
  let store = { updatedAt: '', sales: [] };
  try { store = JSON.parse(await readFile(OUT, 'utf8')); } catch {}
  const before = store.sales.length;
  store.sales = dedupe([...store.sales, ...rows]); store.updatedAt = new Date().toISOString();
  const added = store.sales.length - before;
  await writeFile(OUT, JSON.stringify(store));
  console.log(`Parsed ${rows.length}, added ${added}, skipped ${skipped}; ${store.sales.length} community sales stored.`);
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `parsed=${rows.length}\nadded=${added}\nskipped=${skipped}\n`);
}
