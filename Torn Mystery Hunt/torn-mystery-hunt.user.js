// ==UserScript==
// @name         Torn Minigame - Mystery Hunt
// @namespace    kamiren.torn-mystery-hunt
// @version      1.0.16
// @description  A detective minigame inside Torn. Each day a new clue sends you to a normal Torn page (a city shop, an item text). Find the answer, catch the thief, get on the leaderboard.
// @author       KamiRen [2805199]
// @license      MIT
// @match        https://www.torn.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @connect      mystery-hunt.yoonutz.workers.dev
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  const API = 'https://mystery-hunt.yoonutz.workers.dev';
  // The installed version, as the script manager reads it from the header (the Greasy Fork version).
  const VER = (typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.version) || '1.0.16';
  const OWNER = 2805199;
  const KEY = 'tmh.key';
  const REFRESH = 30000;
  let S = null; // last /state
  let err = '';
  let open = false;
  let busy = false;
  let timer = 0;
  let tick = 0;
  let flash = '';
  let removed = false;
  let ansFocus = false;
  let devClear = false; // after a tester is added, the Player ID box is empty again
  let replay = ''; // the case on screen: '' = the weekly case, 'demo', or an unlocked closed case
  let view = 'home'; // 'home' = the list of cases, 'case' = one case
  let devMsg = ''; // id of a closed case the player replays (after a $2m unlock)

  const store = {
    get(k, d) {
      try {
        if (typeof GM_getValue === 'function') return GM_getValue(k, d);
      } catch (e) {}
      return d;
    },
    set(k, v) {
      try {
        if (typeof GM_setValue === 'function') GM_setValue(k, v);
      } catch (e) {}
    },
  };

  function http(method, path, body) {
    const url = API + path;
    const headers = { Authorization: 'ApiKey ' + store.get(KEY, ''), 'Content-Type': 'application/json' };
    const data = body ? JSON.stringify(body) : undefined;
    const done = (status, text) => {
      let j = {};
      try {
        j = JSON.parse(text);
      } catch (e) {}
      if (status >= 400 && !j.error) j.error = 'Server error ' + status;
      return j;
    };
    if (typeof GM_xmlhttpRequest === 'function') {
      return new Promise((resolve) =>
        GM_xmlhttpRequest({
          method,
          url,
          headers,
          data,
          timeout: 20000,
          onload: (r) => resolve(done(r.status, r.responseText || '')),
          onerror: () => resolve({ error: 'Network error' }),
          ontimeout: () => resolve({ error: 'Timeout' }),
        }),
      );
    }
    const pda = method === 'POST' ? window.PDA_httpPost : window.PDA_httpGet;
    if (typeof pda === 'function') {
      const args = method === 'POST' ? [url, headers, data] : [url, headers];
      return Promise.resolve(pda.apply(window, args)).then((r) => done((r && (r.status || r.statusCode)) || 200, (r && (r.responseText || r.body || r.text)) || ''));
    }
    return fetch(url, { method, headers, body: data, cache: 'no-cache' })
      .then(async (r) => done(r.status, await r.text()))
      .catch(() => ({ error: 'Network error' }));
  }

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const money = (n) => (n >= 1e6 ? '$' + n / 1e6 + 'm' : '$' + n / 1e3 + 'k');
  const two = (n) => String(n).padStart(2, '0');
  // Key words in the story, steps and hints link to the Torn page where the player goes next.
  // Shops without a known direct link go to the City map, where each shop is.
  const CITY = 'https://www.torn.com/city.php';
  const LINKS = [
    ["Bits 'n' Bobs", 'https://www.torn.com/shops.php?step=bitsnbobs'],
    ['Super Store', CITY], ['Pharmacy', CITY], ['Post Office', CITY], ["Sally's Sweet Shop", CITY], ['Jewelry Store', CITY],
    ['Print Store', CITY], ["Big Al's Gun Shop", CITY], ['TC Clothing', CITY], ['Torn City', CITY],
  ];
  const LINK_RE = new RegExp(LINKS.map(([w]) => esc(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
  const linked = (s) => esc(s).replace(LINK_RE, (m) => `<a href="${LINKS.find(([w]) => esc(w) === m)[1]}" target="_blank" rel="noopener">${m}</a>`);
  function when(ms) {
    const d = new Date(ms);
    return two(d.getHours()) + ':' + two(d.getMinutes()) + ' your time (' + two(d.getUTCHours()) + ':' + two(d.getUTCMinutes()) + ' TCT)';
  }
  function day(ms) {
    return new Date(ms).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }) + ', ' + when(ms);
  }
  function clock(ms) {
    const s = Math.max(0, Math.floor((ms - Date.now()) / 1000));
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    return (d ? d + 'd ' : '') + (d || h ? h + 'h ' : '') + m + 'm ' + (s % 60) + 's';
  }
  function left(ms) {
    const s = Math.max(0, Math.round((ms - Date.now()) / 1000));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return h ? h + 'h ' + m + 'm' : m ? m + 'm ' + (s % 60) + 's' : s + 's';
  }

  const CSS = `
#tmh{position:fixed;left:8px;bottom:116px;z-index:99999;width:340px;max-width:calc(100vw - 16px);max-height:70vh;overflow-y:auto;overflow-x:hidden;box-sizing:border-box;background:#2b2b2b;color:#ddd;border:1px solid #444;border-radius:6px;font:13px/1.45 Arial,sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.5);overflow-wrap:anywhere}
#tmh *{box-sizing:border-box}
#tmh.pg{position:static;width:auto;max-width:none;max-height:none;overflow:visible;box-shadow:none;z-index:auto}
#tmh.pg .h{display:none}
#tmh.pg{background:none;border:0;border-radius:0;color:inherit;font:inherit}
#tmh.pg .b{padding:0}
#tmh.pg .cont{margin-bottom:0}
#tmh.pg .b>*{margin:10px 0 0!important}
#tmh.pg .b>*:first-child{margin-top:0!important}
#tmh.pg .cont>*{margin:0}
#tmh.pg .cont>*+*{margin-top:6px}
#tmh.pg .tmh-msg .msg p{margin:0}
#tmh.pg button.torn-btn{margin:0}
#tmh .off{opacity:.45}
.tmh-devsw{float:right;cursor:pointer;font-size:12px;line-height:24px;color:#9a9a9a}
.tmh-devsw b{color:#8fc45a}
#tmh .devrow{display:flex;gap:6px;flex-wrap:wrap}
#tmh .chs{list-style:none;margin:0;padding:0}
#tmh .chs li{padding:3px 0;border-bottom:1px solid rgba(128,128,128,.25)}
#tmh .chs li:last-child{border-bottom:0}
#tmh .tmh-tog{color:inherit;text-decoration:none;display:block}
#tmh .tmh-chb{margin:6px 0 4px}
#tmh .tmh-lbw{border-radius:5px;overflow:hidden;background:#333;box-shadow:0 1px 3px rgba(0,0,0,.5);color:#ddd}
#tmh .tmh-lbh{background:linear-gradient(#555,#333);color:#fff;font-weight:bold;padding:0 10px;line-height:30px;border-bottom:1px solid #222}
#tmh .tmh-lb{width:100%;border-collapse:collapse;font-size:12px}
#tmh .tmh-lb th{background:linear-gradient(#535353,#333);color:#fff;font-weight:bold;text-align:left;padding:0 10px;line-height:27px;border-bottom:1px solid #222;border-right:1px solid #222}
#tmh .tmh-lb td{color:#ddd;padding:0 10px;line-height:27px;border-bottom:1px solid #222;border-right:1px solid #222;background:#333}
#tmh .tmh-lb th:last-child,#tmh .tmh-lb td:last-child{text-align:right;border-right:0;white-space:nowrap}
#tmh .tmh-lb tr:last-child td{border-bottom:0}
#tmh .tmh-lb th,#tmh .tmh-lb td:first-child{white-space:nowrap}
#tmh .tmh-lb th:first-child{width:1%}
#tmh .tmh-lb tr.me td{background:#3b4333}
#tmh .tmh-lb tr.gap td,#tmh .tmh-lb .mut{color:#999}
#tmh .tmh-lb a{color:#74c0fc;text-decoration:none;font-weight:bold}
#tmh.pg .b{padding:12px 14px}
#tmh .h{display:flex;align-items:center;gap:6px;padding:8px 10px;background:#222;border-bottom:1px solid #444;font-weight:bold;color:#fff}
#tmh .h span{flex:1;min-width:0}
#tmh .x{background:none;border:0;color:#aaa;font-size:16px;cursor:pointer;padding:0 2px}
#tmh .b{padding:10px;font-weight:normal}
#tmh .cont-gray,#tmh .msg,#tmh .msg p,#tmh .tmh-lb td{font-weight:normal}
#tmh .sec{margin:0 0 10px}
#tmh .lab{color:#9a9a9a;font-size:11px;text-transform:uppercase;letter-spacing:.04em;margin-bottom:2px}
#tmh .note{background:#333;padding:7px 9px;border-radius:3px;color:#eee}
#tmh .tmh-sts{margin:2px 0 0 16px}
#tmh .tmh-st{padding:3px 0}
#tmh .tmh-home{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
#tmh .tmh-back{margin:0 0 8px}
#tmh .tmh-bal{margin:8px 0;background:#333;padding:7px 9px;border-radius:3px;color:#eee;font-size:14px}
#tmh .tmh-bal b{color:#fff;font-size:15px}
#tmh .story{color:#bbb;font-style:italic}
#tmh .tmh-par{display:block;margin:0 0 8px}
#tmh li.tmh-next{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
#tmh li.tmh-next .torn-btn{flex:none}
#tmh .tmh-code{font:bold 12px monospace;background:rgba(255,255,255,.12);padding:1px 5px;border-radius:3px;color:inherit}
#tmh .tmh-par:last-child{margin-bottom:0}
#tmh .row{display:flex;gap:6px;flex-wrap:wrap}
#tmh input{flex:1 1 150px;min-width:0;background:#1e1e1e;border:1px solid #555;color:#fff;padding:6px 7px;border-radius:3px;font:inherit}
#tmh button.go{background:#4b6f2a;border:1px solid #5f8a36;color:#fff;padding:6px 12px;border-radius:3px;cursor:pointer;font:inherit;font-weight:bold}
#tmh button.go:disabled{opacity:.5;cursor:default}
#tmh button.opt{background:#3a3a3a;border:1px solid #555;color:#eee;padding:6px 10px;border-radius:3px;cursor:pointer;font:inherit}
#tmh .card{background:#333;border:1px solid #444;border-radius:3px;padding:6px 8px;margin:4px 0}
#tmh .ok{color:#8fc45a}#tmh .bad{color:#e07b6b}#tmh .mut{color:#9a9a9a;font-size:12px}
#tmh a{color:#7fb0e6}
#tmh .hint{background:#30302a;border:1px solid #4a4632;border-radius:3px;padding:6px 8px;margin:4px 0}
#tmh ol{margin:4px 0 0 18px;padding:0}
#tmh .bar{height:5px;background:#444;border-radius:3px;overflow:hidden;margin-top:4px}
#tmh .bar i{display:block;height:100%;background:#c9a227}
`;

  function css() {
    let s = document.getElementById('tmh-css');
    if (!s) {
      s = document.createElement('style');
      s.id = 'tmh-css';
      document.head.appendChild(s);
    }
    s.textContent = CSS; // also replaces the style of an older copy of this script
  }

  function keyBox(msg) {
    return `<div class="sec"><div class="lab">Your Torn API key</div>
<div class="mut">The game reads your name, property, faction and job, so the story is about you. A <b>Public</b> key is sufficient.
<a href="https://www.torn.com/preferences.php#tab=api" target="_blank" rel="noopener">Make a Public key here</a>.</div>
<div class="row" style="margin-top:6px"><input id="tmh-key" maxlength="16" placeholder="16 letters and digits" autocomplete="off"><button class="go" data-act="key">Save</button></div>
${msg ? `<div class="bad" style="margin-top:4px">${esc(msg)}</div>` : ''}${removed ? '<div class="ok" style="margin-top:4px">Key removed.</div>' : ''}
<div class="mut" style="margin-top:6px">The key stays in your userscript manager. The game server uses it only to read your own profile and does not keep it.</div></div>`;
  }

  function ownerBox() {
    return `<div class="sec"><div class="lab">Owner setup (only you see this)</div>
<div class="mut">Hints open when the game reads your cash events. Put a <b>Limited</b> key here one time.
<a href="https://www.torn.com/preferences.php#tab=api" target="_blank" rel="noopener">Make a Limited key</a>.</div>
<div class="row" style="margin-top:6px"><input id="tmh-owner" maxlength="16" placeholder="Limited key" autocomplete="off"><button class="go" data-act="owner">Save</button></div></div>`;
  }

  // All 3 hint stages, one line each: open (with the hint), next to pay, or locked.
  // Hints are paid in Xanax (not cash), so nobody gets bust-mugged for the money.
  const STAGES = ['for a small push to the right idea', 'for the Torn page where the answer is', 'for the answer'];
  function hintsBox(c) {
    const got = {};
    (c.hints || []).forEach((x) => (got[x.tier] = x.text));
    const next = c.nextHint ? c.nextHint.tier : 0;
    const bal = (S && S.balance) || 0;
    const free = !!c.demo; // demo case: hints are free
    const rows = STAGES.map((what, i) => {
      const t = i + 1;
      const head = `<b>Hint ${t}:</b> ${free ? 'free,' : t + 'x Xanax'} ${what}.`;
      if (t in got) return `<li>✓ ${head} → <i>${linked(got[t])}</i></li>`;
      if (t === next) return `<li class="tmh-next"><span>🔒 ${head}</span><button class="go" data-act="buy"${(!free && bal < t) || busy ? ' disabled' : ''}>${free ? 'Open' : 'Buy'}</button></li>`;
      return `<li class="off">🔒 ${head} Opens after Hint ${t - 1}.</li>`;
    }).join('');
    const who = `<a href="https://www.torn.com/profiles.php?XID=${OWNER}" target="_blank" rel="noopener">KamiRen</a>`;
    if (free) return `<div class="sec"><div class="lab">Hints</div><div class="mut">In the demo case, hints are free. In the weekly cases, you pay for hints with Xanax from your hint balance.</div><ul class="chs">${rows}</ul><div class="mut">Hints open in sequence.</div></div>`;
    return `<div class="sec"><div class="lab">Hints</div><div class="mut">Send Xanax to ${who} with the message <code class="tmh-code">mystery hunt minigame</code>. 1 Xanax = 1 hint credit, in approximately 5 minutes. Without a message, the transaction is considered a gift and will be greatly appreciated.</div><div class="tmh-bal">Hint balance: <b>${bal}x Xanax</b></div><ul class="chs">${rows}</ul><div class="mut">Hints open in sequence. Xanax that you do not spend stays in your balance for the next steps and cases.</div></div>`;
  }

  // Leaderboard in the look of Torn's "Racing Leaderboards": a title bar, then Position | Player | Finished.
  // Places 1-5, then "...", the player's own place, "...", and the last place. Finish time in TCT only.
  function boardBox(c) {
    const b = c.board || [];
    const me = S && S.player ? String(S.player.id) : '';
    const tct = (ms) => {
      const d = new Date(ms);
      const W = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      const M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      return `${W[d.getUTCDay()]}, ${M[d.getUTCMonth()]} ${d.getUTCDate()}, ${two(d.getUTCHours())}:${two(d.getUTCMinutes())} TCT`;
    };
    const medal = ['🥇', '🥈', '🥉'];
    const mine = b.findIndex((x) => String(x.id) === me);
    const show = [...new Set([0, 1, 2, 3, 4, mine, b.length - 1])].filter((i) => i >= 0 && i < b.length).sort((x, y) => x - y);
    const row = (x, i) =>
      `<tr${String(x.id) === me ? ' class="me"' : ''}><td>#${i + 1}${medal[i] ? ' ' + medal[i] : ''}</td><td><a href="https://www.torn.com/profiles.php?XID=${x.id}" target="_blank" rel="noopener">${esc(x.name || x.id)}</a>${x.dev ? ' <span class="mut">(developer test, only you see this row)</span>' : ''}</td><td>${tct(x.at)}</td></tr>`;
    let rows = '';
    show.forEach((i, k) => {
      if (k && i > show[k - 1] + 1) rows += '<tr class="gap"><td>...</td><td></td><td></td></tr>';
      rows += row(b[i], i);
    });
    if (!b.length) rows = '<tr class="gap"><td colspan="3">Nobody found the thief yet.</td></tr>';
    return `<div class="tmh-lbw"><div class="tmh-lbh">Leaderboard</div><table class="tmh-lb"><thead><tr><th>Position</th><th>Player</th><th>Finished</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }

  // Past cases: unlock with $2m and "minigame case N", then play them as a replay. One row for each case.
  function pastBox() {
    const list = (S && S.past) || [];
    if (!list.length) return '';
    const price = money(S.unlockPrice || 2000000);
    const who = `<a href="https://www.torn.com/profiles.php?XID=${OWNER}" target="_blank" rel="noopener">KamiRen</a>`;
    const rows = list
      .map((p) => {
        const name = `Case ${p.no}: <b>${esc(p.title)}</b>`;
        if (p.unlocked) return `<li class="tmh-next"><span>${name}</span><button class="go" data-act="play" data-v="${esc(p.id)}">Play</button></li>`;
        return `<li class="off">🔒 ${name}</li>`;
      })
      .join('');
    return `<div class="sec"><div class="lab">Past cases</div><div class="mut">Send <b>${price}</b> to ${who} with the text <b>minigame case X</b> (X is the case number) to unlock a case.</div><ul class="chs">${rows}</ul><div class="mut" style="margin-top:4px">A paid case opens here approximately 5 minutes after the payment, with all chapters open. Hints stay paid. If the amount or the text is incorrect, the case stays closed and there is no refund.</div></div>`;
  }

  // All chapters: done, open now, or locked (grey) with the time it opens.
  // Developer tools: the server sends this list only for the owner's key and checks each action again.
  function devBox() {
    const btns = S.dev.map((d) => `<button class="go" data-act="dev" data-v="${esc(d.act)}"${busy ? ' disabled' : ''}>${esc(d.label)}</button>`).join('');
    // Testers: the server sends this list only to the owner. A tester gets the developer tools, but not this list.
    const devs = S.devs
      ? `<div class="mut" style="margin-top:8px">Testers (only you see this list): ${S.devs.length ? S.devs.map((d) => `<a href="https://www.torn.com/profiles.php?XID=${d.id}" target="_blank" rel="noopener">${esc(d.name || 'Player')} [${d.id}]</a> <a href="#" data-act="deldev" data-v="${d.id}" title="Remove this tester">✕</a>`).join(' · ') : 'none'}</div>` +
        `<div class="row" style="margin-top:6px"><input id="tmh-devid" maxlength="12" placeholder="Player ID" autocomplete="off"><button class="go" data-act="adddev"${busy ? ' disabled' : ''}>Add tester</button></div>`
      : '';
    return `<div class="sec"><div class="lab">Developer</div><div class="devrow">${btns}</div>${devs}${devMsg ? `<div class="mut" style="margin-top:4px">${devMsg}</div>` : ''}</div>`;
  }
  function devSwitch() {
    let sw = document.getElementById('tmh-devsw');
    const pg = document.getElementById('tmh-page');
    const host = pg ? pg.querySelector('.content-title') : document.querySelector('#tmh .h span');
    if (!S || !S.dev || !host) {
      if (sw) sw.remove();
      return;
    }
    if (!sw || sw.parentNode !== host) {
      if (sw) sw.remove();
      sw = document.createElement('span');
      sw.id = 'tmh-devsw';
      sw.className = 'tmh-devsw';
      sw.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        store.set('tmh.dev', !store.get('tmh.dev', false));
        render();
      });
      host.insertBefore(sw, host.firstChild);
    }
    sw.innerHTML = 'Developer mode: ' + (store.get('tmh.dev', false) ? '<b>ON</b>' : 'OFF');
  }

  // One "Chapters" card: a row for each chapter. Click a chapter to collapse or expand it.
  // Chapters and steps show their story titles (from the server) once the player reaches them.
  // Chapters and steps not reached say only "Locked", so nothing gives the story away.
  const flip = new Set(); // chapters the player expanded: the current one is always open, all others start collapsed
  function chaptersBox(c, step) {
    const n = 5;
    const per = Math.max(1, Math.round(c.total / n));
    const cur = c.doneAt ? { chapter: n + 1, label: '' } : c.current; // a solved case: all chapters solved
    const at = cur.label ? cur.label.charCodeAt(cur.label.length - 1) - 65 : 0; // place of the current step in its chapter
    const chs = c.chapters || [];
    const title = (i) => (chs[i - 1] && chs[i - 1].title) || (i === cur.chapter ? cur.title : '');
    const subt = (i, j) => (chs[i - 1] && chs[i - 1].steps && chs[i - 1].steps[j]) || `${i}${String.fromCharCode(65 + j)}`;
    const locked = (from) => {
      let h = '';
      for (let j = from; j < per; j++) h += '<li class="off tmh-st">🔒 Locked</li>';
      return h;
    };
    const rows = [];
    for (let i = 1; i <= n; i++) {
      const done = i < cur.chapter;
      const here = i === cur.chapter && !cur.locked;
      const tog = (open, head) => `<a href="#" class="tmh-tog" data-act="ch" data-v="${i}">${open ? '▾' : '▸'} ${head}</a>`;
      if (!done && !here) {
        // Locked chapters start collapsed. A click shows their locked steps.
        const lo = flip.has(i);
        rows.push(`<li class="off tmh-ch">${tog(lo, `🔒 Chapter ${i} · Locked`)}${lo ? `<ul class="chs tmh-sts">${locked(0)}</ul>` : ''}</li>`);
        continue;
      }
      const open = here || flip.has(i); // the current chapter (with the answer box) always stays open
      const name = title(i) ? `: ${esc(title(i))}` : '';
      const head = done ? `✓ Chapter ${i}${name}` : `<b>Chapter ${i}${name}</b>`;
      let body = '';
      if (open) {
        let st = '';
        if (here) {
          for (let j = 0; j < at; j++) st += `<li class="tmh-st">✓ ${esc(subt(i, j))}</li>`;
          st += `<li class="tmh-st"><b>${esc(cur.sub || subt(i, at))}</b><div class="tmh-chb">${step}</div></li>`;
          st += locked(at + 1);
        } else {
          // A solved chapter: each step with its story paragraph.
          for (let j = 0; j < per; j++) {
            const t = (c.tale || [])[1 + (i - 1) * per + j];
            st += `<li class="tmh-st">✓ ${esc(subt(i, j))}${t ? `<div class="tmh-chb"><span class="tmh-par">${linked(t)}</span></div>` : ''}</li>`;
          }
        }
        body = `<ul class="chs tmh-sts">${st}</ul>`;
      }
      rows.push(`<li class="tmh-ch">${here ? `<span class="tmh-tog">▾ ${head}</span>` : tog(open, head)}${body}</li>`);
    }
    return `<div class="sec"><div class="lab">Chapters</div><ul class="chs">${rows.join('')}</ul></div>`;
  }


  // Home page: the demo case, the weekly case, the date of the next case and the past cases. A click opens a case.
  function homeBox() {
    const prog = (x) => (x.doneAt ? '<span class="ok">Solved</span>' : x.step ? `Step ${x.step} of ${x.total} done` : 'Not started');
    const btn = (id, x) => `<button class="go" data-act="play" data-v="${esc(id)}">${x.doneAt || x.step ? 'Continue' : 'Start'}</button>`;
    const row = (lab, title, lines, button) => `<div class="sec"><div class="lab">${lab}</div><div class="tmh-home"><div><b>${title}</b>${lines.map((l) => `<div class="mut">${l}</div>`).join('')}</div>${button}</div></div>`;
    let h = '';
    const R = S.resume; // the last case that the player opened, on this or another device
    if (R) h += row('Continue where you stopped', `${R.no ? 'Case ' + R.no + ': ' : ''}${esc(R.title)}`, [prog(R)], `<button class="go" data-act="play" data-v="${esc(R.id)}">Continue</button>`);
    const L = S.live;
    if (L) {
      const lines = [];
      if (L.status === 'open') {
        lines.push(`Chapters open: ${L.open} of 5.${L.nextOpen ? ' The next chapter opens ' + day(L.nextOpen) + '.' : ''}`);
        lines.push(`The case closes ${day(L.closes)}. Time left: <b class="tmh-cd" data-t="${L.closes}">${clock(L.closes)}</b>`);
      } else if (L.status === 'closed') lines.push('This case is closed. Open it to see the solution.');
      lines.push(prog(L));
      h += row('This week', `Case ${L.no}: ${esc(L.title)}`, lines, btn('', L));
    }
    if (S.next) h += row('Next case', `Case ${(L && L.no ? L.no : 0) + 1 || ''}: ${esc(S.next.title)}`, [`Opens ${day(S.next.start)}. In <b class="tmh-cd" data-t="${S.next.start}">${clock(S.next.start)}</b>`], '');
    if (S.demo) h += row('Demo case', esc(S.demo.title), ['Learn how the game works. All chapters are open, hints are free and there is no leaderboard.', prog(S.demo)], btn('demo', S.demo));
    return h + pastBox();
  }

  function caseBox(c) {
    let h = `<div class="sec"><div class="lab">Case</div><b>${esc(c.title)}</b><div class="bar"><i style="width:${Math.round((100 * c.step) / c.total)}%"></i></div>
<div class="mut">Step ${c.step} of ${c.total} done. ${c.status === 'demo' ? 'Demo case: all chapters are open, hints are free and there is no leaderboard.' : c.status === 'replay' ? 'Replay: all chapters are open, with no end. Replays are not on the leaderboard.' : 'The case closes ' + day(c.closes) + '.'}${c.status === 'open' && S.next ? ' The next case opens ' + day(S.next.start) + '.' : ''}</div>${c.status === 'open' && !c.doneAt ? `<div><b>Time left:</b> <b class="tmh-cd" data-t="${c.closes}">${clock(c.closes)}</b></div>` : ''}</div>`;
    if (c.status === 'closed') {
      h += `<div class="sec"><div class="lab">Case closed: the solution</div><ol>${c.solution.map((s) => `<li>${esc(s.label)}: <b>${esc(s.answer)}</b></li>`).join('')}</ol></div>`;
      return h + boardBox(c);
    }
    // The story grows: the intro, one paragraph for each solved chapter, the outro at the end.
    const pars = (c.tale && c.tale.length ? c.tale : [[c.intro, c.story].filter(Boolean).join(' ')]).filter(Boolean);
    // Order: Case (with Time left), Story, the current step, hints, chapters, leaderboard.
    const tale = () => (pars.length ? `<div class="sec"><div class="lab">Story</div>${pars.map((t) => `<span class="tmh-par">${linked(t)}</span>`).join('')}</div>` : '');
    if (c.doneAt) {
      h += tale();
      h += `<div class="sec"><div class="ok">You found the thief${c.place ? ': place ' + c.place : ''}.</div></div>`;
      return h + chaptersBox(c, '') + (c.demo ? '' : boardBox(c));
    }
    const cur = c.current;
    h += tale();
    if (cur.locked) return h + chaptersBox(c, '') + hintsBox(c) + (c.demo ? '' : boardBox(c));
    let st = `<div class="note">${linked(cur.note)}</div>`;
    (cur.cards || []).forEach((k) => (st += `<div class="card"><b>${esc(k.name)}</b>: ${esc(k.text)}</div>`));
    const wait = c.waitUntil && c.waitUntil > Date.now();
    if (cur.options) {
      st += `<div class="row" style="margin-top:6px">${cur.options.map((o) => `<button class="opt" data-act="pick" data-v="${esc(o)}"${wait || busy ? ' disabled' : ''}>${esc(o)}</button>`).join('')}</div>`;
    } else {
      st += `<div class="row" style="margin-top:6px"><input id="tmh-ans" placeholder="Your answer" autocomplete="off"${wait ? ' disabled' : ''}><button class="go" data-act="answer"${wait || busy ? ' disabled' : ''}>Send</button></div>`;
    }
    if (wait) st += `<div class="bad" style="margin-top:4px">More than 5 answers in 1 minute. Wait ${left(c.waitUntil)}.</div>`;
    if (flash) st += `<div style="margin-top:4px">${flash}</div>`;
    return h + chaptersBox(c, st) + hintsBox(c) + (c.demo ? '' : boardBox(c));
  }

  // Page mode: the game fills Torn's own page area (like a Torn page), with a Torn page title.
  // The address gets #mystery-hunt, so Back, reload and a new tab work. Torn's own content is only hidden.
  const HASH = '#mystery-hunt';
  const area = () => document.querySelector('.content-wrapper[role="main"]') || document.querySelector('.content-wrapper');
  function hideTorn(w) {
    for (const c of w.children) {
      if (c.id === 'tmh-page' || c.dataset.tmhHid) continue;
      c.dataset.tmhHid = c.style.display || '-';
      c.style.display = 'none';
    }
  }
  function showTorn() {
    document.querySelectorAll('[data-tmh-hid]').forEach((c) => {
      c.style.display = c.dataset.tmhHid === '-' ? '' : c.dataset.tmhHid;
      delete c.dataset.tmhHid;
    });
  }
  function mount(p) {
    const w = area();
    if (!w) {
      p.classList.remove('pg');
      if (p.parentNode !== document.body) document.body.appendChild(p);
      return;
    }
    let pg = document.getElementById('tmh-page');
    if (!pg) {
      pg = document.createElement('div');
      pg.id = 'tmh-page';
      pg.innerHTML = '<div class="content-title m-bottom10"><h4 class="left">Mystery Hunt</h4><div class="clear"></div><hr class="page-head-delimiter"></div>';
      w.appendChild(pg);
    }
    hideTorn(w);
    p.classList.add('pg');
    if (p.parentNode !== pg) pg.appendChild(p);
  }

  // Page mode uses Torn's own boxes: black title bar + grey body, blue info message, Torn buttons.
  function tornLook(p) {
    p.querySelectorAll('.b > .sec').forEach((sec) => {
      const lab = sec.firstElementChild;
      if (sec.classList.contains('story')) {
        const m = document.createElement('div');
        m.className = 'info-msg-cont border-round m-top10 blue tmh-msg';
        m.innerHTML = '<div class="info-msg border-round"><div class="delimiter"><div class="msg right-round"><p></p></div></div></div>';
        m.querySelector('p').innerHTML = sec.innerHTML;
        sec.replaceWith(m);
        return;
      }
      if (!lab || !lab.classList.contains('lab')) return;
      const box = document.createElement('div');
      box.className = 'm-top10';
      box.innerHTML = '<div class="title-black top-round"></div><div class="cont bottom-round cont-gray p10"></div>';
      box.firstChild.textContent = lab.textContent;
      lab.remove();
      while (sec.firstChild) box.lastChild.appendChild(sec.firstChild);
      sec.replaceWith(box);
    });
    p.querySelectorAll('button.go, button.opt').forEach((b) => {
      b.classList.remove('go', 'opt');
      b.classList.add('torn-btn', 'btn-dark-bg');
    });
  }

  function render() {
    let p = document.getElementById('tmh');
    if (!open) {
      if (p) p.remove();
      const pg = document.getElementById('tmh-page');
      if (pg) pg.remove();
      showTorn();
      return;
    }
    if (!p) {
      p = document.createElement('div');
      p.id = 'tmh';
      p.addEventListener('click', onClick);
      p.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && e.target.id === 'tmh-ans') act('answer');
        if (e.key === 'Enter' && e.target.id === 'tmh-devid') act('adddev');
      });
    }
    mount(p);
    const typed = document.getElementById('tmh-ans');
    const keep = typed ? typed.value : '';
    // A refresh rebuilds the panel: keep the answer box focused, with its text and cursor.
    const had = typed && document.activeElement === typed;
    const sel = had ? [typed.selectionStart, typed.selectionEnd] : null;
    const idBox = document.getElementById('tmh-devid');
    const idKeep = idBox ? idBox.value : '';
    const idHad = idBox && document.activeElement === idBox;
    let b = '';
    if (!store.get(KEY, '')) b = keyBox(err);
    else if (!S) b = err ? `<div class="bad">${esc(err)}</div><div class="sec mut" style="margin-top:6px"><a href="#" data-act="newkey">Change key</a> · <a href="#" data-act="delkey">Remove key</a></div>` : '<div class="mut">Loading the case...</div>';
    else {
      if (S.dev && store.get('tmh.dev', false)) b += devBox();
      if (S.owner && !S.ownerReady) b += ownerBox();
      if (view === 'home') b += homeBox();
      else {
        b += `<div class="tmh-back"><a href="#" data-act="home">← All cases</a></div>`;
        if (S.case) b += caseBox(S.case);
        else b += `<div class="sec"><div class="lab">No case is open</div><div class="mut">${S.next ? 'Next case: <b>' + esc(S.next.title) + '</b>, ' + day(S.next.start) + '. In ' + left(S.next.start) + '.' : 'The next case is not ready yet.'}</div></div>`;
        if (S.case && S.case.status === 'closed' && S.next) b += `<div class="sec mut">Next case: <b>${esc(S.next.title)}</b>, ${day(S.next.start)}.</div>`;
      }
      if (err) b += `<div class="bad">${esc(err)}</div>`;
      b += `<div class="mut">Key saved. <a href="#" data-act="newkey">Change key</a> · <a href="#" data-act="delkey">Remove key</a> · v${esc(VER)}</div>`;
    }
    p.innerHTML = `<div class="h">🔍 <span>Mystery Hunt${S && S.player ? ' · ' + esc(S.player.name) : ''}</span><button class="x" data-act="close" title="Close">✕</button></div><div class="b">${b}</div>`;
    if (p.classList.contains('pg')) tornLook(p);
    devSwitch();
    const d = document.getElementById('tmh-devid');
    if (d && idKeep && !devClear) d.value = idKeep;
    devClear = false;
    if (d && idHad) d.focus({ preventScroll: true });
    const t = document.getElementById('tmh-ans');
    if (t && keep) t.value = keep;
    if (t && !t.disabled && (had || ansFocus)) {
      t.focus({ preventScroll: true });
      if (sel) t.setSelectionRange(sel[0], sel[1]);
      ansFocus = false;
    }
  }

  async function refresh() {
    if (!store.get(KEY, '')) return render();
    // A case on screen: ask for it by id (the weekly case is "live"), so the server remembers it for all devices.
    // The Home page asks with no case.
    const want = view === 'case' ? replay || 'live' : '';
    show(await http('GET', '/state' + (want ? '?case=' + encodeURIComponent(want) : '')));
  }
  function show(r) {
    if (r.error) {
      err = r.error;
      if (/does not accept|Put your Torn API key/.test(r.error)) S = null;
    } else {
      S = r;
      err = '';
      const all = store.get(CACHE, null) || {};
      all[replay || 'live'] = r;
      store.set(CACHE, all);
    }
    render();
  }
  // The last case data, shown at once when the page opens; refresh() then replaces it.
  const CACHE = 'tmh.cache';
  function cached() {
    const all = store.get(CACHE, null);
    if (!S && all && all[replay || 'live']) S = all[replay || 'live'];
  }

  async function act(what, val) {
    if (busy) return;
    if (what === 'close') {
      if (location.hash === HASH) history.pushState(null, '', location.pathname + location.search);
      return toggle(false);
    }
    if (what === 'ch') {
      const i = Number(val);
      if (flip.has(i)) flip.delete(i);
      else flip.add(i);
      return render();
    }
    if (what === 'home') {
      view = 'home';
      flash = '';
      render();
      return scrollTo(0, 0);
    }
    if (what === 'play' || what === 'live') {
      view = 'case';
      flip.clear();
      replay = what === 'play' ? val || '' : '';
      flash = '';
      S = null;
      cached();
      render();
      scrollTo(0, 0);
      return refresh();
    }
    if (what === 'newkey' || what === 'delkey') {
      removed = what === 'delkey';
      store.set(KEY, '');
      store.set(CACHE, null);
      S = null;
      err = '';
      return render();
    }
    if (what === 'key') {
      removed = false;
      const v = (document.getElementById('tmh-key').value || '').trim();
      if (!/^[A-Za-z0-9]{16}$/.test(v)) {
        err = 'A Torn key has 16 letters and digits.';
        return render();
      }
      store.set(KEY, v);
      err = '';
      return refresh();
    }
    busy = true;
    try {
      if (what === 'owner') {
        const v = (document.getElementById('tmh-owner').value || '').trim();
        const r = await http('POST', '/owner', { key: v });
        err = r.error || '';
      } else if (what === 'dev' || what === 'adddev' || what === 'deldev') {
        const body = what === 'dev' ? { act: val, case: replay } : { act: what, player: what === 'adddev' ? (document.getElementById('tmh-devid').value || '').trim() : val };
        devMsg = '<span class="mut">Working...</span>';
        render(); // the buttons grey out at once, so the press shows before the server answers
        const r = await http('POST', '/dev', body);
        if (what === 'adddev' && !r.error) devClear = true;
        devMsg = r.error ? `<span class="bad">${esc(r.error)}</span>` : `<span class="ok">${esc(r.done || 'Done.')}</span>`;
        busy = false;
        if (r.state && !r.state.error) return show(r.state); // the server sends the new state with the answer
        return refresh();
      } else if (what === 'buy') {
        const r = await http('POST', '/hint', { case: replay });
        if (r.error) flash = `<span class="bad">${esc(r.error)}</span>`;
        else flash = `<span class="ok">Hint ${r.tier} open.</span>`;
      } else if (what === 'answer' || what === 'pick') {
        ansFocus = what === 'answer'; // after Send or Enter, the cursor goes back into the answer box
        const v = what === 'pick' ? val : (document.getElementById('tmh-ans').value || '').trim();
        if (!v) return;
        const r = await http('POST', '/answer', { answer: v, case: replay });
        if (r.error) flash = `<span class="bad">${esc(r.error)}</span>`;
        else if (r.wait) flash = '';
        else if (r.correct) {
          flash = `<span class="ok">Correct.</span>`;
          const a = document.getElementById('tmh-ans');
          if (a) a.value = '';
        } else flash = `<span class="bad">Not correct: "${esc(v)}".</span>`;
      }
    } finally {
      busy = false;
    }
    await refresh();
  }

  function onClick(e) {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    e.preventDefault();
    act(t.getAttribute('data-act'), t.getAttribute('data-v'));
  }

  function schedule() {
    clearInterval(timer);
    clearInterval(tick);
    if (!open || document.hidden) return;
    timer = setInterval(refresh, REFRESH);
    tick = setInterval(() => {
      document.querySelectorAll('#tmh .tmh-cd').forEach((e) => (e.textContent = clock(+e.dataset.t)));
      if (S && S.case && ((S.case.waitUntil && S.case.waitUntil > Date.now() - 1000) || (S.case.current && S.case.current.locked))) render();
    }, 1000);
  }

  function toggle(on) {
    open = on;
    flash = '';
    if (on) cached();
    render();
    schedule();
    if (open) refresh();
  }

  // Sidebar: a "Minigames" section with a "Mystery Hunt" row, below Torn's "Lists" rows (desktop), or only the row (mobile, Torn PDA).
  // Clones Torn's own header and Friends row, so the look and the hashed class names stay Torn's.
  const MAG = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><path d="M6.5 1a5.5 5.5 0 0 1 4.38 8.82l3.9 3.9-1.06 1.06-3.9-3.9A5.5 5.5 0 1 1 6.5 1Zm0 1.5a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z"></path></svg>';
  function sideNav() {
    if (document.getElementById('nav-tmh')) return;
    const friends = document.getElementById('nav-friends_list');
    if (!friends) return;
    // Desktop: a "Lists" header sits above Friends. Mobile and Torn PDA: the menu has no section headers,
    // thus the row goes below Targets without a "Minigames" header.
    const prev = friends.previousElementSibling;
    const head = prev && prev.querySelector('h2') ? prev : null;
    let last = friends;
    while (last.nextElementSibling && /_list$/.test(last.nextElementSibling.id || '')) last = last.nextElementSibling;
    const h = head ? head.cloneNode(true) : null;
    if (h) {
      h.id = 'nav-tmh-head';
      h.querySelector('h2').textContent = 'Minigames';
    }
    const row = friends.cloneNode(true);
    row.id = 'nav-tmh';
    row.querySelectorAll('button, [class*="listAmount"]').forEach((e) => e.remove());
    const a = row.querySelector('a');
    a.removeAttribute('i-data');
    a.href = HASH;
    const name = row.querySelector('[class*="linkName"]');
    if (name) name.textContent = 'Mystery Hunt';
    const svg = row.querySelector('svg');
    if (svg) svg.outerHTML = MAG;
    a.addEventListener('click', (e) => {
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.button) return; // new tab: the hash opens the game there
      e.preventDefault();
      if (location.hash !== HASH) history.pushState(null, '', location.pathname + location.search + HASH);
      if (!open) toggle(true);
      scrollTo(0, 0);
    });
    if (h) last.after(h, row);
    else last.after(row);
  }

  function init() {
    css();
    sideNav();
    setInterval(() => {
      if (document.hidden) return;
      sideNav();
      if (open && area()) hideTorn(area()); // Torn can add new parts to its page later
    }, 2000);
    const byHash = () => {
      if ((location.hash === HASH) !== open) toggle(location.hash === HASH);
    };
    addEventListener('popstate', byHash);
    addEventListener('hashchange', byHash);
    byHash();
    document.addEventListener('visibilitychange', () => {
      schedule();
      if (open && !document.hidden) refresh();
    });
  }

  init();
})();
