// Turns a "Cert lookup" issue (opened from the app) into a lookup. The issue text is untrusted: only a grader name
// and a cert number are taken from it, by pattern. Prints KEY=... for the workflow and adds the cert to config/certs.json.
import { readFile, writeFile, appendFile } from 'node:fs/promises';
import { parseCert } from './cert-lookup.mjs';
const text = `${process.env.ISSUE_TITLE || ''}\n${process.env.ISSUE_BODY || ''}`;
const grader = (text.match(/###\s*Grader\s*\n+\s*(PSA|BGS|SGC|CGC)\b/i) || text.match(/\b(PSA|BGS|SGC|CGC)\b/i) || [])[1];
const num = (text.match(/###\s*Cert(?:ification)? number\s*\n+\s*([0-9][0-9\- ]{4,14}[0-9])/i) || text.match(/\b(\d{6,12}(?:-\d{3})?)\b/) || [])[1];
const c = grader && num ? parseCert(`${grader}:${num}`) : null;
const out = process.env.GITHUB_OUTPUT;
if (!c) { console.log('No grader and cert number found in the issue.'); if (out) await appendFile(out, 'key=\n'); process.exit(0); }
const cfgPath = 'config/certs.json', cfg = JSON.parse(await readFile(cfgPath, 'utf8'));
const entry = c.grader === 'PSA' ? c.cert : c.key;
if (!cfg.certs.map(String).includes(entry)) { cfg.certs.push(entry); await writeFile(cfgPath, JSON.stringify(cfg, null, 2) + '\n'); }
console.log('Requested ' + c.key);
if (out) await appendFile(out, `key=${c.key}\ngrader=${c.grader}\ncert=${c.cert}\n`);
