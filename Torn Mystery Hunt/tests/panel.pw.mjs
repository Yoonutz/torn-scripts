// Game page test with a fake server. Run: node "Torn Mystery Hunt/tests/panel.pw.mjs" [--shots]
// The same "Story first" layout on PC (1280 px) and phone (390 px). Checks: no horizontal scroll,
// first case pick, answer flow, hints, suspect cards, other cases, demo case, leaderboard, developer switch.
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
  player: { id: 123, name: 'Alex' }, unlockPrice: 2000000, unlockXanax: 3, balance: 4, owner: false, ownerReady: true, prices: [1, 2, 3],
  past: [{ id: 'c001', no: 1, title: 'Old One', start: 1, unlocked: false }, { id: 'c009', no: 9, title: 'Old Two', start: 1, unlocked: true, unlockedAt: Date.UTC(2026, 11, 20, 12) }],
  history: [{ at: Date.UTC(2026, 11, 22, 19, 0, 6), kind: 'case', credits: -3, text: 'You bought the past case Old Two for 3 credits.' }, { at: Date.UTC(2026, 11, 22, 18, 0, 0), kind: 'xanax', credits: 7, text: 'You sent 7 Xanax with the message. You got 7 credits.' }],
  case: { id: 'c002', title: 'The Sleeping Guard', status: 'open', start: now - 3600e3, closes: now + 5 * 86400e3, total: 10, step: 2, waitUntil: 0, shape: [2, 2, 2, 2, 2],
    board: [{ id: 1, name: 'Sherlock', at: now - 600e3 }, { id: 2, name: 'Watson', at: now - 300e3 }],
    tale: ['Alex, a thief broke in.', 'Chapter one story.', 'Chapter two story.'],
    chapters: [{ title: 'The Shelf', steps: ['The receipt', 'The clerk'] }, { title: 'The Tool', steps: ['The lens'] }],
    current: { label: '2A', sub: 'The lens', chapter: 2, title: 'The Tool', locked: false, opensAt: now - 1, note: 'Your Night Owls saw a small lens near the door. Which item from the Super Store has a lens?' },
    hints: [{ tier: 1, text: 'A lens is part of a camera.' }], nextHint: { tier: 2, price: 2 } } };
base.live = { id: 'c002', no: 2, title: 'The Sleeping Guard', status: 'open', start: now - 3600e3, closes: now + 5 * 86400e3, open: 2, step: 2, total: 10, doneAt: null };
base.demo = { id: 'demo', no: 0, title: 'The Silent Watcher', status: 'demo', start: 0, closes: 0, open: 5, step: 0, total: 10, doneAt: null };
base.next = { title: 'The Bitter Gift', start: now + 4 * 86400e3 };
base.stars = { demo: { avg: 5, n: 1 }, c002: { avg: 4.3, n: 12 } };
base.resume = { ...base.live, id: '' };
// A 1x1 grey JPEG: the server sends each case picture as a data URL.
const PIC = 'data:image/gif;base64,R0lGODlhAQABAIAAAICAgP///yH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==';
const clone = (o) => JSON.parse(JSON.stringify(o));
const reveal = clone(base);
Object.assign(reveal.case.current, { label: '5A', chapter: 5, title: 'The Reveal', sub: 'Lineup', note: 'Three suspects. Pick the one that matches all clues.', options: ['Vex', 'Mira', 'Dax'],
  cards: [{ name: 'Vex', text: 'Films all things.' }, { name: 'Mira', text: 'Grows potatoes.' }, { name: 'Dax', text: 'Sells cameras.' }] });
reveal.case.step = 8; reveal.case.hints = []; reveal.case.nextHint = { tier: 1, price: 1 };

const fails = [];
const check = (ok, msg) => { if (!ok) fails.push(msg); };
check(!SCRIPT.includes('base64,'), 'the script must not carry pictures: they come from the server');
const PAGE = '<html><head></head><body style="margin:0;background:#242424"><div id="nav-friends_list"><div><a href="#"><span class="linkName">Friends</span></a></div></div><div class="content-wrapper" role="main" style="max-width:784px;margin:0 auto;padding:10px"><div style="color:#888">Torn page</div></div></body></html>';

// Opens the years, then the months, of the Cases list (they start collapsed).
async function unfold(page) {
  for (const c of ['y', 'm']) while (await page.$(`#tmh .tmh-grp.${c}[aria-expanded="false"]`)) await page.click(`#tmh .tmh-grp.${c}[aria-expanded="false"]`);
}
async function open(width, state, gm) {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: shots ? 2 : 1 });
  const urls = [];
  await page.exposeFunction('__srv', (method, url, data) => {
    urls.push(method + ' ' + url + ' ' + (data || ''));
    if (url.endsWith('/answer')) return JSON.stringify(JSON.parse(data).answer.toLowerCase() === 'spy camera' ? { correct: true } : { correct: false });
    if (url.endsWith('/hint')) return new Promise((ok) => setTimeout(() => ok(JSON.stringify({ ok: true, tier: 2, state })), 400)); // a slow server
    if (url.endsWith('/rate')) return JSON.stringify({ ok: true, done: 'Thank you for the rating.', state });
    if (url.endsWith('/unlock')) return JSON.stringify({ ok: true, balance: 1 });
    if (url.includes('/pic?id=')) return JSON.stringify({ src: PIC });
    return JSON.stringify(state);
  });
  await page.route('https://www.torn.com/x.php', (r) => r.fulfill({ contentType: 'text/html', body: PAGE }));
  page.on('pageerror', (e) => fails.push('page error: ' + e.message));
  await page.goto('https://www.torn.com/x.php');
  await page.evaluate((g) => {
    window.__gm = g || { 'tmh.key': 'aaaaaaaaaaaaaaaa' };
    window.GM_getValue = (k, d) => (k in __gm ? __gm[k] : d);
    window.GM_setValue = (k, v) => { __gm[k] = v; };
    window.GM_xmlhttpRequest = (o) => window.__srv(o.method, o.url, o.data || null).then((t) => o.onload({ status: 200, responseText: t }));
  }, gm);
  await page.addScriptTag({ content: SCRIPT });
  await page.click('#nav-tmh a');
  return { browser, page, urls };
}
async function common(page, name) {
  const wide = await page.evaluate(() => [...document.querySelectorAll('#tmh, #tmh *')].filter((e) => e.scrollWidth > e.clientWidth + 1 && !['auto', 'scroll'].includes(getComputedStyle(e).overflowX) && getComputedStyle(e).overflowX !== 'visible').map((e) => e.className || e.tagName));
  check(!wide.length, `${name}: horizontal overflow in ${wide.join(',')}`);
  const doc = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  check(doc <= 0, `${name}: page wider than the screen by ${doc}px`);
  if (shots) { mkdirSync(resolve(here, 'shots'), { recursive: true }); await page.locator('#tmh-page').screenshot({ path: resolve(here, `shots/${name}.png`) }); }
}

{ // PC, weekly case
  const { browser, page, urls } = await open(1280, base);
  await page.waitForSelector('#tmh .tmh-top');
  await page.waitForTimeout(200);
  check(urls[0].includes('/state ') && urls.some((u) => u.includes('/state?case=live')), 'first pick: ' + urls.join(' | '));
  const t = await page.textContent('#tmh');
  check(t.includes('Chapter two story.') && t.includes('Chapter 2: The Tool · The lens'), 'story or step head');
  check(/Time left: 4d 23h 59m \d+s/.test(t), 'time left');
  check((await page.locator('#tmh .tmh-hl').count()) === 4 && t.includes('Balance4 credits') && t.includes('Hint 1: A first clueCosts: 1 credit') && t.includes('Hint 2: A stronger clueCosts: 2 credits') && t.includes('Hint 3: The answerCosts: 3 credits') && t.indexOf('Purchase credits') < t.indexOf('Hint 1:') && t.indexOf('Balance') < t.indexOf('Purchase credits') && t.includes('A lens is part of a camera.') && t.includes('mystery hunt minigame'), 'hint cards');
  check(t.includes('The Shelf') && t.includes('2/2 steps') && t.includes('Chapter 2: The Tool') && !t.includes('The receipt') && !t.includes('Previous story'), 'chapter list');
  // Transaction history: folded, opens nested under the Balance row, Torn event-log rows with TCT time
  check(!t.includes('You bought the past case'), 'history must start folded');
  await page.click('#tmh [data-act="hist"]');
  const ev = await page.$$eval('#tmh .tmh-hist .tmh-ev', (l) => l.map((x) => x.textContent));
  check(ev.length === 2 && ev[0] === 'You bought the past case Old Two for 3 credits.19:00:0622/12/26', 'history rows: ' + ev.join(' | '));
  check(!t.includes('Old One') && t.includes('1970'), 'past weeks do not start collapsed');
  await unfold(page);
  const t2 = await page.textContent('#tmh');
  const r = await page.evaluate(() => {
    const R = (q) => document.querySelector(q).getBoundingClientRect().right;
    return [R('#tmh [data-act="hist"]'), R('#tmh [data-act="buy"]'), R('#tmh [data-act="unlock"]'), R('#tmh .tmh-cl:not(.off) .tmh-cc')];
  });
  check(Math.abs(r[0] - r[1]) < 1.5 && Math.abs(r[2] - r[3]) < 1.5, 'right edges: history/buy ' + r[0] + '/' + r[1] + ', case buy/count ' + r[2] + '/' + r[3]);
  await page.click('#tmh [data-act="hist"]');
  check(!(await page.textContent('#tmh')).includes('You bought the past case'), 'history does not fold');
  const yel = await page.evaluate(() => [...document.querySelectorAll('#tmh *')].filter((e) => /215, 226, 74/.test(getComputedStyle(e).backgroundColor + getComputedStyle(e).color)).length);
  check(yel === 0, 'yellow left in the game: ' + yel);
  const hh = await page.$$eval('#tmh .tmh-hrows .tmh-hl', (l) => l.map((x) => Math.round(x.getBoundingClientRect().height)));
  check(new Set(hh).size === 1, 'hint rows not the same height: ' + hh.join(','));
  // Chapters: one row of tabs in the case card; a click shows the story of that chapter there.
  const tabs = await page.$$eval('#tmh .tmh-ch', (l) => l.map((x) => x.querySelector('b').textContent + ':' + x.querySelector('small').textContent + (x.disabled ? ':off' : '')));
  check(tabs.join('|') === 'The Shelf:2/2 steps|The Tool:0/2 steps|Chapter 3:Locked:off|Chapter 4:Locked:off|Chapter 5:Locked:off', 'chapter tabs: ' + tabs.join('|'));
  check((await page.$$eval('#tmh .tmh-ch', (l) => new Set(l.map((x) => x.getBoundingClientRect().top)).size)) === 1, 'chapter tabs are not on one row');
  // The full story: the start, then each chapter title with its parts. No step titles in it.
  const story = await page.$$eval('#tmh .tmh-story > *', (l) => l.map((x) => x.textContent).join('|'));
  check(story === 'Alex, a thief broke in.|Chapter 1: The Shelf|Chapter one story.|Chapter two story.', 'full story: ' + story);
  await page.setViewportSize({ width: 1280, height: 300 });
  const top = (q) => page.evaluate((x) => Math.round(document.querySelector(x).getBoundingClientRect().top), q);
  await page.evaluate(() => scrollTo(0, 0));
  await page.click('#tmh [data-act="ch"][data-v="1"]');
  await page.waitForTimeout(700);
  check(Math.abs((await top('#tmh .tmh-chh')) - 60) < 3, 'a chapter tab does not go to its story: ' + (await top('#tmh .tmh-chh')));
  await page.click('#tmh [data-act="ch"][data-v="2"]');
  await page.waitForTimeout(700);
  check(Math.abs((await top('#tmh .tmh-hr')) - 60) < 3, 'a chapter with no story does not go to its question: ' + (await top('#tmh .tmh-hr')));
  await page.setViewportSize({ width: 1280, height: 900 });
  check(await page.evaluate(() => [...document.querySelectorAll('#tmh .note a')].some((x) => x.textContent === 'Super Store')), 'Super Store link');
  // Not solved: no leaderboard, also when a saved state still has it. The box tells when it shows.
  check((await page.textContent('#tmh .tmh-lbw')) === 'LeaderboardYou see the leaderboard after you solve this case.' && !(await page.textContent('#tmh')).includes('Watson'), 'leaderboard before the case is solved: ' + (await page.textContent('#tmh .tmh-lbw')));
  const tiles = await page.$$eval('#tmh .tmh-cl .tmh-cn b', (l) => l.map((x) => x.textContent));
  check(tiles.join('|') === base.live.title + '|The Bitter Gift|Old One|Old Two|The Silent Watcher', 'case list: ' + tiles.join('|'));
  check((await page.locator('#tmh .tmh-cl.cur').count()) === 1 && /This weekThe Sleeping GuardCloses \w+/.test(t), 'case on screen in the list');
  check(t2.includes('Past · 3 credits') && /Purchased, \w+/.test(t2) && !t.includes('minigame case') && !t.includes('Case 1') && (t.match(/Purchase credits with Xanax/g) || []).length === 1 && !/\dx Xanax/.test(t), 'credits text: one message, no Xanax prices');
  await page.click('#tmh [data-act="unlock"][data-v="c001"]');
  await page.waitForTimeout(200);
  check(urls.some((u) => u.startsWith('POST') && u.includes('/unlock')) && urls.some((u) => u.includes('/state?case=c001')), 'Buy past case: ' + urls.slice(-3).join(' | '));
  await page.click('#tmh [data-act="copy"]');
  await page.waitForSelector('#tmh .tmh-cred .ok');
  await page.waitForTimeout(100);
  check((await page.textContent('#tmh')).includes('Message copied to clipboard'), 'Copy message');
  const cy = await page.evaluate(() => [...document.querySelectorAll('#tmh .tmh-copy > *')].map((x) => { const b = x.getBoundingClientRect(); return [b.left, b.top + b.height / 2]; }));
  check(cy.length === 2 && cy[1][0] > cy[0][0] && Math.abs(cy[0][1] - cy[1][1]) < 1.5, 'copied text not right of the button, centered: ' + JSON.stringify(cy));
  // A second press while the server is slow: the button is grey at once, one request only, with the hint number.
  const n0 = urls.length;
  await page.click('#tmh [data-act="buy"]');
  check(await page.evaluate(() => document.querySelector('#tmh [data-act="buy"]').disabled), 'Buy not grey at once');
  await page.click('#tmh [data-act="buy"]', { force: true }).catch(() => {});
  await page.waitForTimeout(600);
  const after = urls.slice(n0);
  check(after.filter((u) => u.includes('/hint')).length === 1 && after.some((u) => u.includes('/hint') && u.includes('"tier":')) && !after.some((u) => u.includes('/state')), 'Buy: one /hint with tier, no second /state: ' + after.join(' | '));
  await page.fill('#tmh-ans', 'RS232 Cable');
  await page.click('#tmh [data-act=answer]');
  await page.waitForFunction(() => document.getElementById('tmh').textContent.includes('Not correct'));
  check(await page.evaluate(() => document.activeElement && document.activeElement.id === 'tmh-ans'), 'answer box not focused after Send');
  await common(page, 'pc-step');
  await page.click('#tmh [data-act="play"][data-v="demo"]');
  await page.waitForTimeout(200);
  check(urls.some((u) => u.includes('/state?case=demo')), 'Play demo did not ask the demo');
  await browser.close();
}
{ // Phone: the same layout as on PC
  const { browser, page } = await open(390, base);
  await page.waitForSelector('#tmh .tmh-top');
  const t = await page.textContent('#tmh');
  check((await page.locator('#tmh .tmh-hl').count()) === 4 && (await page.locator('#tmh .tmh-cl').count()) === 3 && t.includes('A lens is part of a camera.'), 'phone layout');
  await unfold(page);
  check((await page.locator('#tmh .tmh-cl').count()) === 5, 'phone: past cases');
  await common(page, 'phone-step');
  await browser.close();
}
for (const w of [1280, 390]) { // suspect cards
  const { browser, page } = await open(w, reveal);
  await page.waitForSelector('#tmh .card');
  check((await page.locator('#tmh .card').count()) === 3 && (await page.locator('#tmh [data-act="pick"]').count()) === 3, 'suspects @' + w);
  await common(page, 'reveal-' + w);
  await browser.close();
}
const demo = clone(base);
Object.assign(demo.case, { demo: true, status: 'demo', board: [], nextHint: { tier: 2, price: 0 } });
demo.resume = { ...demo.demo };
for (const w of [1280, 390]) {
  const { browser, page, urls } = await open(w, demo);
  await page.waitForSelector('#tmh .tmh-cl');
  await page.waitForTimeout(200);
  const t = await page.textContent('#tmh');
  check(urls.some((u) => u.includes('/state?case=demo')), 'resume demo');
  check(t.includes('Demo case') && t.includes('Free') && !t.includes('Leaderboard') && t.includes('mystery hunt minigame') && t.includes('Balance4 credits'), 'demo text @' + w);
  await page.click('#tmh .tmh-pic');
  check(await page.isVisible('#tmh .tmh-zoom img'), 'picture does not open larger @' + w);
  await page.click('#tmh .tmh-zw img');
  check(await page.isVisible('#tmh .tmh-zoom'), 'a click on the picture closes it @' + w);
  await page.mouse.click(5, 5);
  check(!(await page.$('#tmh .tmh-zoom')), 'a click outside does not close the picture @' + w);
  if (w === 1280) check(await page.evaluate(() => { const b = document.querySelector('#tmh [data-act="buy"]'); return b && !b.disabled && b.textContent === 'Open'; }), 'demo Open button');
  await common(page, 'demo-' + w);
  await browser.close();
}
const solved = clone(base);
Object.assign(solved.case, { doneAt: now - 60e3, tale: ['Start', ...[1, 2, 3, 4, 5].flatMap((i) => ['Part ' + i + 'a', 'Part ' + i + 'b']), 'The end'], step: 10, current: null, chapters: [1, 2, 3, 4, 5].map((i) => ({ title: 'Title ' + i, steps: ['Sub ' + i + 'a', 'Sub ' + i + 'b'] })) });
{
  const { browser, page, urls } = await open(1280, solved);
  await page.waitForSelector('#tmh .tmh-top');
  const t = await page.textContent('#tmh');
  check(t.includes('Case solved') && !(await page.$('#tmh .tmh-hl')) && t.includes('Title 5') && (await page.$$eval('#tmh .tmh-story > *', (l) => l.map((x) => x.textContent).join('|'))) === 'Start|' + [1, 2, 3, 4, 5].map((i) => `Chapter ${i}: Title ${i}|Part ${i}a|Part ${i}b`).join('|') + '|The end', 'solved');
  // Rating: Send stays grey until a star is selected; the text stays when the panel is built again
  check(t.includes('Rate this case') && (await page.locator('#tmh .tmh-star').count()) === 5 && (await page.evaluate(() => document.querySelector('#tmh [data-act="rate"]').disabled)), 'rating box');
  await page.fill('#tmh-fb', 'Nice story');
  await page.click('#tmh .tmh-star[data-v="4"]');
  check((await page.locator('#tmh .tmh-star.on').count()) === 4 && (await page.inputValue('#tmh-fb')) === 'Nice story', 'stars or text lost');
  await page.click('#tmh [data-act="rate"]');
  await page.waitForTimeout(200);
  check(urls.some((u) => u.includes('/rate') && u.includes('"stars":4') && u.includes('Nice story')), 'rate request: ' + urls.slice(-2).join(' | '));
  check((await page.textContent('#tmh')).includes('Thank you for the rating.'), 'rating result');
  // The message is in the vertical middle of its button (rating and Copy message).
  await page.click('#tmh [data-act="copy"]');
  await page.waitForSelector('#tmh .tmh-cred .ok');
  const off = await page.evaluate(() => [...document.querySelectorAll('#tmh .tmh-copy')].map((e) => { const m = (x) => { const r = x.getBoundingClientRect(); return r.top + r.height / 2; }; const t = e.querySelector('.ok'); return t ? Math.abs(m(t) - m(e.querySelector('button'))) : 99; }));
  check(off.length === 2 && off.every((d) => d <= 1), 'message not in the middle of the button: ' + off);
  // The average rating shows on the rated cases only; a case row reacts to the mouse.
  await unfold(page);
  const rows = await page.evaluate(() => [...document.querySelectorAll('#tmh .tmh-cl')].map((r) => r.querySelector('b').textContent + ':' + ((r.querySelector('.tmh-avg') || {}).textContent || '')));
  check(rows.includes('The Silent Watcher:5.0') && rows.includes('The Sleeping Guard:4.3') && rows.includes('Old One:'), 'case stars: ' + rows);
  const look = () => page.evaluate(() => { const r = document.querySelector('#tmh .tmh-cl'); return getComputedStyle(r).backgroundColor + getComputedStyle(r.querySelector('.tmh-ci')).transform; });
  const still = await look();
  await page.hover('#tmh .tmh-cl');
  await page.waitForTimeout(300);
  check((await look()) !== still, 'no hover animation on a case row');
  await common(page, 'solved-rate');
  await browser.close();
}
for (const [min, locked] of [[5, false], [-1, true]]) { // the rating can change for 15 minutes only
  const st = clone(solved);
  st.case.rating = { stars: 3, text: 'My words', until: Date.now() + min * 60e3 };
  const { browser, page } = await open(390, st);
  await page.waitForSelector('#tmh .tmh-stars');
  const t = await page.textContent('#tmh');
  check(!!(await page.$('#tmh [data-act="rate"]')) !== locked && t.includes('You can change your rating until') !== locked && t.includes('My words') && (await page.locator('#tmh .tmh-stars .tmh-star.on').count()) === 3, 'rating time, locked=' + locked);
  await common(page, 'rating-' + (locked ? 'locked' : 'open'));
  await browser.close();
}
const big = clone(solved);
big.case.board = Array.from({ length: 20 }, (_, i) => ({ id: i === 11 ? 123 : 1000 + i, name: 'P' + (i + 1), at: Date.now() - (20 - i) * 60e3 }));
{
  const { browser, page } = await open(1280, big);
  await page.waitForSelector('#tmh .tmh-lb');
  check((await page.$$eval('#tmh .tmh-lb th', (l) => l.map((x) => x.textContent).join('|'))) === 'Position|Player|Finished', 'leaderboard head');
  const rows = await page.evaluate(() => [...document.querySelectorAll('#tmh .tmh-lb tbody tr')].map((r) => [...r.children].slice(0, 2).map((c) => c.textContent.trim()).join(' ').trim()));
  check(rows.join('|').replace(/ +/g, ' ') === '#1 P1|#2 P2|#3 P3|#4 P4|#5 P5|...|#12 P12|...|#20 P20' && (await page.locator('#tmh .tmh-lb td .tmh-ico svg').count()) === 3, 'board rows: ' + rows.join('|'));
  check(!/[\u{1F300}-\u{1FAFF}\u2713\u2715\u25B6]/u.test(await page.textContent('#tmh')), 'emoji icon left in the game');
  await browser.close();
}
for (const [status, doneAt, want] of [['closed', null, 'Only players who solved this case see the leaderboard.'], ['replay', null, 'You see the leaderboard after you solve this case.'], ['replay', now, 'Nobody solved this case before it closed.']]) {
  const st = clone(solved);
  Object.assign(st.case, { status, doneAt, solution: [] }, doneAt ? { board: [] } : { step: 2, current: base.case.current });
  if (!doneAt) delete st.case.board; // as the server sends it
  const { browser, page } = await open(390, st);
  await page.waitForSelector('#tmh .tmh-lbw');
  check((await page.textContent('#tmh .tmh-lbw')).endsWith(want), `leaderboard text, ${status}: ` + (await page.textContent('#tmh .tmh-lbw')));
  await common(page, 'board-' + status);
  await browser.close();
}
const devState = clone(base);
devState.dev = [{ act: 'hint', label: 'Open the next hint (free)' }];
devState.future = [3, 4, 5, 6, 7].map((n) => ({ id: 'c00' + n, no: n, title: 'Later ' + n, start: now + n * 7 * 86400e3, step: 0, total: 10, doneAt: null }));
devState.ratings = [{ id: 'c002', title: 'The Sleeping Guard', n: 2, avg: 4.5, list: [{ player: 77, name: 'Alex', stars: 5, text: 'Great', at: now - 3600e3 }, { player: 78, name: 'Bo', stars: 4, text: '', at: now - 7200e3 }] }];
{
  const { browser, page, urls } = await open(1280, devState);
  await page.waitForSelector('#tmh-devsw');
  check(!(await page.$('#tmh [data-act="dev"]')), 'dev buttons show while dev mode is off');
  // Home and Developer mode: a clear space between them and the same sequence, also after the Home page.
  const links = async (when) => {
    for (const w of [1280, 390, 320]) {
      await page.setViewportSize({ width: w, height: 900 });
      const g = await page.evaluate(() => { const r = (q) => document.querySelector(q).getBoundingClientRect(); const d = r('#tmh-devsw'), h = r('#tmh-home'); return [h.left - d.right, h.top + h.height / 2 - d.top - d.height / 2, h.right - innerWidth]; });
      check(g[0] >= 13 && g[0] <= 16 && Math.abs(g[1]) < 1 && g[2] <= 0, `Home and Developer mode, ${when} @${w}: ${g}`);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
  };
  await links('first');
  await page.click('#tmh-home');
  await page.click('#tmh .tmh-go button');
  await page.waitForSelector('#tmh-home');
  await links('after the Home page');
  await page.click('#tmh-devsw');
  await page.click('#tmh [data-act="dev"]');
  await page.waitForTimeout(300);
  check(urls.some((u) => u.includes('/dev') && u.includes('"act":"hint"')), 'dev button did not call /dev');
  const dt = await page.textContent('#tmh');
  check((await page.locator('#tmh .tmh-lb tbody tr').count()) >= 7 && dt.includes('(sample, only developers see this row)'), 'dev sample players on the board');
  check(dt.includes('Ratings and feedback') && /The Sleeping Guard\s*4\.5\s*\(2 ratings\)/.test(dt), 'dev ratings list');
  // Developer mode: all cases open. The unbought past case shows as for a player (lock and Buy), but a click plays it; the later cases are playable rows, 3 at first.
  const heads = async () => (await page.$$eval('#tmh .tmh-sect', (l) => l.map((x) => x.textContent))).join('|');
  check((await heads()) === 'This week|Next week|Later weeks|Past weeks|Demo', 'dev sections: ' + (await heads()));
  await unfold(page);
  check(!!(await page.$('#tmh [data-act="unlock"][data-v="c001"]')) && !!(await page.$('#tmh .tmh-cl[data-act="play"][data-v="c001"]')), 'dev: past case not playable');
  check((await page.locator('#tmh .tmh-cl[data-act="play"][data-v^="c00"]').count()) >= 7 && (await page.textContent('#tmh')).includes('Later 7'), 'dev: later cases listed');
  check(!(await page.isVisible('#tmh .tmh-rv')), 'ratings list is not collapsed at the start');
  await page.click('#tmh .tmh-rd summary');
  await page.waitForTimeout(50);
  check(await page.isVisible('#tmh .tmh-rv') && (await page.textContent('#tmh')).includes('Great'), 'dev feedback text');
  // Refund shows on the purchased case only, and does not open the case.
  check((await page.$$eval('#tmh [data-act="refund"]', (a) => a.map((x) => x.dataset.v).join())) === 'c009', 'refund links');
  const before = urls.length;
  await page.click('#tmh [data-act="refund"]');
  await page.waitForTimeout(200);
  const sent = urls.slice(before).filter((u) => !u.includes('/pic')).join(' | ');
  check(sent.includes('"act":"refund"') && sent.includes('"refund":"c009"') && !sent.includes('/state?case=c009'), 'refund request: ' + sent);
  check(await page.isVisible('#tmh .tmh-rv'), 'an open ratings list folds after a new render');
  await browser.close();
}
{
  const { browser, page } = await open(1280, base);
  await page.waitForSelector('#tmh .tmh-top');
  check(!(await page.$('#tmh-devsw')), 'dev switch shows for a normal player');
  check(!(await page.textContent('#tmh')).includes('(sample'), 'sample players show for a normal player');
  await page.click('#tmh [data-act="delkey"]');
  check((await page.textContent('#tmh')).includes('Key removed.') && !!(await page.$('#tmh-key')), 'Remove key');
  await browser.close();
}
{ // Mobile and Torn PDA menu: Friends with no "Lists" header above it. The row must still show.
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
{ // The Cases list: sections, years and months; search, filters, sort and number of rows. Only shown rows ask for a picture.
  const many = clone(base);
  // Past 0-2 (Nov 2026) finished, 3-4 (Dec 2026) in progress, 5-7 not started (5 Dec 2026, 6-7 Jan 2027); 6-7 not purchased.
  const at = [[2026, 10, 2], [2026, 10, 16], [2026, 10, 30], [2026, 11, 7], [2026, 11, 14], [2026, 11, 28], [2027, 0, 1], [2027, 0, 18]];
  many.past = Array.from({ length: 8 }, (_, i) => ({ id: 'c1' + i, no: 10 + i, title: 'Past ' + 'HGFEDCBA'[i], start: Date.UTC(...at[i]), unlocked: i < 6, total: 10, step: i < 3 ? 10 : i < 5 ? i : 0, doneAt: i < 3 ? 5000 : null }));
  many.stars = { c10: { avg: 4.5, n: 2 }, c11: { avg: 3, n: 1 } };
  const { browser, page, urls } = await open(1280, many);
  await page.waitForSelector('#tmh .tmh-top');
  await page.waitForTimeout(300);
  const titles = () => page.$$eval('#tmh .tmh-cl .tmh-cn b', (b) => b.map((x) => x.textContent));
  const past = async () => (await titles()).filter((x) => x.startsWith('Past')).map((x) => x.slice(5)).join('');
  const menu = (v) => page.click(`#tmh [data-act="cmenu"][data-v="${v}"]`);
  const pick = (act, v) => page.click(`#tmh [data-act="${act}"][data-v="${v}"]`);
  const text = () => page.textContent('#tmh .tmh-cwrap');
  // The list as text: "# section", "> closed group", "v open group", "- case".
  const tree = () => page.$$eval('#tmh .tmh-sect, #tmh .tmh-grp, #tmh .tmh-cl', (l) => l.map((e) => (e.matches('.tmh-sect') ? '# ' + e.textContent : e.matches('.tmh-grp') ? (e.getAttribute('aria-expanded') === 'true' ? 'v ' : '> ') + e.textContent : '- ' + e.querySelector('.tmh-cn b').textContent)).join('|'));
  const grp = (n) => page.click(`#tmh .tmh-grp:text-is("${n}")`);
  const total = 8 + 3; // the demo, this week and the next case
  const top = '# This week|- The Sleeping Guard|# Next week|- The Bitter Gift|# Past weeks|';
  const end = '|# Demo|- The Silent Watcher';
  check((await tree()) === top + '> 2027|> 2026' + end, 'first list: ' + (await tree()));
  check(!urls.some((u) => /pic\?id=c1\d/.test(u)), 'a case in a collapsed month asked for its picture');
  check(!(await page.$('#tmh .tmh-cnt')) && !(await page.$('#tmh [data-act="cmenu"][data-v="rows"]')), 'Show has no function here: it must not be in the bar');
  await grp('2026');
  check((await tree()) === top + '> 2027|v 2026|> December 2026|> November 2026' + end, 'open a year: ' + (await tree()));
  await grp('December 2026');
  check((await tree()) === top + '> 2027|v 2026|v December 2026|- Past C|- Past D|- Past E|> November 2026' + end, 'open a month: ' + (await tree()));
  await page.waitForTimeout(300); // the pictures of the month arrive and the panel renders again
  check((await page.evaluate(() => document.activeElement.textContent)) === 'December 2026', 'the month loses the keyboard focus');
  await grp('2027');
  await grp('January 2027');
  check((await past()) === 'ABCDE', 'a case that starts on 1 January 00:00 TCT belongs to January: ' + (await tree()));
  await grp('January 2027');
  await grp('2027');
  await grp('2026');
  check((await tree()) === top + '> 2027|> 2026' + end, 'collapse: ' + (await tree()));
  // A search or a filter opens the months that have a result. A click can collapse them.
  await page.click('#tmh-q');
  await page.keyboard.type('past c');
  check((await tree()) === '# Past weeks|v 2026|v December 2026|- Past C' && (await page.evaluate(() => document.activeElement.id)) === 'tmh-q', 'search: ' + (await tree()));
  await grp('December 2026');
  check((await tree()) === '# Past weeks|v 2026|> December 2026', 'collapse a month in the results: ' + (await tree()));
  await page.click('#tmh-q');
  await page.keyboard.type('zz');
  check((await text()).includes('No cases found') && (await text()).includes('Clear filters'), 'no result: ' + (await text()));
  await page.click('#tmh [data-act="fclear"]');
  check((await tree()) === top + '> 2027|> 2026' + end && (await page.inputValue('#tmh-q')) === '', 'Clear filters: ' + (await tree()));
  await menu('filter');
  await pick('cfilter', 'past');
  check((await past()) === 'ABCDEF' && (await text()).includes('6 of 8 cases'), 'Show 6 limits a filtered list: ' + (await text()));
  await menu('rows');
  await pick('crows', 'all');
  check((await past()) === 'ABCDEFGH' && (await text()).includes('8 of 8 cases'), 'Show all');
  check(!(await page.$('#tmh .tmh-dd.dropdown-opened')), 'the menu did not close after a selection');
  await menu('filter');
  await pick('cfilter', 'past');
  await pick('cfilter', 'done');
  check((await titles()).join() === 'Past F,Past G,Past H' && !!(await page.$('#tmh .tmh-dd.dropdown-opened')), 'Finished: ' + (await titles()).join());
  await pick('cfilter', 'now');
  check((await past()) === 'DEFGH', 'Finished + In progress: ' + (await past()));
  await pick('cfilter', 'past');
  await pick('cfilter', 'top');
  check((await titles()).join() === 'Past H' && (await page.textContent('#tmh [data-v="filter"]')) === 'Filter (4)', '4 filters: ' + (await titles()).join());
  await page.mouse.click(5, 5);
  check(!(await page.$('#tmh .tmh-dd.dropdown-opened')), 'a click outside did not close the menu');
  await page.click('#tmh [data-act="fclear"]');
  await menu('filter');
  await pick('cfilter', 'buy');
  check((await titles()).join() === 'Past A,Past B', 'Not purchased: ' + (await titles()).join());
  await pick('cfilter', 'buy');
  await pick('cfilter', 'new');
  check((await past()) === 'ABC', 'Not started: ' + (await past()));
  await pick('cfilter', 'new');
  await page.keyboard.press('Escape');
  check(!(await page.$('#tmh .tmh-dd.dropdown-opened')), 'Escape did not close the menu');
  // Sort: this week stays at the top. By date: the years and months stay. By name, rating or progress: one list.
  const sorted = async (v) => { await menu('sort'); await pick('csort', v); return past(); };
  await sorted('old');
  check((await tree()) === top + '> 2026|> 2027' + end, 'Oldest first: ' + (await tree()));
  await unfold(page);
  check((await past()) === 'HGFEDCBA' && (await sorted('new')) === 'ABCDEFGH' && (await sorted('week')) === 'ABCDEFGH', 'sort by date');
  check((await sorted('za')) === 'HGFEDCBA' && (await sorted('az')) === 'ABCDEFGH', 'sort by name');
  check((await sorted('stars')).startsWith('HG') && (await sorted('part')).startsWith('FGHDE'), 'sort by rating and progress: ' + (await past()));
  check((await tree()).startsWith(top + '- Past') && (await tree()).endsWith(end) && !(await page.$('#tmh .tmh-grp')), 'one list: ' + (await tree()));
  await menu('rows');
  await pick('crows', '6');
  check((await past()).length === 6 && (await text()).includes(`${total - 2} of ${total} cases`), 'Show 6 in one list: ' + (await text()));
  await sorted('week');
  await menu('filter');
  await page.focus('#tmh [data-act="cfilter"][data-v="done"]');
  await page.keyboard.press('Enter');
  check((await past()).length === 3 && (await page.evaluate(() => document.activeElement.dataset.v)) === 'done', 'filter with the keyboard');
  const shut = await page.$$eval('#tmh .tmh-dd.dropdown-opened ul', (u) => u.some((e) => e.scrollHeight > e.clientHeight || e.scrollWidth > e.clientWidth));
  check(!shut, 'the filter menu hides some filters');
  for (const w of [390, 320]) {
    await page.setViewportSize({ width: w, height: 800 });
    const out = await page.$$eval('#tmh .tmh-fbar, #tmh .tmh-fbar *', (l) => l.filter((e) => e.getBoundingClientRect().right > innerWidth || e.getBoundingClientRect().left < 0).length);
    check(!out, `filter bar outside the screen at ${w}px: ${out}`);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await common(page, 'many-past');
  await browser.close();
}
for (const w of [1280, 390]) { // The Home page: shown one time after the first key, until the player starts a case. The Home link shows it again.
  const first = clone(base);
  delete first.resume;
  first.live.step = first.case.step = 0;
  const { browser, page, urls } = await open(w, first, {});
  const home = () => page.isVisible('#tmh .tmh-home');
  check(!(await home()) && !(await page.$('#tmh-home')), 'Home shows before a key @' + w);
  await page.fill('#tmh-key', 'aaaaaaaaaaaaaaaa');
  await page.click('#tmh [data-act="key"]');
  await page.waitForSelector('#tmh .tmh-home');
  await page.waitForTimeout(200);
  const t = await page.textContent('#tmh');
  check(t.includes('Hello, Alex.') && t.includes('What you do') && t.includes('Key facts') && !(await page.$('#tmh .tmh-chs')) && !(await page.$('#tmh-home')), 'Home text @' + w);
  check((await page.locator('#tmh .tmh-home ol li').count()) === 4 && t.includes('1, 2 and 3 credits') && t.includes('You can unlock them with credits.'), 'Home steps and prices @' + w);
  const kf = await page.$$eval('#tmh .tmh-kf b', (l) => l.map((x) => x.textContent).join('|'));
  check(kf === 'Demo case|New case|Chapters|Answers|Hints|Past cases', 'key facts: ' + kf);
  const go = await page.$$eval('#tmh .tmh-go button', (l) => l.map((x) => x.textContent + ':' + x.dataset.v));
  check(go.join('|') === 'Start: The Sleeping Guard:|Try the demo case:demo', 'Home buttons: ' + go.join('|'));
  await common(page, 'home-' + w);
  // Closed before the start: the Home page shows again.
  await page.evaluate(() => { location.hash = ''; });
  await page.waitForSelector('#tmh', { state: 'detached' });
  await page.click('#nav-tmh a');
  await page.waitForTimeout(200);
  check(await home(), 'Home is lost before the start @' + w);
  await page.click('#tmh .tmh-go [data-v="demo"]');
  await page.waitForSelector('#tmh .tmh-chs');
  check(!(await home()) && urls.some((u) => u.includes('/state?case=demo')), 'Home button does not open the case @' + w);
  await page.evaluate(() => { location.hash = ''; });
  await page.waitForSelector('#tmh', { state: 'detached' });
  await page.click('#nav-tmh a');
  await page.waitForTimeout(200);
  check(!(await home()), 'Home shows again after the start @' + w);
  await page.click('#tmh-home');
  check(await home(), 'Home link @' + w);
  await browser.close();
}
{ // A player who played before (on a different device) adds the key: no Home page.
  const { browser, page } = await open(1280, base, {});
  await page.fill('#tmh-key', 'aaaaaaaaaaaaaaaa');
  await page.click('#tmh [data-act="key"]');
  await page.waitForSelector('#tmh .tmh-chs');
  await page.waitForTimeout(200);
  check(!(await page.$('#tmh .tmh-home')), 'Home shows to a player who played before');
  // One case in progress: Continue opens it.
  await page.click('#tmh-home');
  const go = await page.$$eval('#tmh .tmh-go button', (l) => l.map((x) => x.textContent).join('|'));
  check(go === 'Continue an open case|Try the demo case', 'Home buttons, one open case: ' + go);
  await page.click('#tmh [data-act="resume"]');
  await page.waitForTimeout(200);
  check(!!(await page.$('#tmh .tmh-chs')) && (await page.textContent('#tmh [data-v="filter"]')) === 'Filter', 'Continue with one open case');
  await browser.close();
}
for (const w of [1280, 390]) { // More than one case in progress: Continue goes to the Cases list, with only the open cases.
  const more = clone(base);
  more.demo.step = 3;
  Object.assign(more.past[0], { step: 4, total: 10 }); // not purchased: the player cannot continue it
  Object.assign(more.past[1], { step: 5, total: 10 });
  const { browser, page } = await open(w, more);
  await page.waitForSelector('#tmh .tmh-chs');
  await page.waitForTimeout(200);
  await page.click('#tmh-home');
  const go = await page.$$eval('#tmh .tmh-go button', (l) => l.map((x) => x.textContent).join('|'));
  check(go === 'Continue an open case', 'Home buttons, 3 open cases: ' + go);
  await page.click('#tmh [data-act="resume"]');
  await page.waitForTimeout(900);
  const names = await page.$$eval('#tmh .tmh-cl:not(.off) .tmh-cn b', (l) => l.map((x) => x.textContent).join('|'));
  check(names === 'The Sleeping Guard|Old Two|The Silent Watcher', 'open cases in the list: ' + names);
  const seen = await page.evaluate(() => { const b = document.querySelector('#tmh .tmh-fbar').getBoundingClientRect(); return b.top >= 0 && b.bottom < innerHeight; });
  check(seen, 'the Cases list is not on screen @' + w);
  await browser.close();
}
if (fails.length) { console.error('FAIL\n' + fails.join('\n')); process.exit(1); }
console.log('panel: OK');
