// Public portal check: read-only smoke test of the live uPull.ai public site.
// Usage: node tests/public-portal-check.mjs [baseUrl] [reportPath]
// Exit code 0 = all PASS, 1 = at least one FAIL. WARN never fails the run.
// It never submits a form or sends anything; it only loads pages, follows
// same-site links with HEAD/GET and asks the Academy Assistant one question.
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import { writeFileSync } from 'node:fs';

const BASE = (process.argv[2] || 'https://upull.ai').replace(/\/$/, '');
const REPORT = process.argv[3] || '';
const ASSISTANT = 'https://academy-assistant-367436101898.europe-west2.run.app/ask';
const EXTRA = ['/roi.html', '/workflow.html', '/widget.html', '/ucollabx.html', '/privacy.html',
  '/terms.html', '/cookies.html', '/accessibility.html', '/security.txt', '/robots.txt'];
const FORM_PAGES = ['/readiness.html', '/workflow.html', '/community.html'];
const RETIRED = ['/graveyard.html', '/nhs-ai-graveyard.html'];

const results = [];
const add = (status, check, detail = '') => results.push({ status, check, detail });

async function fetchStatus(url, method = 'HEAD') {
  try {
    let r = await fetch(url, { method, redirect: 'follow' });
    if (method === 'HEAD' && (r.status === 405 || r.status === 403)) r = await fetch(url, { redirect: 'follow' });
    return r.status;
  } catch (e) { return `error: ${e.message}`; }
}

const sitemap = await (await fetch(`${BASE}/sitemap.xml`)).text();
const paths = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => new URL(m[1]).pathname);
const pages = [...new Set([...paths, ...EXTRA])];

const browser = await chromium.launch();
const ctx = await browser.newContext();
const links = new Set();

for (const p of pages) {
  const url = BASE + p;
  if (!/\.html$|\/$/.test(p)) { // plain files
    const s = await fetchStatus(url, 'GET');
    add(s === 200 ? 'PASS' : 'FAIL', `GET ${p}`, String(s));
    continue;
  }
  const page = await ctx.newPage();
  const errors = [], bad = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('response', r => { if (r.status() >= 400 && r.url().startsWith(BASE)) bad.push(`${r.status()} ${r.url()}`); });
  try {
    const resp = await page.goto(url, { waitUntil: 'load', timeout: 30000 });
    const title = (await page.title()).trim();
    add(resp.status() === 200 ? 'PASS' : 'FAIL', `Load ${p}`, `HTTP ${resp.status()}, title "${title}"`);
    if (!title) add('FAIL', `Title ${p}`, 'empty <title>');
    if (bad.length) add('FAIL', `Assets ${p}`, bad.slice(0, 5).join('; '));
    if (errors.length) add('WARN', `Console ${p}`, errors.slice(0, 3).join(' | ').slice(0, 300));
    if (FORM_PAGES.includes(p)) {
      const fields = await page.locator('form, input, textarea, select').count();
      add(fields ? 'PASS' : 'FAIL', `Input fields present ${p}`, `${fields} field(s); not submitted`);
    }
    for (const h of await page.$$eval('a[href]', as => as.map(a => a.href)))
      if (h.startsWith(BASE) || h.includes('academy.upull.ai')) links.add(h.split('#')[0]);
  } catch (e) { add('FAIL', `Load ${p}`, e.message); }
  await page.close();
}
await browser.close();

for (const l of links) {
  const s = await fetchStatus(l);
  if (s !== 200) add(RETIRED.some(r => l.endsWith(r)) ? 'WARN' : 'FAIL', `Link ${l}`, String(s));
}
add('PASS', 'Internal links checked', `${links.size} unique`);

for (const r of RETIRED) {
  const s = await fetchStatus(BASE + r);
  add(s === 404 ? 'PASS' : 'WARN', `Retired ${r} not served`, `HTTP ${s} (WARN until PR 38 is merged)`);
}

const ac = await fetchStatus('https://academy.upull.ai/', 'GET');
add(ac === 200 ? 'PASS' : 'FAIL', 'Academy home', String(ac));
try {
  const r = await fetch(ASSISTANT, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: 'What is the uPull.ai Academy?' }) });
  const j = await r.json();
  add(r.ok && j.answer?.length > 50 ? 'PASS' : 'FAIL', 'Academy Assistant answers', `HTTP ${r.status}, ${j.answer?.length || 0} chars`);
} catch (e) { add('FAIL', 'Academy Assistant answers', e.message); }

const count = s => results.filter(r => r.status === s).length;
const lines = [`# Public portal check: ${BASE}`, '', `Run ${new Date().toISOString()}: ${count('PASS')} PASS, ${count('WARN')} WARN, ${count('FAIL')} FAIL`, '',
  '| Result | Check | Detail |', '|---|---|---|',
  ...['FAIL', 'WARN', 'PASS'].flatMap(s => results.filter(r => r.status === s)
    .map(r => `| ${r.status} | ${r.check} | ${r.detail.replace(/\|/g, '/')} |`))];
const out = lines.join('\n') + '\n';
if (REPORT) writeFileSync(REPORT, out);
console.log(out);
process.exit(count('FAIL') ? 1 : 0);
