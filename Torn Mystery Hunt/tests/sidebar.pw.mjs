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

await page.route('https://www.torn.com/profiles.php*', (r) => r.fulfill({ contentType: 'text/html', body: html }));
await page.goto('https://www.torn.com/profiles.php?XID=1', { waitUntil: 'domcontentloaded' });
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
const opened = await page.evaluate(() => {
  const p = document.getElementById('tmh'), w = document.querySelector('.content-wrapper[role="main"]');
  const shown = [...w.children].filter((c) => getComputedStyle(c).display !== 'none').map((c) => c.id);
  return !!p && w.contains(p) && p.classList.contains('pg') && location.hash === '#mystery-hunt' && shown.length === 1 && shown[0] === 'tmh-page'
    && document.querySelector('#tmh-page h4').textContent === 'Mystery Hunt';
});
await page.goBack();
await page.waitForTimeout(300);
const restored = await page.evaluate(() => !document.getElementById('tmh') && !document.getElementById('tmh-page') && !document.querySelector('[data-tmh-hid]') && location.hash === '');
await page.evaluate(() => document.getElementById('nav-tmh-head').remove() || document.getElementById('nav-tmh').remove());
await page.waitForTimeout(2300);
const back = await page.evaluate(() => document.querySelectorAll('#nav-tmh').length);
if (shot) { await page.click('#nav-tmh a'); const box = await page.locator('#nav-tmh-head').boundingBox(); await page.screenshot({ path: shot, clip: { x: Math.max(0, box.x - 5), y: box.y - 140, width: 200, height: 230 } }); }
console.log(JSON.stringify({ ...r, opened, restored, back }));
const ok = r.row && r.after === 'nav-targets_list' && r.name === 'Mystery Hunt' && r.head === 'Minigames' && r.sameClass && opened && restored && back === 1;
console.log(ok ? 'sidebar: OK' : 'sidebar: FAIL');
await browser.close();
process.exit(ok ? 0 : 1);
