// ==UserScript==
// @name         Torn Minigame - Mystery Hunt
// @namespace    kamiren.torn-mystery-hunt
// @version      1.0.27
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
  const VER = (typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.version) || '1.0.27';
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
  const chOpen = {}; // chapter rows the player opened (true) or closed (false)
  const readOpen = {}; // solved steps whose story part is open
  let copyMsg = ''; // 'Copied.' after the Copy message button
  let caseMsg = ''; // the result of a past case purchase
  let zoom = ''; // id of the case picture shown larger
  let picked = false; // true after the first /state: then the page asks for the case on screen
  let devMsg = ''; // id of a closed case the player replays (after a 3-credit purchase)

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
#tmh .tmh-tb{padding-right:10px}
#tmh button.torn-btn{padding-left:8px;padding-right:8px;min-width:0}
#tmh .tmh-in{padding:10px}
#tmh .tmh-in,#tmh .tmh-story,#tmh .note{font-weight:normal}
#tmh .tmh-in b{font-weight:bold}
#tmh .tmh-top{display:flex;gap:14px;align-items:flex-start}
#tmh .tmh-pic{flex:none;width:120px;height:120px;border-radius:5px;background-size:cover;background-position:center;box-shadow:0 0 0 1px #000;cursor:zoom-in}
#tmh .tmh-zoom{position:fixed;inset:0;z-index:999999;background:rgba(0,0,0,.75);display:grid;place-items:center;cursor:zoom-out}
#tmh .tmh-zw{background:#222;padding:6px;border-radius:5px;box-shadow:0 0 0 1px #000,0 8px 30px rgba(0,0,0,.6);cursor:default}
#tmh .tmh-zw img{display:block;width:min(384px,86vw);height:auto;border-radius:3px}
#tmh .tmh-main{flex:1;min-width:0}
#tmh .tmh-hr{border:0;border-top:1px solid rgba(128,128,128,.35);margin:8px 0}
#tmh .tmh-old summary{cursor:pointer;color:#9a9a9a;margin-bottom:6px}
#tmh .tmh-lab2{font-weight:bold;margin-bottom:4px}
#tmh .tmh-seg{display:flex;gap:3px;background:#111;padding:3px;border-radius:9px}
#tmh .tmh-seg i{flex:1;height:10px;border-radius:5px;background:#3a3a3a}
#tmh .tmh-seg i.d{background:#8dc63f}
#tmh .tmh-seg i.n{background:#d7e24a}
#tmh .tmh-price{color:#8dc63f;font-weight:bold}
#tmh .tmh-htx{font-style:italic}
#tmh .tmh-hl{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:5px 0;border-bottom:1px solid rgba(128,128,128,.25)}
#tmh .tmh-hls{margin-bottom:6px}
#tmh .tmh-hend{margin-left:auto;text-align:right}
#tmh .tmh-hls{display:grid;grid-auto-rows:1fr}
#tmh .tmh-cl{display:grid;grid-template-columns:32px minmax(0,190px) 1fr minmax(40px,auto);align-items:center;gap:4px 12px;padding:8px 10px;border-bottom:1px solid #222;cursor:pointer}
#tmh .tmh-cl:last-child{border-bottom:0}
#tmh .tmh-cl.cur{background:rgba(255,255,255,.05);cursor:default}
#tmh .tmh-cl.off{cursor:default}
#tmh .tmh-ci{width:32px;height:32px;border-radius:50%;background:#3a3a3a;display:grid;place-items:center;font-size:13px}
#tmh .tmh-ci{position:relative;cursor:zoom-in;background-size:cover;background-position:center;box-shadow:0 0 0 1px #000}
#tmh .tmh-cl.off .tmh-ci{filter:grayscale(.6) brightness(.7)}
#tmh .tmh-ci i{position:absolute;right:-3px;bottom:-3px;font-size:10px;font-style:normal}
#tmh .tmh-cn b{color:#fff}
#tmh .tmh-cl.off .tmh-cn b{color:#999}
#tmh .tmh-cs{font-size:11px;color:#999;margin-top:2px}
#tmh .tmh-cc{text-align:right;color:#bbb}
#tmh .tmh-lst{margin:-10px;border-radius:0 0 5px 5px;overflow:hidden}
#tmh .tmh-row{display:flex;align-items:center;gap:10px;padding:6px 10px;border-bottom:1px solid #222;min-height:34px}
#tmh .tmh-row.ch{cursor:pointer;background:rgba(0,0,0,.12)}
#tmh .tmh-row.st{padding-left:24px}
#tmh .tmh-row.now{background:rgba(215,226,74,.08)}
#tmh .tmh-row.off{color:#888}
#tmh .tmh-sq{flex:none;width:26px;height:26px;border-radius:3px;background:#1c1c1c;display:grid;place-items:center;font-size:12px;color:#fff}
#tmh .tmh-rn{flex:1;min-width:0}
#tmh .tmh-rs{font-size:11px;color:#999}
#tmh .tmh-dot{flex:none;width:12px;height:12px;border-radius:50%;background:#444}
#tmh .tmh-dot.d{background:#8dc63f}
#tmh .tmh-dot.n{background:#d7e24a}
#tmh .tmh-tale{padding:6px 10px 8px 60px;border-bottom:1px solid #222}
@media (max-width:600px){#tmh .tmh-cl{grid-template-columns:32px 1fr minmax(40px,auto)}#tmh .tmh-cl .tmh-seg{grid-column:2/4;grid-row:2}}
@media (max-width:600px){#tmh .tmh-top{flex-direction:column;align-items:center}}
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
<div class="mut">The story uses your name, property, faction and job. A <b>Public</b> key is sufficient.
<a href="https://www.torn.com/preferences.php#tab=api" target="_blank" rel="noopener">Make a Public key here</a>.</div>
<div class="row" style="margin-top:6px"><input id="tmh-key" maxlength="16" placeholder="16 letters and digits" autocomplete="off"><button class="go" data-act="key">Save</button></div>
${msg ? `<div class="bad" style="margin-top:4px">${esc(msg)}</div>` : ''}${removed ? '<div class="ok" style="margin-top:4px">Key removed.</div>' : ''}
<div class="mut" style="margin-top:6px">The key stays in your script manager. The server reads only your profile and does not keep the key.</div></div>`;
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
    if (!b.length) rows = '<tr class="gap"><td colspan="3">Nobody solved the case yet.</td></tr>';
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

  // ---- Game page (1.0.24): "Story first", the same layout on PC, phone and Torn PDA.
  // The look mixes three Torn pages: Missions (story panel, rewards row),
  // Crimes (picture tiles), Education (blue message, segment bars).
  const who = () => `<a href="https://www.torn.com/profiles.php?XID=${OWNER}" target="_blank" rel="noopener">KamiRen</a>`;
  // Case pictures (ComfyUI, 64x64 JPEG): the round icons of the case list.
  const PICS = {
    demo: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCABAAEADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD5wccUzvT26U3uKoQUGg0dRQA8dBS0g+6KMk0wHdKKaDS0ANPQ0wdaexyCaZmgBT05qSGGW4fZBG8jnsi5NV5JVQZYge1ejaWyWOmwQwoAQgLseMsRkk0JXE3Y52x8LX8wBn2W6f7Ry35Cr1/pOl6Jpst1dFrmVRhFc4UsegwKv3WrxRHDzZP91OazNCtZfHHiW006HbFG8nlxhzwOCWc++FOKJNRVyqVOVSaiupyK6hKSWeK3mXOcBdpH0xirdmY7zcIlkidVLYb5l4GevGPyruvHvw+/sCdY4yfMDBeSDkkZBBAGQa5qyt1t9LUMuJZ+3omf6/yHvXGsTf4T355LOk/3r0tdNde1jDY/Lntio81YEiOMARsPb/61GyM9UI+jV2Hz5lXf3j9a2LTV5LpGF9cEFAAoztzVWa0SX7sjKfdc/wAqrtp8o5SSNvxx/OlqBvwLLK+y1tnZj0wvWodFv7/wr4kjvIQ6SQPu+XBK9+nf+oJFVdHjuzq8LXUsqxtlXl35wuORntnpXQa/4ft9OW11HT5BIj5EjJOJNrEcA989falJc0TShP2c1LsdD4i+ITa+yXNy8Mk8a5ihhQgb+xYnoBnOK5G3lCqqk5wOtUQQOgA+lKGxWMMPGF7dT1K+b1sQ489klskc5T1ldfuuw+hpCjD+E0mPUVrY8gmW7mH8ZP1qRb+QdQp/SqvHoaXC09QLq6gP4oyPoanTUIz13A+4zWXtX1pQo9aNQOhTV4nAEiWz/VNpp/2m0k/5Ybf+ucn+Nc5ilCilypGzxFR/E7+qTP/Z',
    c001: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCABAAEADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD5tDf8Sa0HpK/9KgzTlbOlwL6SP/IVFWqJY/NBJphNITQIdRmm0ZoAVsGmHpS0UAa9rqX/ABTUlp/ZVs0QOPtJ++HJ656/hWQavWJz4fux6Sqf5VQFTFWHJi0fSvTfAvw20/XdJtNR1TXZLSOcFhDDa7mADEcsTjt6V6noXwv8AWiBmA1CReS97cnH/fI2iuSrj6VN8urfkjqp4KrNc2iR8v5Gcd6K+ym8FeGbi1SGHQNJmhGPuW6gAexxnP41y+vfCvwVDE8l5b22lqw+8t06Y+m5sf8AjtZRzOm3Zot5fPoz5dor1XxF4T8B2m5bDW9VllHRIEWZT/wJgo/WvMb+FLe9nhjZmRGIVmABI98V2Uq0avwnNVoypbljSOdJvB15B/lUWfYflVjw2pkSWIHBdgBn6Vuf2TJ/fSrukTZs9N+H3Pg7SvaNv/Q2roZYzJZXSqMkqv8A6GtYXhCMweG9PRjyqsP/AB810MZxDP8A7o/9CFeBV/iS9We5T/hx9ENgZ4lTY7IwAGVJFeVeKZJZ/EWoSTSPK3nMMuxYge2a9TBryrxBxrl//wBd2/nWmH+Jk19kUcZcMegUVzWpEfb7j5FPz9xXSl8MoI4I61lXSKbiTKqTu7ivSw/xM8/EfCij4XurO1YvLFcTXCneEDqkfHTJwSa9W0+OyvbKKVUgkJUbyg4DY5FcXp76FAQy6UUI4JLb/wCZrdTxDaS4USeWBwBKCMfgKqqnLZE0mo7s6Fr26sI0itLG3nto+gFxsfrk8FcfrSTeLIVtZ47vTtRtmZQA3lCVc7geqE/yrD/tKFx+7m8z/cAH6moJLt26fL7k5Nc31aMtWjo9vJaJnX23ifRrgBY9St1k4+SVvLb8mxXnXiXULWHWr0yTx481iNp3Z59qszyCZTuRrgf7u4frWRJDpUzYNkgcnGMbP1Bq6eFjF3TJniZSVjMu/EMI4t4WfjGX4FZBvLy5uHeNnLMc7V5ArbutKso33IsR5+4rs2PzpyKqAKqhV9AK7IQjHY5JzlLc/9k=',
    c002: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCABAAEADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD5YFKKQUtWIDVgdBUG1j0Un8KmBxgHj600Jk8PQ59alxyKgiYDj3qXdTEPIxxSUNICuOM0zevqKAM8VNZgG5QEZ6/yqDNSW7YuIjkD5xyfrUFGr1FVb4fKrfhSzXPkSvEUJZGKnnjIOKjllM0DHAG3Bx69qYEKHBNOXc7hY1LMewFVy3pV2wuJFR0jIXAzn15ocrIcYpvU9J+BPgvTvF/i+60zxFHMsAsnmi8pwp3qy/XPyk1ifEvw7a6L4jmtdHilSFGK+W8gfgBcN6jJLcH+76Guchv72CQSQztG46MjFSPxFNe7u3Ys0gZickknJNY3lzc1zXkjaxkc+lHPvWmLVGOFTP4mpRpuSP3ZwfrWpkPFxpjuz3UVwkzne+1VcAnk45BxU9xHZrYC6tZjLFv8sjZsKNjIBB9QDggnoazJoR5jFl6n1q3Ei/2DeIBx9phbr/syigCnJcwf881b8KZbY86baMDb0/EUnlJ6VLAoDSEdcf4UpbDjuPpNq+n60E0ueKi1jY0vC5k1HVrSwRIzPcypCm/IAZmCj8MmvevHXwmHh2O2S2u1u2kjJYmPYQw4OBzx6V4TpdtbC7jkZpo9jBgyPhgRyCD2NexyfEQz2qfa5ri6mChTLcS72OPeubEqpzJwFTt1PN9Y0RYJWE8DrjumD+hx/OseeC3t7SWGJjKZnRiPLZdoXd1zx/FxgnvXVa94hW9djtHJ7VytxcB2JA61vScmveIklfQzmt0P3Qy/jTGg8pWYksSMYAq0xySaQEZra1xLTUz+fRv++TTjn+63/fJrQJHbNJn3pctx8zP/2Q==',
    c003: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCABAAEADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD5hHanU0U4UxCipI0LsFUZY9BTV61Ytzhjg4JGM0AatpDDa2pkuWyqnIVeSzHp+FZ883muSBgZ6VauGH2Xym4OQwH04/xqkBVCDAoxS9qMUgM/tThUamvdfBHwz8N6n4Y0vUb0X73NzAssg84bMnPQAA4/E1nUqKmryNadOVR2ieRG3RNHEkBjkuGYFgeSB6D0NULZ/NyCpDL1FemeONB0XTvECaJo2lQm4k8pRPNcSKNz8DgE9MjnNW7b4MajGHa71e3CEZZLU56e7kH9Kn20Uk3pcr2Em2lrY8ukkEqyyyy+Um3bGP4nOOuPSo7KR5IcuOnAb1roLzR9GsJWe01aHUD/AHJLRyD/AMCyKrWWp6fdRyK+kQq6YAaORkH5VXtE9UT7N7MoUVNcbPMzGmxT/DuJ/nUWK0TurmbVnYpJY3J/5Z4+pAr3/wCFtxq8/g20AubQLbs1ukbwE4VcYywYHPNePMMV658MLoQeEAD1NzL/AErlxS9w6sJ8Zyvj67ms/iFbXV9HGzo1tKVgJwwDDgbu/FeuXGs/uJRcWF/DlGGfKEi9D3QmvFfilN5ni+B/WKE/k5r2hbtZrWQj721sj04rmrfDB+R00fjmvM+Z92FJ2k4FZ+jZ/fEEDp1/Gr8n3GA9DVHRjhZfqK7Vscb3Ramk2uVOTjvTPOT3/KoL6dUuXU54x/KoPPQ960i9DGW7OjbpWlpU9zBBm2u7mD5jxHIQPy6fpWF/aSf8tLZfqjkfzzViDWbeNdvlyqPwP+FKSurFQdncd4ilu7zUYprm4M0qqqhmUDgNkZxiu8s/Gs8J/wBKsDgggmCUH9Gx/OvO7rULSeVXEjrjsUq1/bFoRzL2/ums5U1JJNGkKri20zHnuJfmEcPXPLEVQjjuIwVRioPXBq9JPDk4lU/nURuIh/H+laJJGTk2VDbOxJY5NOFrjqala4jz1P5UxrmPsCaZJ//Z',
    c004: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCABAAEADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD5iZWXqCKesRON3Ht3q6sBVOxb8KZtwTgd/atbCGKmAAf0pdlSAfNj8e1TpAWXIAwT7UxFURnHFKsZYhVGTmri27u6oACzHAAx1qzBavZ3iNcqwyCF24IpN2KSuYxjYRGcKfL3YzSRkOPfvXTaghW1keMAYGTuArnYwqksO/JzUwlzDnHlJZLyJWMUm4HaDkCp7ZFnQSREMhPHIzWfctbNKFnRyQM5T0p1vcafbyLJELpHBzkYpp2Jepdu5ha749pM4G4fKGXB9cVW0eeR5Et8LsAJzjn16mtS0vtNmuC7C48+bCsQuAfStiK0js7QRQj9wp4G4MeT6093cdjf0Hwbb6jo1tfFpPMk3E4lUYIYjp26VLe6MbVURAWUE5LMprrPhPoui31tJqccd6mo2GEmkeRRGxk3ABQevyjn0rX8RxRC2xdbWVmKja6d8/0rwcRip067g3dHu4bCwq0uZKzPENXtZJ0n/expCgJVSVySPXnp1rmBDI8TyBfkjIDHI4z0r0C80DToZC4to85z94bR+HTFch4ie3a7VbcLujyGZcY+nFenQrqfuxPOxGGdNc0zHSBdwKEhlzjPSpYrWMKTP8z852k4xVBZ5F6Mfyq0twqqMxsZCoya6U0cRf06KGa9htrKN1uJvk/eNhSSeOSeOK2PD84htIrN1cSozhuBgEE5FYtpezWUoubU7Z0w8ZAztP0PWpLG6kUGSYjeXLkFcdTk8fWpXMp+Rd48vmeyfDTUdVszcJHfxxaSJWZ7dyoZnZRhlJHTgZ+lcp8RdXurvxFOlwxaKBisAyAAh5zkdcnvWdP4sE8QjMTc9ckYrm724aSV5FyQxzgc1jHCxjXdfv5HRLFN0FRS/Ev/ANtutg1pfrctE4xGE2qDHyOpGTyDz7ViCJbm6dLNdiYZlEsijAAyeTgZ4OB36Cq5jaSYsSBk85qSRo4kbJBx/CDzW0aajdx0uYTqymkpa2M0Qy9on/75q3p9sHuoxdLJHAAWkYJk7QCT/LFTRvcD3+tTebcGKSPKBX4J5zjGMdcVXKZ3Les6ebLWLm3sVllgUho228lWUMPyBx+FUpIbhhnyZM/7taR1W6F6bqGQwzbQoMZIwAu3GfcdfqajW8I6oPwNVbUCk9tcxsyGFiV4yoyPwI4NMaO9VSEhlx6hOlWpdSY5UK4Hs+KqvdOwwSxHoZGP9aAIfKu4Ud5I5AmQ7Ergcf8A6zSpplzco84CKM4w5wTx1x6UjOWBBC4PtQJHC7Q7BR2B4qbAf//Z',
  };
  // All cases in one list: demo, past cases, this week, the next case.
  function caseItems() {
    const a = [];
    const short = (t) => new Date(t).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
    if (S.demo) a.push({ id: 'demo', title: S.demo.title, sub: 'Demo · free', x: S.demo });
    (S.past || []).forEach((p) => a.push({ id: p.id, no: p.no, title: p.title, sub: p.unlocked ? 'Past' : `Past · ${cr(S.unlockXanax || 3)}`, lock: !p.unlocked, x: p }));
    if (S.live) a.push({ id: '', title: S.live.title, sub: S.live.status === 'open' ? 'This week · closes ' + day(S.live.closes) : 'Closed', x: S.live });
    if (S.next) a.push({ id: null, pic: S.next.id, title: S.next.title, sub: 'Opens ' + short(S.next.start), lock: true, soon: S.next.start });
    return a;
  }
  const segs = (done, n, now) => Array.from({ length: n }, (_, i) => `<i class="${i < done ? 'd' : i === now ? 'n' : ''}"></i>`).join('');
  // The case picture (Sin City style, black and white). A click opens it larger.
  function caseImg(c) {
    const src = PICS[c.id];
    if (!src) return '';
    return `<span class="tmh-pic" data-act="zoom" data-v="${esc(c.id)}" title="Larger picture" style="background-image:url(${src})"></span>`;
  }
  // The larger picture: a click outside the picture window (or Esc) closes it.
  const zoomBox = () => (zoom && PICS[zoom] ? `<div class="tmh-zoom" data-act="unzoom"><div class="tmh-zw" data-act="noop"><img src="${PICS[zoom]}" alt=""></div></div>` : '');
  const pars = (c) => (c.tale && c.tale.length ? c.tale : [[c.intro, c.story].filter(Boolean).join(' ')]).filter(Boolean);
  const par = (t) => `<span class="tmh-par">${linked(t)}</span>`;
  // The full story: the older parts fold, the newest part stays open.
  function storyBox(c) {
    const p = pars(c);
    if (!p.length) return '';
    if (p.length === 1) return `<div class="tmh-story">${par(p[0])}</div>`;
    return `<div class="tmh-story"><details class="tmh-old"><summary>Previous story (${p.length - 1})</summary>${p.slice(0, -1).map(par).join('')}</details>${par(p[p.length - 1])}</div>`;
  }
  function stepHead(c) {
    const cur = c.current;
    return `Chapter ${cur.chapter}${cur.title ? ': ' + esc(cur.title) : ''} · <b>${esc(cur.sub || '')}</b>`;
  }
  // The clue, the suspect cards, the answer box (or the suspect buttons), and the result of the last answer.
  function stepBox(c, head = true) {
    if (c.status === 'closed') return `<div class="tmh-lab2">Case closed: the solution</div><ol>${c.solution.map((s) => `<li>${esc(s.label)}: <b>${esc(s.answer)}</b></li>`).join('')}</ol>`;
    if (c.doneAt) return `<div class="ok">Case solved${c.place ? '. Place ' + c.place : ''}.</div>`;
    const cur = c.current;
    if (cur.locked) return `<div class="mut">${stepHead(c)}</div><div>Next chapter: ${day(cur.opensAt)}. In <b class="tmh-cd" data-t="${cur.opensAt}">${clock(cur.opensAt)}</b></div>`;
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
    if (c.status === 'demo') return 'Demo case: free hints, no leaderboard.';
    if (c.status === 'replay') return 'Replay: not on the leaderboard.';
    if (c.status === 'open' && !c.doneAt) return `Time left: <b class="tmh-cd" data-t="${c.closes}">${clock(c.closes)}</b>`;
    if (c.status === 'open') return 'Case closes: ' + day(c.closes) + '.';
    return 'Case closed.';
  }
  // Short text for the title bar: the long text would wrap on a phone.
  function barLine(c) {
    if (c.status === 'demo') return 'Demo case';
    if (c.status === 'replay') return 'Replay';
    if (c.status === 'open' && !c.doneAt) return `Time left: <b class="tmh-cd" data-t="${c.closes}">${clock(c.closes)}</b>`;
    return c.status === 'open' ? 'Solved' : 'Closed';
  }
  function hintState(c) {
    const got = {};
    (c.hints || []).forEach((x) => (got[x.tier] = x.text));
    return { got, next: c.nextHint ? c.nextHint.tier : 0, bal: (S && S.balance) || 0, free: !!c.demo };
  }
  // The one place that tells how to buy credits (hints and past cases are paid with credits).
  const COPY_TEXT = 'mystery hunt minigame';
  const creditLine = () => `<div class="mut tmh-cred"><div>Purchase credits with Xanax. 1 Xanax = 1 credit.</div><div>Xanax sent to ${who()} with the message <b>"${COPY_TEXT}"</b> counts as a credit purchase. Xanax sent without the message counts as a donation and is greatly appreciated.</div><div class="row" style="margin-top:6px"><button class="go" data-act="copy">Copy message</button>${copyMsg ? `<span class="ok">${copyMsg}</span>` : ''}</div></div>`;
  const cr = (n) => n + (n === 1 ? ' credit' : ' credits');
  const blackBox = (title, inner, right, cls) => `<div class="tmh-box ${cls || ''}"><div class="title-black top-round tmh-tb"><span>${title}</span>${right ? `<span class="tmh-tbr">${right}</span>` : ''}</div><div class="cont bottom-round cont-gray tmh-in">${inner}</div></div>`;
  // Hints: one row for each hint, as the rows of the Missions rewards list.
  function hintRow(c) {
    const h = hintState(c);
    const rows = [1, 2, 3].map((t) => {
      let end;
      if (t in h.got) end = `<span class="tmh-htx">${linked(h.got[t])}</span>`;
      else if (t === h.next) end = `<button class="go" data-act="buy"${(!h.free && h.bal < t) || busy ? ' disabled' : ''}>${h.free ? 'Open' : 'Buy'}</button>`;
      else end = '<span class="mut">🔒</span>';
      return `<div class="tmh-hl"><b>Hint ${t}</b><span class="tmh-price">${h.free ? 'Free' : cr(t)}</span><span class="tmh-hend">${end}</span></div>`;
    }).join('');
    const bal = `<div class="tmh-hl"><b>Balance</b><span class="tmh-price">${cr(h.bal)}</span></div>`;
    return blackBox('Hints', `<div class="tmh-hls">${bal}${rows}</div>` + creditLine());
  }
  // All cases in one list (as the Missions list rows): icon, title, state, a 10-segment bar, steps solved.
  function caseList(items, onScreen, withCredits) {
    const row = (it) => {
      const x = it.x || {};
      const cur = it.id === onScreen;
      const go = !cur && !it.lock && it.id !== null;
      return `<div class="tmh-cl${cur ? ' cur' : ''}${it.lock ? ' off' : ''}"${go ? ` data-act="play" data-v="${esc(it.id)}"` : ''}><span class="tmh-ci"${PICS[x.id || it.pic] ? ` data-act="zoom" data-v="${esc(x.id || it.pic)}" style="background-image:url(${PICS[x.id || it.pic]})"` : ''}>${PICS[x.id || it.pic] ? (it.lock ? '<i>🔒</i>' : '') : it.lock ? '🔒' : '🔍'}</span><div class="tmh-cn"><b>${esc(it.title)}</b><div class="tmh-cs">${esc(it.sub)}</div></div><div class="tmh-seg">${segs(x.step || 0, x.total || 10, cur && !x.doneAt ? x.step || 0 : -1)}</div>${it.lock && it.id ? `<span class="tmh-cc"><button class="go" data-act="unlock" data-v="${esc(it.id)}"${busy || (S.balance || 0) < (S.unlockXanax || 3) ? ' disabled' : ''}>Buy</button></span>` : `<span class="tmh-cc">${x.step || 0}/${x.total || 10}</span>`}</div>`;
    };
    const msg = caseMsg ? `<div style="margin-top:8px">${caseMsg}</div>` : '';
    return `<div class="tmh-lst">${items.map(row).join('')}</div>${msg}${withCredits ? `<div style="margin-top:18px">${creditLine()}</div>` : ''}`;
  }
  // Chapters (as the Missions step list): each chapter is one row, its steps are under it.
  // A solved step has a Read button: it shows the story part of that step.
  function chapterList(c) {
    const n = 5;
    const per = Math.max(1, Math.round(c.total / n));
    const chs = c.chapters || [];
    const tale = c.tale || [];
    const curCh = c.doneAt ? n + 1 : c.current ? c.current.chapter : 1;
    let h = '';
    for (let k = 1; k <= n; k++) {
      const ch = chs[k - 1];
      const done = k < curCh;
      const now = k === curCh;
      const open = chOpen[k] !== undefined ? chOpen[k] : now;
      const solved = Math.max(0, Math.min(per, c.step - (k - 1) * per));
      h += `<div class="tmh-row ch${ch ? '' : ' off'}" data-act="ch" data-v="${k}"><span class="tmh-sq">${done ? '✓' : now ? '🔍' : '🔒'}</span><div class="tmh-rn"><b>${ch ? `Chapter ${k}: ${esc(ch.title)}` : 'Chapter ' + k}</b><div class="tmh-rs">${ch ? `${solved}/${per} steps` : 'Locked'}</div></div><span class="tmh-dot${done ? ' d' : now ? ' n' : ''}"></span></div>`;
      if (!open || !ch) continue;
      for (let s = 0; s < per; s++) {
        const i = (k - 1) * per + s;
        const sub = ch.steps && ch.steps[s];
        const sd = i < c.step;
        const sn = i === c.step && !c.doneAt;
        if (!sub) {
          h += `<div class="tmh-row st off"><span class="tmh-sq">🔒</span><div class="tmh-rn">Locked</div><span class="tmh-dot"></span></div>`;
          continue;
        }
        const t = tale[i + 1];
        h += `<div class="tmh-row st${sn ? ' now' : ''}"><span class="tmh-sq">${sd ? '✓' : '🔍'}</span><div class="tmh-rn"><b>${esc(sub)}</b>${sn ? '<div class="tmh-rs">Current step</div>' : ''}</div>${sd && t ? `<button class="go" data-act="read" data-v="${i}">${readOpen[i] ? 'Close' : 'Read'}</button>` : ''}<span class="tmh-dot${sd ? ' d' : sn ? ' n' : ''}"></span></div>`;
        if (sd && t && readOpen[i]) h += `<div class="tmh-tale">${linked(t)}</div>`;
      }
    }
    return `<div class="tmh-lst">${h}</div>`;
  }
  const infoMsg = (html) => `<div class="info-msg-cont border-round m-top10 blue tmh-msg"><div class="info-msg border-round"><div class="delimiter"><div class="msg right-round"><p>${html}</p></div></div></div></div>`;

  // The story panel with the ring on top, the step bar, the hint cards, the leaderboard, the other cases.
  function pcView(c) {
    const items = caseItems();
    const info = (c.status === 'open' && !c.doneAt) || c.status === 'demo' ? '' : `<div class="mut" style="margin-bottom:6px">${timeLine(c)}</div>`;
    let h = blackBox(esc(c.title), `<div class="tmh-top">${caseImg(c)}<div class="tmh-main">${info}${storyBox(c)}<hr class="tmh-hr">${stepBox(c)}</div></div>`, barLine(c), 'tmh-panel');
    h += blackBox('Chapters', chapterList(c));
    const hints = playing(c) && c.current && !c.current.locked;
    if (hints) h += hintRow(c);
    if (!c.demo && c.board) h += boardBox(c);
    if (items.length) h += blackBox('Cases', caseList(items, replay, !hints));
    return h;
  }
  function gameView() {
    const c = S.case;
    if (!c) return infoMsg(S.next ? `No open case. Next case: <b>${esc(S.next.title)}</b>, ${day(S.next.start)}.` : 'No open case.') + blackBox('Cases', caseList(caseItems(), undefined, true));
    return pcView(c);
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
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && zoom) act('unzoom');
      });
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
    else if (!S) b = err ? `<div class="bad">${esc(err)}</div><div class="sec mut" style="margin-top:6px"><a href="#" data-act="newkey">Change key</a> · <a href="#" data-act="delkey">Remove key</a></div>` : '<div class="mut">Loading...</div>';
    else {
      if (S.dev && store.get('tmh.dev', false)) b += devBox();
      if (S.owner && !S.ownerReady) b += ownerBox();
      b += gameView();
      if (err) b += `<div class="bad">${esc(err)}</div>`;
      b += `<div class="mut">Key saved. <a href="#" data-act="newkey">Change key</a> · <a href="#" data-act="delkey">Remove key</a> · v${esc(VER)}</div>`;
    }
    p.innerHTML = `<div class="h">🔍 <span>Mystery Hunt${S && S.player ? ' · ' + esc(S.player.name) : ''}</span><button class="x" data-act="close" title="Close">✕</button></div><div class="b">${b}</div>${zoomBox()}`;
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
    if (what === 'noop') return;
    if (what === 'zoom' || what === 'unzoom') {
      zoom = what === 'zoom' ? val : '';
      return render();
    }
    if (what === 'copy') {
      try {
        await navigator.clipboard.writeText(COPY_TEXT);
      } catch (e) {
        const ta = document.createElement('textarea');
        ta.value = COPY_TEXT;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      copyMsg = 'Copied.';
      render();
      setTimeout(() => ((copyMsg = ''), render()), 2000);
      return;
    }
    if (what === 'ch' || what === 'read') {
      const o = what === 'ch' ? chOpen : readOpen;
      const k = Number(val);
      const cur = S && S.case && S.case.current ? S.case.current.chapter : 0;
      o[k] = !(o[k] !== undefined ? o[k] : what === 'ch' && k === cur);
      return render();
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
      } else if (what === 'unlock') {
        const r = await http('POST', '/unlock', { case: val });
        caseMsg = r.error ? `<span class="bad">${esc(r.error)}</span>` : '';
        if (!r.error) {
          busy = false;
          return act('play', val); // open the bought case at once
        }
      } else if (what === 'buy') {
        const r = await http('POST', '/hint', { case: replay });
        if (r.error) flash = `<span class="bad">${esc(r.error)}</span>`;
        else flash = `<span class="ok">Hint ${r.tier} is open.</span>`;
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
    addEventListener('hashchange', byHash);
    byHash();
    document.addEventListener('visibilitychange', () => {
      schedule();
      if (open && !document.hidden) refresh();
    });
  }

  init();
})();
