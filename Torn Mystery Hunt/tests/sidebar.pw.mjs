// Sidebar row test on a saved Torn profile page (desktop sidebar). Run: node "Torn Mystery Hunt/tests/sidebar.pw.mjs" <saved.html> [--shot out.png]
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const here = dirname(fileURLToPath(import.meta.url));
const SCRIPT = readFileSync(resolve(here, '../torn-mystery-hunt.user.js'), 'utf8');
const html = readFileSync(process.argv[2], 'utf8').replace(/<script[\s\S]*?<\/script>/gi, '');
const shot = process.argv.includes('--shot') ? process.argv[process.argv.indexOf('--shot') + 1] : null;
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: shot ? 2 : 1 });
await page.route(/^https?:/, (r) => (/\.css(\?|$)/.test(r.request().url()) ? r.continue() : r.abort()));
await page.setContent(html, { waitUntil: 'domcontentloaded' });
await page.evaluate(() => {
  window.GM_getValue = (k, d) => d;
  window.GM_setValue = () => {};
  window.GM_xmlhttpRequest = (o) => o.onload({ status: 200, responseText: JSON.stringify({ error: 'x' }) });
});
await page.addScriptTag({ content: SCRIPT });
const r = await page.evaluate(() => {
  const row = document.getElementById('nav-tmh');
  const head = document.getElementById('nav-tmh-head');
  return { row: !!row, after: row && head.previousElementSibling.id, name: row && row.textContent.trim(), head: head && head.textContent.trim(),
    sameClass: row && row.className === document.getElementById('nav-friends_list').className };
});
await page.click('#nav-tmh a');
const opened = await page.evaluate(() => !!document.getElementById('tmh') && getComputedStyle(document.getElementById('tmh')).display !== 'none');
await page.evaluate(() => document.getElementById('nav-tmh-head').remove() || document.getElementById('nav-tmh').remove());
await page.waitForTimeout(2300);
const back = await page.evaluate(() => document.querySelectorAll('#nav-tmh').length);
if (shot) { await page.click('#nav-tmh a'); const box = await page.locator('#nav-tmh-head').boundingBox(); await page.screenshot({ path: shot, clip: { x: Math.max(0, box.x - 5), y: box.y - 140, width: 200, height: 230 } }); }
console.log(JSON.stringify({ ...r, opened, back }));
const ok = r.row && r.after === 'nav-targets_list' && r.name === 'Mystery Hunt' && r.head === 'Minigames' && r.sameClass && opened && back === 1;
console.log(ok ? 'sidebar: OK' : 'sidebar: FAIL');
await browser.close();
process.exit(ok ? 0 : 1);
