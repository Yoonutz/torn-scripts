// ==UserScript==
// @name         Torn Minigame - Mystery Hunt
// @namespace    kamiren.torn-mystery-hunt
// @version      1.0.17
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
  const VER = (typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.version) || '1.0.17';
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
  let picked = false; // true after the first /state: then the page asks for the case on screen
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
#tmh .note{background:rgba(0,0,0,.28);padding:7px 9px;border-radius:3px;color:#eee}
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
#tmh .tmh-box{margin-top:10px}
#tmh .tmh-tb{display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap}
#tmh .tmh-tbr{font-weight:normal;font-size:12px;color:#ddd}
#tmh .tmh-in{padding:10px}
#tmh .tmh-top{display:flex;gap:14px;align-items:flex-start}
#tmh .tmh-ring{flex:none}
#tmh .tmh-main{flex:1;min-width:0}
#tmh .tmh-hr{border:0;border-top:1px solid rgba(128,128,128,.35);margin:8px 0}
#tmh .tmh-old summary{cursor:pointer;color:#9a9a9a;margin-bottom:6px}
#tmh .tmh-lab2{font-weight:bold;margin-bottom:4px}
#tmh .tmh-seg{display:flex;gap:3px;background:#111;padding:3px;border-radius:9px}
#tmh .tmh-seg i{flex:1;height:10px;border-radius:5px;background:#3a3a3a}
#tmh .tmh-seg i.d,#tmh .tmh-tbar i.d{background:#8dc63f}
#tmh .tmh-seg i.n,#tmh .tmh-tbar i.n{background:#d7e24a}
#tmh .tmh-chns{display:flex;flex-wrap:wrap;justify-content:space-between;gap:4px 10px;margin-top:6px;font-size:12px}
#tmh .tmh-hrow{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin-bottom:8px}
#tmh .tmh-hc{background:rgba(0,0,0,.25);border-radius:5px;padding:8px;text-align:center;display:flex;flex-direction:column;gap:4px;align-items:center}
#tmh .tmh-hpic{width:100%;height:44px;border-radius:4px;background:rgba(0,0,0,.35);display:grid;place-items:center;font-size:18px}
#tmh .tmh-price{color:#8dc63f;font-weight:bold}
#tmh .tmh-htx{font-style:italic}
#tmh .tmh-tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:8px}
#tmh .tmh-tile{border-radius:5px;overflow:hidden;background:#1c1c1c;box-shadow:0 0 0 1px #000;color:#ddd}
#tmh .tmh-img{position:relative;height:80px;display:grid;place-items:center;font-size:26px;background:linear-gradient(135deg,#2a2a2a,#161616)}
#tmh .tmh-img2{height:110px}
#tmh .tmh-badge{position:absolute;top:6px;right:6px;background:rgba(0,0,0,.65);border-radius:10px;padding:1px 7px;font-size:11px;color:#d7e24a}
#tmh .tmh-tbar{height:5px;background:#111;display:flex;gap:1px}
#tmh .tmh-tbar i{flex:1;background:#333}
#tmh .tmh-tt{background:linear-gradient(#3a3a3a,#262626);padding:6px 8px;font-weight:bold;color:#fff}
#tmh .tmh-ta{padding:6px 8px 8px}
#tmh .tmh-big{margin-top:10px}
#tmh .tmh-in2{padding:10px}
#tmh .tmh-in2>*+*{margin-top:6px}
#tmh .tmh-hints{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
#tmh .tmh-hcir{width:40px;height:40px;border-radius:50%;border:1px solid #111;background:linear-gradient(#555,#222);color:#eee;font:bold 15px Arial;cursor:pointer}
#tmh .tmh-hcir.d{background:#3e5a1d;border-color:#8dc63f}
#tmh .tmh-hcir:disabled{cursor:default}
#tmh .tmh-hcir:disabled:not(.d){opacity:.45}
#tmh .tmh-avs{display:flex;gap:8px;overflow-x:auto;padding:8px 2px 4px}
#tmh .tmh-av{flex:none;width:72px;text-align:center;color:#ddd;text-decoration:none;display:flex;flex-direction:column;align-items:center}
#tmh .tmh-avi{width:56px;height:56px;border-radius:50%;background:#333;border:3px solid #111;box-shadow:0 0 0 2px #444;display:grid;place-items:center;font-size:20px}
#tmh .tmh-av.on .tmh-avi{box-shadow:0 0 0 3px #d7e24a}
#tmh .tmh-avn{font:bold 10px Arial;text-transform:uppercase;margin-top:4px}
#tmh .tmh-av.on .tmh-avn{color:#d7e24a}
#tmh .tmh-avs2{font-size:10px;color:#999}
#tmh .tmh-folds{margin-top:10px;border-radius:5px;overflow:hidden;background:#2b2b2b;box-shadow:0 0 0 1px #111}
#tmh .tmh-fold{border-top:1px solid #1a1a1a}
#tmh .tmh-fold:first-child{border-top:0}
#tmh .tmh-fold>summary{padding:10px 12px;font-weight:bold;cursor:pointer;color:#fff}
#tmh .tmh-fold>div{padding:0 12px 12px}
#tmh .tmh-cat{display:flex;align-items:center;gap:8px;padding:8px 0;border-top:1px solid rgba(128,128,128,.25);flex-wrap:wrap}
#tmh .tmh-ic{width:30px;height:30px;border-radius:50%;background:#3a3a3a;display:grid;place-items:center;flex:none;color:#fff}
#tmh .tmh-nm{flex:1;min-width:0}
#tmh .tmh-seg2{flex:0 0 70px}
@media (max-width:600px){#tmh .tmh-hrow{grid-template-columns:minmax(0,1fr)}#tmh .tmh-top{flex-direction:column;align-items:center}}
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

  // ---- Game page (1.0.17). PC: "Story first". Phone and Torn PDA: "Phone stack".
  // The look mixes three Torn pages: Missions (story panel, case avatars, rewards row),
  // Crimes (picture tiles), Education (blue message, segment bars).
  const STAGES = ['A small push to the right idea', 'The Torn page where the answer is', 'The answer'];
  const who = () => `<a href="https://www.torn.com/profiles.php?XID=${OWNER}" target="_blank" rel="noopener">KamiRen</a>`;
  const narrow = () => {
    const p = document.getElementById('tmh');
    return ((p && p.clientWidth) || innerWidth) < 600;
  };
  // All cases in one list: demo, past cases, this week, the next case.
  function caseItems() {
    const a = [];
    if (S.demo) a.push({ id: 'demo', name: 'Demo', title: S.demo.title, sub: 'Free hints', x: S.demo });
    (S.past || []).forEach((p) => a.push({ id: p.id, no: p.no, name: 'Case ' + p.no, title: p.title, sub: p.unlocked ? 'Past case' : money(S.unlockPrice || 2000000), lock: !p.unlocked, x: p }));
    if (S.live) a.push({ id: '', name: 'Case ' + S.live.no, title: S.live.title, sub: S.live.status === 'open' ? 'This week' : 'Closed', x: S.live });
    if (S.next) a.push({ id: null, name: 'Case ' + (((S.live && S.live.no) || 0) + 1), title: S.next.title, sub: new Date(S.next.start).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }), lock: true, soon: S.next.start });
    return a;
  }
  const segs = (done, n, now) => Array.from({ length: n }, (_, i) => `<i class="${i < done ? 'd' : i === now ? 'n' : ''}"></i>`).join('');
  function ring(c, sz) {
    const r = sz / 2 - 8;
    const m = sz / 2;
    const n = c.total || 10;
    let s = '';
    for (let i = 0; i < n; i++) {
      const a0 = ((i * 360) / n - 87) * (Math.PI / 180);
      const a1 = (((i + 1) * 360) / n - 93) * (Math.PI / 180);
      const col = i < c.step ? '#8dc63f' : i === c.step && !c.doneAt ? '#d7e24a' : '#3a3a3a';
      s += `<path d="M${(m + r * Math.cos(a0)).toFixed(1)} ${(m + r * Math.sin(a0)).toFixed(1)}A${r} ${r} 0 0 1 ${(m + r * Math.cos(a1)).toFixed(1)} ${(m + r * Math.sin(a1)).toFixed(1)}" stroke="${col}" stroke-width="9" fill="none"/>`;
    }
    return `<svg class="tmh-ring" width="${sz}" height="${sz}" viewBox="0 0 ${sz} ${sz}" role="img" aria-label="${c.step} of ${n} steps">${s}<circle cx="${m}" cy="${m}" r="${r - 10}" fill="#3a3326"/><text x="${m}" y="${m + 5}" fill="#fff" font-size="${Math.round(sz / 6)}" font-weight="bold" text-anchor="middle" font-family="Arial">${c.step}/${n}</text></svg>`;
  }
  const pars = (c) => (c.tale && c.tale.length ? c.tale : [[c.intro, c.story].filter(Boolean).join(' ')]).filter(Boolean);
  const par = (t) => `<span class="tmh-par">${linked(t)}</span>`;
  // The full story: the older parts fold, the newest part stays open.
  function storyBox(c) {
    const p = pars(c);
    if (!p.length) return '';
    if (p.length === 1) return `<div class="tmh-story">${par(p[0])}</div>`;
    return `<div class="tmh-story"><details class="tmh-old"><summary>Earlier story (${p.length - 1} parts)</summary>${p.slice(0, -1).map(par).join('')}</details>${par(p[p.length - 1])}</div>`;
  }
  function stepHead(c) {
    const cur = c.current;
    return `Chapter ${cur.chapter}${cur.title ? ': ' + esc(cur.title) : ''} · <b>${esc(cur.sub || '')}</b>`;
  }
  // The clue, the suspect cards, the answer box (or the suspect buttons), and the result of the last answer.
  function stepBox(c, head = true) {
    if (c.status === 'closed') return `<div class="tmh-lab2">Case closed: the solution</div><ol>${c.solution.map((s) => `<li>${esc(s.label)}: <b>${esc(s.answer)}</b></li>`).join('')}</ol>`;
    if (c.doneAt) return `<div class="ok">You found the thief${c.place ? ': place ' + c.place : ''}.</div>`;
    const cur = c.current;
    if (cur.locked) return `<div class="mut">${stepHead(c)}</div><div>The next chapter opens ${day(cur.opensAt)}. In <b class="tmh-cd" data-t="${cur.opensAt}">${clock(cur.opensAt)}</b></div>`;
    let st = `${head ? `<div class="mut">${stepHead(c)}</div>` : ''}<div class="note">${linked(cur.note)}</div>`;
    (cur.cards || []).forEach((k) => (st += `<div class="card"><b>${esc(k.name)}</b>: ${esc(k.text)}</div>`));
    const wait = c.waitUntil && c.waitUntil > Date.now();
    if (cur.options) st += `<div class="row" style="margin-top:6px">${cur.options.map((o) => `<button class="opt" data-act="pick" data-v="${esc(o)}"${wait || busy ? ' disabled' : ''}>${esc(o)}</button>`).join('')}</div>`;
    else st += `<div class="row" style="margin-top:6px"><input id="tmh-ans" placeholder="Your answer" autocomplete="off"${wait ? ' disabled' : ''}><button class="go" data-act="answer"${wait || busy ? ' disabled' : ''}>Send</button></div>`;
    if (wait) st += `<div class="bad" style="margin-top:4px">More than 5 answers in 1 minute. Wait ${left(c.waitUntil)}.</div>`;
    if (flash) st += `<div style="margin-top:4px">${flash}</div>`;
    return st;
  }
  const playing = (c) => !c.doneAt && c.status !== 'closed';
  function timeLine(c) {
    if (c.status === 'demo') return 'Demo case: all chapters are open, hints are free and there is no leaderboard.';
    if (c.status === 'replay') return 'Replay: all chapters are open. Replays are not on the leaderboard.';
    if (c.status === 'open' && !c.doneAt) return `Time left: <b class="tmh-cd" data-t="${c.closes}">${clock(c.closes)}</b>`;
    if (c.status === 'open') return 'The case closes ' + day(c.closes) + '.';
    return 'This case is closed.';
  }
  function hintState(c) {
    const got = {};
    (c.hints || []).forEach((x) => (got[x.tier] = x.text));
    return { got, next: c.nextHint ? c.nextHint.tier : 0, bal: (S && S.balance) || 0, free: !!c.demo };
  }
  const xanaxLine = () => `<div class="mut">Send Xanax to ${who()} with the message <code class="tmh-code">mystery hunt minigame</code>. 1 Xanax = 1 hint credit, in approximately 5 minutes. Without a message, the transaction is considered a gift and will be greatly appreciated. Xanax that you do not spend stays in your balance for the next steps and cases.</div>`;
  const blackBox = (title, inner, right, cls) => `<div class="tmh-box ${cls || ''}"><div class="title-black top-round tmh-tb"><span>${title}</span>${right ? `<span class="tmh-tbr">${right}</span>` : ''}</div><div class="cont bottom-round cont-gray tmh-in">${inner}</div></div>`;
  // Missions "Available Rewards" row: one card for each hint.
  function hintRow(c) {
    const h = hintState(c);
    const cards = STAGES.map((what, i) => {
      const t = i + 1;
      let body;
      if (t in h.got) body = `<div class="tmh-hpic ok">✓ Open</div><div class="tmh-htx">${linked(h.got[t])}</div>`;
      else if (t === h.next) body = `<div class="tmh-hpic">🔒</div><button class="go" data-act="buy"${(!h.free && h.bal < t) || busy ? ' disabled' : ''}>${h.free ? 'Open' : 'Buy'}</button>`;
      else body = `<div class="tmh-hpic off">🔒</div><div class="mut">Opens after Hint ${t - 1}.</div>`;
      return `<div class="tmh-hc"><b>Hint ${t}</b><div class="mut">${what}</div><div class="tmh-price">${h.free ? 'free' : t + 'x Xanax'}</div>${body}</div>`;
    }).join('');
    return blackBox('Hints for this step', `<div class="tmh-hrow">${cards}</div>${h.free ? '' : xanaxLine()}`, h.free ? 'Demo: free' : `Hint balance: ${h.bal}x Xanax`);
  }
  // Crimes-style tiles: one for each case except the one on screen.
  function caseTiles(items) {
    const tile = (it) => {
      let act = '';
      if (it.soon) act = `<div class="mut">Opens ${day(it.soon)}.</div>`;
      else if (it.lock) act = `<div class="mut">Send ${money(S.unlockPrice || 2000000)} with the text <b>minigame case ${it.no}</b>.</div>`;
      else act = `<button class="go" data-act="play" data-v="${esc(it.id)}">${it.x && it.x.step ? 'Continue' : 'Play'}</button>`;
      const x = it.x || {};
      return `<div class="tmh-tile${it.lock ? ' off' : ''}"><div class="tmh-img">${it.lock ? '🔒' : '🔍'}<span class="tmh-badge">${esc(it.sub)}</span></div><div class="tmh-tbar">${segs(x.step || 0, x.total || 10, -1)}</div><div class="tmh-tt">${esc(it.name)}: ${esc(it.title)}</div><div class="tmh-ta">${act}</div></div>`;
    };
    const unlock = (S.past || []).length ? `<div class="mut" style="margin-top:8px">Send <b>${money(S.unlockPrice || 2000000)}</b> to ${who()} with the text <b>minigame case X</b> (X is the case number) to unlock a past case. A paid case opens approximately 5 minutes after the payment, with all chapters open. Hints stay paid. If the amount or the text is incorrect, the case stays closed and there is no refund.</div>` : '';
    return `<div class="tmh-tiles">${items.map(tile).join('')}</div>${unlock}`;
  }
  // Education-style bar: one segment for each step, with the chapter names under it.
  function stepBar(c) {
    const n = 5;
    const per = Math.max(1, Math.round(c.total / n));
    const chs = c.chapters || [];
    const curCh = c.doneAt ? n + 1 : c.current ? c.current.chapter : 1;
    const names = [];
    for (let i = 1; i <= n; i++) {
      const ch = chs[i - 1];
      const icon = i < curCh ? '✓' : i === curCh ? '▶' : '🔒';
      const subs = ch && ch.steps ? ch.steps.join(' · ') : '';
      names.push(`<span class="tmh-chn${i > curCh ? ' off' : ''}" title="${esc(subs)}">${icon} ${ch ? esc(ch.title) : 'Chapter ' + i}</span>`);
    }
    return `<div class="tmh-seg">${segs(c.step, c.total, c.doneAt ? -1 : c.step)}</div><div class="tmh-chns">${names.join('')}</div>`;
  }
  // Education-style rows: one for each chapter, with its steps (phone fold).
  function chapterRows(c) {
    const n = 5;
    const per = Math.max(1, Math.round(c.total / n));
    const chs = c.chapters || [];
    let h = '';
    for (let i = 1; i <= n; i++) {
      const ch = chs[i - 1];
      const done = Math.min(per, Math.max(0, c.step - (i - 1) * per));
      const subs = ch && ch.steps ? ch.steps.map((s, j) => (j < done ? '✓ ' : '▶ ') + esc(s)).join(' · ') : 'Locked';
      h += `<div class="tmh-cat${ch ? '' : ' off'}"><div class="tmh-ic">${ch ? i : '🔒'}</div><div class="tmh-nm"><b>${ch ? esc(ch.title) : 'Chapter ' + i}</b><div class="mut">${subs}</div></div><div class="tmh-seg tmh-seg2">${segs(done, per, -1)}</div></div>`;
    }
    return h;
  }
  // Missions-style avatars: one round button for each case.
  function avatars(items) {
    return `<div class="tmh-avs">${items
      .map((it) => {
        const on = it.id === replay;
        const tag = it.lock ? 'div' : 'a';
        return `<${tag} class="tmh-av${on ? ' on' : ''}${it.lock ? ' off' : ''}"${it.lock ? '' : ` href="#" data-act="play" data-v="${esc(it.id)}"`}><span class="tmh-avi">${it.lock ? '🔒' : it.id === 'demo' ? '🕵' : '🔍'}</span><span class="tmh-avn">${esc(it.name)}</span><span class="tmh-avs2">${esc(it.sub)}</span></${tag}>`;
      })
      .join('')}</div>`;
  }
  const infoMsg = (html) => `<div class="info-msg-cont border-round m-top10 blue tmh-msg"><div class="info-msg border-round"><div class="delimiter"><div class="msg right-round"><p>${html}</p></div></div></div></div>`;

  // PC: the story panel with the ring on top, the step bar, the hint cards, the leaderboard, the other cases.
  function pcView(c) {
    const items = caseItems();
    let h = blackBox(esc(c.title), `<div class="tmh-top">${ring(c, 120)}<div class="tmh-main">${storyBox(c)}<hr class="tmh-hr">${stepBox(c)}</div></div>`, timeLine(c), 'tmh-panel');
    h += blackBox('Progress', stepBar(c), `${c.step} of ${c.total} steps solved`);
    if (playing(c) && c.current && !c.current.locked) h += hintRow(c);
    if (!c.demo && c.board) h += boardBox(c);
    const others = items.filter((it) => it.id !== replay);
    if (others.length) h += blackBox('Other cases', caseTiles(others));
    return h;
  }
  // Phone and Torn PDA: the blue message, the case avatars, one large tile for the step, the rest folds.
  function phoneView(c) {
    const items = caseItems();
    const p = pars(c);
    const h0 = hintState(c);
    let h = infoMsg(`<b>${esc(c.title)}</b>. ${c.step} of ${c.total} steps solved. ${timeLine(c)}`);
    h += avatars(items);
    let tile = `<div class="tmh-img tmh-img2">${c.status === 'closed' ? '📁' : c.doneAt ? '✅' : '🔍'}<span class="tmh-badge">${c.doneAt ? 'Solved' : 'Step ' + Math.min(c.step + 1, c.total) + ' of ' + c.total}</span></div><div class="tmh-tbar">${segs(c.step, c.total, c.doneAt ? -1 : c.step)}</div>`;
    tile += `<div class="tmh-tt">${c.current && !c.doneAt && c.status !== 'closed' ? stepHead(c) : esc(c.title)}</div><div class="tmh-in2">`;
    if (p.length && playing(c)) tile += `<div class="tmh-story">${par(p[p.length - 1])}</div>`;
    tile += stepBox(c, false);
    if (playing(c) && c.current && !c.current.locked) {
      const circles = STAGES.map((w, i) => {
        const t = i + 1;
        const open = t in h0.got;
        const can = t === h0.next && (h0.free || h0.bal >= t) && !busy;
        return `<button class="tmh-hcir${open ? ' d' : ''}" data-act="buy" title="Hint ${t}: ${w}"${open || !can ? ' disabled' : ''}>${t}</button>`;
      }).join('');
      tile += `<div class="tmh-hints"><span class="mut">Hints (${h0.free ? 'free' : '1x, 2x, 3x Xanax'}):</span>${circles}${h0.free ? '' : `<span class="mut">Balance: <b>${h0.bal}x</b></span>`}</div>`;
      tile += Object.keys(h0.got).map((t) => `<div class="mut">Hint ${t}: <i>${linked(h0.got[t])}</i></div>`).join('');
    }
    tile += '</div>';
    h += `<div class="tmh-tile tmh-big">${tile}</div>`;
    const fold = (t, inner, openIt) => `<details class="tmh-fold"${openIt ? ' open' : ''}><summary>${t}</summary><div>${inner}</div></details>`;
    let f = '';
    if (p.length) f += fold('Full story', storyBox(c), c.doneAt || c.status === 'closed');
    f += fold('Chapters', chapterRows(c));
    if (!h0.free && playing(c)) f += fold('How to get hints', xanaxLine());
    if (!c.demo && c.board) f += fold('Leaderboard', boardBox(c));
    f += fold('Other cases', caseTiles(items.filter((it) => it.id !== replay)));
    return h + `<div class="tmh-folds">${f}</div>`;
  }
  function gameView() {
    const c = S.case;
    if (!c) return infoMsg(S.next ? `No case is open. Next case: <b>${esc(S.next.title)}</b>, ${day(S.next.start)}.` : 'The next case is not ready yet.') + blackBox('Cases', caseTiles(caseItems()));
    return narrow() ? phoneView(c) : pcView(c);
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
      b += gameView();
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
    const want = picked ? replay || 'live' : '';
    show(await http('GET', '/state' + (want ? '?case=' + encodeURIComponent(want) : '')));
  }
  function show(r) {
    if (r.error) {
      err = r.error;
      if (/does not accept|Put your Torn API key/.test(r.error)) S = null;
    } else {
      S = r;
      err = '';
      if (!picked) {
        // The first answer has no case: open the last case of the player (on any device), else this week, else the demo.
        picked = true;
        replay = r.resume ? r.resume.id || '' : r.live && r.live.status === 'open' ? '' : r.demo ? 'demo' : '';
        store.set('tmh.replay', replay);
        return refresh();
      }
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
    if (what === 'play' || what === 'live') {
      picked = true;
      replay = what === 'play' ? val || '' : '';
      store.set('tmh.replay', replay);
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
    if (on) {
      replay = store.get('tmh.replay', '');
      picked = false;
      cached();
    }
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
    // PC and phone use different layouts: draw again when the width passes 600 px.
    let wasNarrow = null;
    addEventListener('resize', () => {
      if (!open || !S) return;
      const n = narrow();
      if (wasNarrow !== null && n !== wasNarrow) render();
      wasNarrow = n;
    });
    addEventListener('hashchange', byHash);
    byHash();
    document.addEventListener('visibilitychange', () => {
      schedule();
      if (open && !document.hidden) refresh();
    });
  }

  init();
})();
