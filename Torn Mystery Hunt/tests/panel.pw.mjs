// Panel render test with a fake server. Run: node "Torn Mystery Hunt/tests/panel.pw.mjs" [--shots]
// Checks: no horizontal scroll at 1280 and 390 px, answer flow, hint text, reveal cards.
import { readFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');

const here = dirname(fileURLToPath(import.meta.url));
const SCRIPT = readFileSync(resolve(here, '../torn-mystery-hunt.user.js'), 'utf8');
const shots = process.argv.includes('--shots');
const now = Date.now();
const base = {
  player: { id: 123, name: 'Alex' }, unlockPrice: 2000000, past: [{ id: 'c001', no: 1, title: 'Old One', start: 1, unlocked: false }, { id: 'c002', no: 2, title: 'Old Two', start: 1, unlocked: true }], owner: false, ownerReady: true, prices: [1, 2, 3], next: null,
  case: { id: 'c001', title: 'The Potato Camera', status: 'open', start: now - 3600e3, closes: now + 5 * 86400e3, nextOpen: now + 20 * 3600e3, total: 10, step: 2, waitUntil: 0,
    board: [{ id: 1, name: 'Sherlock', at: now - 600e3, hints: 0 }, { id: 2, name: 'Watson', at: now - 300e3, hints: 2 }],
    intro: 'Alex, a thief broke in. Find the thief before the case closes.', story: 'Correct. But the thief gave the computer back the next day.', tale: ['Alex, a thief broke in.', 'Chapter one story.', 'Chapter two story.'],
    chapters: [{ title: 'The Shelf', steps: ['The receipt', 'The clerk'] }, { title: 'The Tool', steps: ['The lens'] }],
    current: { label: '2A', sub: 'The lens', chapter: 2, title: 'The Tool', locked: false, opensAt: now - 1, note: 'Your Night Owls saw a small lens near the door. Which item from the Super Store has a lens?' },
    hints: [{ tier: 1, text: 'A lens is part of a camera.' }], nextHint: { tier: 2, price: 2 } } };
base.live = { id: 'c001', no: 1, title: 'The Potato Camera', status: 'open', start: now - 3600e3, closes: now + 5 * 86400e3, open: 2, nextOpen: now + 20 * 3600e3, step: 2, total: 10, doneAt: null };
base.demo = { id: 'demo', no: 0, title: 'The Silent Watcher', status: 'demo', start: 0, closes: 0, open: 5, nextOpen: 0, step: 0, total: 10, doneAt: null };
base.next = { title: 'The Bitter Gift', start: now + 4 * 86400e3 };
base.resume = { ...base.live, id: '' };
const reveal = JSON.parse(JSON.stringify(base));
Object.assign(reveal.case.current, { label: '5A', chapter: 5, title: 'The Reveal', note: 'Three suspects. Pick the one that matches all clues: the camera, the potato and the mask.', options: ['Vex', 'Mira', 'Dax'],
  cards: [{ name: 'Vex', text: 'Films all things. Says his photos look like potatoes. Buys masks at the Pharmacy.' }, { name: 'Mira', text: 'Grows potatoes. Hates cameras. Shops at the Super Store.' }, { name: 'Dax', text: 'Sells cameras. Never wears a mask.' }] });
reveal.case.step = 8; reveal.case.hints = []; reveal.case.nextHint = { tier: 1, price: 1 };

const fails = [];
const check = (ok, msg) => { if (!ok) fails.push(msg); };

async function run(width, state, name, flow) {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: shots ? 2 : 1 });
  await page.exposeFunction('__srv', (method, url, data) => {
    (globalThis.__urls = globalThis.__urls || []).push(url + ' ' + (data || ''));
    if (url.endsWith('/answer')) return JSON.stringify(JSON.parse(data).answer.toLowerCase() === 'spy camera' ? { correct: true, line: 'x' } : { correct: false });
    return JSON.stringify(state);
  });
  await page.route('https://www.torn.com/x.php', (r) => r.fulfill({ contentType: 'text/html', body: '<html><head></head><body style="margin:0;background:#191919;height:900px"><div style="color:#888;padding:20px;font:14px Arial">Torn page</div><div class="header"><h2>Lists</h2></div><div id="nav-friends_list"><div><a href="#"><span class="svgIconWrap"><svg></svg></span><span class="linkName">Friends</span></a></div></div></body></html>' }));
  page.on('pageerror', (e) => console.log('PAGEERR', e.message));
  await page.goto('https://www.torn.com/x.php');
  await page.evaluate(() => {
    window.__gm = { 'tmh.key': 'aaaaaaaaaaaaaaaa' };
    window.GM_getValue = (k, d) => (k in __gm ? __gm[k] : d);
    window.GM_setValue = (k, v) => { __gm[k] = v; };
    window.GM_xmlhttpRequest = (o) => window.__srv(o.method, o.url, o.data || null).then((t) => o.onload({ status: 200, responseText: t }));
  });
  await page.addScriptTag({ content: SCRIPT });
  await page.click('#nav-tmh a');
  await page.waitForSelector('#tmh [data-act="play"]');
  if (name === 'home') { if (flow) await flow(page); if (shots) { mkdirSync(resolve(here, 'shots'), { recursive: true }); await page.locator('#tmh').screenshot({ path: resolve(here, `shots/${name}-${width}.png`) }); } return browser.close(); }
  await page.click(state.case.demo ? '#tmh [data-act="play"][data-v="demo"]' : '#tmh [data-act="play"][data-v=""]');
  await page.waitForSelector(state.case.doneAt ? '#tmh .tmh-ch' : '#tmh .note');
  const sizes = await page.evaluate(() => [...document.querySelectorAll('#tmh, #tmh *')].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX !== 'visible').map((e) => e.className || e.tagName));
  check(sizes.length === 0, `${name}@${width}: horizontal overflow in ${sizes.join(',')}`);
  const box = await page.evaluate(() => { const r = document.getElementById('tmh').getBoundingClientRect(); return { l: r.left, r: r.right, w: innerWidth }; });
  check(box.l >= 0 && box.r <= box.w, `${name}@${width}: panel outside the screen ${JSON.stringify(box)}`);
  if (flow) await flow(page);
  if (shots) {
    mkdirSync(resolve(here, 'shots'), { recursive: true });
    await page.locator('#tmh').screenshot({ path: resolve(here, `shots/${name}-${width}.png`) });
  }
  await browser.close();
}

await run(1280, base, 'step', async (page) => {
  const txt = await page.textContent('#tmh');
  check(txt.includes('A lens is part of a camera.') && txt.includes('Hint 3: 3x Xanax for the answer.'), 'hint lines missing');
  check(txt.includes('Time left:'), 'Time left line missing');
  const chs = await page.evaluate(() => [...document.querySelectorAll('#tmh .tmh-ch')].map((l) => l.textContent.trim().slice(0, 40)));
  check(chs[0].startsWith('▸ ✓ Chapter 1: The Shelf') && chs[1].startsWith('▾ Chapter 2: The ToolThe lens') && chs.slice(2).every((x) => x === '▸ 🔒 Chapter ' + x.slice(13, 14) + ' · Locked'), 'chapters: ' + JSON.stringify(chs));
  check(!chs.some((x) => /opens|your time|in \d/.test(x)), 'locked chapter gives a time away');
  await page.click('#tmh .tmh-tog[data-v="1"]');
  { const t1 = await page.textContent('#tmh .tmh-ch'); check(t1.includes('✓ The receipt') && t1.includes('Chapter one story.') && t1.includes('✓ The clerk') && !/\b1[AB]\b/.test(t1), 'chapter 1 expand: ' + t1); }
  await page.click('#tmh .tmh-tog[data-v="1"]');
  check(!(await page.$('#tmh .tmh-tog[data-v="2"]')) && (await page.$('#tmh-ans')), 'current chapter 2 can collapse');
  await page.click('#tmh .tmh-tog[data-v="3"]');
  check((await page.textContent('#tmh')).includes('🔒 Locked🔒 Locked'), 'locked chapter 3 did not expand');
  await page.click('#tmh .tmh-tog[data-v="3"]');
  check(!(await page.textContent('#tmh')).includes('🔒 Locked🔒 Locked'), 'locked chapter 3 did not collapse');
  check(await page.evaluate(() => [...document.querySelectorAll('#tmh .note a')].some((x) => x.textContent === 'Super Store' && x.href === 'https://www.torn.com/city.php')), 'Super Store link missing');
  const lb = await page.evaluate(() => [...document.querySelectorAll('#tmh .tmh-lb tr')].map((r) => [...r.children].map((c) => c.textContent.trim())));
  check(lb[0].join('|') === 'Position|Player|Finished' && lb[2][0] === '#2 🥈' && lb[2][1] === 'Watson' && /^\w{3}, \w{3} \d+, \d\d:\d\d TCT$/.test(lb[2][2]) && !txt.includes(' hints'), 'leaderboard: ' + JSON.stringify(lb));
  const pars = await page.evaluate(() => [...document.querySelectorAll('#tmh .tmh-par')].map((e) => e.textContent));
  check(pars.length === 3 && pars[1] === 'Chapter one story.', 'story paragraphs: ' + JSON.stringify(pars));
  check(!txt.includes('gave the computer back'), 'old step line shown with a tale');
  check(!txt.includes('$500k') && !txt.includes('minigame hint'), 'old cash hint text');
  check(txt.includes('Remove key'), 'Remove key link missing');
  await page.click('#tmh [data-act="home"]');
  check((await page.textContent('#tmh')).includes('Send $2m to KamiRen with the text minigame case X (X is the case number) to unlock a case.'), 'unlock text missing');
  check((await page.$$eval('#tmh .chs li', (l) => l.map((x) => x.textContent.trim()))).some((x) => x === '🔒 Case 1: Old One'), 'past row');
  await page.click('#tmh [data-act="play"][data-v="c002"]');
  await page.waitForTimeout(300);
  check(globalThis.__urls.some((u) => u.includes('/state?case=c002')), 'Play did not ask for the replay');
  check(globalThis.__urls.some((u) => u.includes('/state?case=live')), 'weekly case not asked as live');
  await page.click('#tmh [data-act="answer"]').catch(() => {});
  const cd1 = await page.textContent('#tmh .tmh-cd');
  await page.waitForFunction((a) => document.querySelector('#tmh .tmh-cd').textContent !== a, cd1, { timeout: 3000 }).catch(() => {});
  const cd2 = await page.textContent('#tmh .tmh-cd');
  check(/^4d 23h 59m \d+s$/.test(cd1) && cd1 !== cd2, `countdown not ticking: ${cd1} / ${cd2}`);
  check(txt.includes('with the message mystery hunt minigame. 1 Xanax = 1 hint credit') && txt.includes('Hint 2: 2x Xanax for the Torn page where the answer is.'), 'hint text missing');
  const labs = await page.evaluate(() => [...document.querySelectorAll('#tmh .sec')].map((e) => (e.classList.contains('story') || e.querySelector('.info-msg') ? 'Story' : ((e.querySelector('.lab, .title-black') || {}).textContent || '').split(':')[0].trim())));
  // A new Torn page shows the saved case at once, before the server answers (3 s late here).
  const gm = await page.evaluate(() => __gm);
  page.on('pageerror', (e) => console.log('PAGEERR', e.message));
  await page.goto('https://www.torn.com/x.php');
  await page.evaluate((g) => {
    window.__gm = g;
    window.GM_getValue = (k, d) => (k in __gm ? __gm[k] : d);
    window.GM_setValue = (k, v) => { __gm[k] = v; };
    window.GM_xmlhttpRequest = (o) => setTimeout(() => window.__srv(o.method, o.url, o.data || null).then((t) => o.onload({ status: 200, responseText: t })), 3000);
  }, gm);
  await page.addScriptTag({ content: SCRIPT });
  const t0 = Date.now();
  await page.click('#nav-tmh a');
  await page.click('#tmh [data-act="play"][data-v=""]', { timeout: 1000 });
  await page.waitForSelector('#tmh .note', { timeout: 1000 }).catch(() => {});
  check(Date.now() - t0 < 1000 && !(await page.textContent('#tmh')).includes('Loading the case'), 'new page open is not instant');
  await page.waitForTimeout(3500);
  check((await page.textContent('#tmh')).includes('Hint 3: 3x Xanax'), 'refresh after the instant open failed');
  console.log('order:', labs.join(' | '));
  check(await page.evaluate(() => !!(__gm['tmh.cache'] && __gm['tmh.cache'].live.case)), 'case not saved for an instant open');
  check(labs.slice(0, 4).join('|') === 'Case|Story|Chapters|Hints', 'order: ' + labs.join('|'));
  // The answer box keeps focus, text and cursor when the panel refreshes.
  await page.click('#tmh-ans');
  await page.keyboard.type('Spy Cam');
  await page.evaluate(() => { const a = document.getElementById('tmh-ans'); a.setSelectionRange(3, 3); a.dataset.old = '1'; });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForFunction(() => !document.getElementById('tmh-ans').dataset.old, null, { timeout: 8000 });
  const f = await page.evaluate(() => { const a = document.getElementById('tmh-ans'); return [document.activeElement === a, a.value, a.selectionStart]; });
  check(f[0] && f[1] === 'Spy Cam' && f[2] === 3, 'answer box lost focus on refresh: ' + JSON.stringify(f));
  await page.fill('#tmh-ans', 'RS232 Cable');
  await page.click('#tmh [data-act=answer]');
  await page.waitForFunction(() => document.getElementById('tmh').textContent.includes('Not correct'));
  check(await page.evaluate(() => document.activeElement && document.activeElement.id === 'tmh-ans'), 'answer box not focused after Send');
  if (!shots) {
    await page.click('#tmh [data-act="delkey"]');
    const after = await page.evaluate(() => ({ key: __gm['tmh.key'], txt: document.getElementById('tmh').textContent }));
    check(after.key === '' && after.txt.includes('Key removed.') && !!(await page.$('#tmh-key')), 'Remove key did not erase the key');
  }
});
await run(390, base, 'step');
await run(1280, reveal, 'reveal', async (page) => {
  check((await page.locator('#tmh .card').count()) === 3, 'suspect cards missing');
  check((await page.locator('#tmh button.opt').count()) === 3, 'suspect buttons missing');
});
await run(390, reveal, 'reveal');
const devState = JSON.parse(JSON.stringify(base));
devState.dev = [{ act: 'hint', label: 'Open the next hint (free)' }];
await run(1280, devState, 'dev', async (page) => {
  check(!(await page.$('#tmh [data-act="dev"]')), 'dev buttons show while dev mode is off');
  await page.click('#tmh-devsw');
  await page.click('#tmh [data-act="dev"]');
  await page.waitForTimeout(300);
  check(globalThis.__urls.some((u) => u.includes('/dev') && u.includes('"act":"hint"')), 'dev button did not call /dev');
});
const big = JSON.parse(JSON.stringify(base));
big.case.board = Array.from({ length: 20 }, (_, i) => ({ id: i === 11 ? 123 : 1000 + i, name: 'P' + (i + 1), at: Date.now() - (20 - i) * 60e3, hints: 0 }));
await run(1280, big, 'board', async (page) => {
  const rows = await page.evaluate(() => [...document.querySelectorAll('#tmh .tmh-lb tbody tr')].map((r) => [...r.children].slice(0, 2).map((c) => c.textContent.trim()).join(' ').trim()));
  check(rows.join('|') === '#1 🥇 P1|#2 🥈 P2|#3 🥉 P3|#4 P4|#5 P5|...|#12 P12|...|#20 P20', 'board rows: ' + rows.join('|'));
});
const solved = JSON.parse(JSON.stringify(base));
Object.assign(solved.case, { doneAt: now - 60e3, step: 10, current: null, chapters: [1, 2, 3, 4, 5].map((i) => ({ title: 'Title ' + i, steps: ['Sub ' + i + 'a', 'Sub ' + i + 'b'] })) });
await run(1280, solved, 'solved', async (page) => {
  const chs = await page.evaluate(() => [...document.querySelectorAll('#tmh .tmh-ch')].map((l) => l.textContent.trim()));
  check(chs.length === 5 && chs.every((x, k) => x === '▸ ✓ Chapter ' + (k + 1) + ': Title ' + (k + 1)), 'solved chapters: ' + JSON.stringify(chs));
  await page.click('#tmh .tmh-tog[data-v="5"]');
  check((await page.textContent('#tmh')).includes('✓ Sub 5b'), 'solved chapter 5 did not expand');
});
await run(1280, base, 'home', async (page) => {
  const t = await page.textContent('#tmh');
  check(t.indexOf('Continue where you stopped') === 0 + t.indexOf('Continue where you stopped') && t.indexOf('Continue where you stopped') < t.indexOf('This week') && t.includes('This week') && t.includes('Chapters open: 2 of 5') && t.includes('Next case') && t.includes('The Bitter Gift') && t.includes('Demo case') && t.includes('hints are free'), 'home: ' + t.slice(0, 400));
});
await run(390, base, 'home');
const demo = JSON.parse(JSON.stringify(base));
Object.assign(demo.case, { demo: true, status: 'demo', nextHint: { tier: 2, price: 0 } });
await run(1280, demo, 'demo', async (page) => {
  const t = await page.textContent('#tmh');
  check(t.includes('Demo case: all chapters are open') && !t.includes('Leaderboard') && !t.includes('mystery hunt minigame'), 'demo text: ' + t.slice(0, 300));
  check(await page.evaluate(() => { const b = document.querySelector('#tmh [data-act="buy"]'); return b && !b.disabled && b.textContent === 'Open'; }), 'demo hint button');
  await page.click('#tmh [data-act="home"]');
  check((await page.textContent('#tmh')).includes('This week'), 'back to home');
});
{ // Mobile and Torn PDA: the menu has Friends with no "Lists" header above it. The row must still show.
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  await page.route('https://www.torn.com/m.php', (r) => r.fulfill({ contentType: 'text/html', body: '<html><body><div id="nav-log"><a href="#">Log</a></div><div id="nav-friends_list"><div><a href="#"><span class="svgIconWrap"><svg></svg></span><span class="linkName">Friends</span></a></div></div><div id="nav-enemies_list"><div><a href="#"><span class="linkName">Enemies</span></a></div></div></body></html>' }));
  await page.goto('https://www.torn.com/m.php');
  await page.evaluate(() => { window.GM_getValue = (k, d) => d; window.GM_setValue = () => {}; });
  await page.addScriptTag({ content: SCRIPT });
  const nav = await page.evaluate(() => { const r = document.getElementById('nav-tmh'); return r && r.previousElementSibling.id + '|' + r.textContent.trim() + '|' + !!document.getElementById('nav-tmh-head'); });
  check(nav === 'nav-enemies_list|Mystery Hunt|false', 'mobile row: ' + nav);
  await browser.close();
}
await run(1280, base, 'nodev', async (page) => check(!(await page.$('#tmh-devsw')), 'dev switch shows for a normal player'));
if (fails.length) { console.error('FAIL\n' + fails.join('\n')); process.exit(1); }
console.log('panel: OK');
