// ==UserScript==
// @name         Torn Minigame - Mystery Hunt
// @namespace    kamiren.torn-mystery-hunt
// @version      1.0.36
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
  const VER = (typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.version) || '1.0.36';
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
  let histOpen = false; // the Transaction history fold in the Balance row
  let copyMsg = ''; // 'Copied.' after the Copy message button
  let caseMsg = ''; // the result of a past case purchase
  let zoom = ''; // id of the case picture shown larger
  let storyOpen = false; // the "Previous story" fold stays open over refreshes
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
  // Key words in the story, steps and hints link to the Torn page where the player goes next (links from the City page).
  const CITY = 'https://www.torn.com/city.php';
  const T = 'https://www.torn.com/';
  const SHOP = (k) => T + 'shops.php?step=' + k;
  const LINKS = [
    ["Bits 'n' Bobs", SHOP('bitsnbobs')], ['Super Store', SHOP('super')], ['Pharmacy', SHOP('pharmacy')], ['Post Office', SHOP('postoffice')],
    ["Sally's Sweet Shop", SHOP('candy')], ['Jewelry Store', SHOP('jewelry')], ['Print Store', SHOP('printstore')], ["Big Al's Gun Shop", T + 'bigalgunshop.php'],
    ['TC Clothing', SHOP('clothes')], ['Cyber Force', SHOP('cyberforce')], ['Docks', SHOP('docks')], ['Pawn Shop', SHOP('pawnshop')],
    ['Nikeh Performance', SHOP('nikeh')], ['Recycling Center', SHOP('recyclingcenter')], ['Education', T + 'page.php?sid=education'],
    ['Stock Market', T + 'page.php?sid=stocks'], ['Gym page', T + 'gym.php'], ['Estate Agents', T + 'estateagents.php'], ['Raceway', T + 'page.php?sid=racing'],
    ['Crimes page', T + 'crimes.php'], ['Museum', T + 'museum.php'], ['Merits', T + 'page.php?sid=awards&tab=merits'], ['Awards', T + 'page.php?sid=awards'],
    ['Item Market', T + 'page.php?sid=ItemMarket'], ['Torn City', CITY],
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
#tmh .tmh-price{color:#8dc63f;font-weight:bold}
#tmh .tmh-htx{font-style:italic}
#tmh .tmh-hl{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:5px 0;border-bottom:1px solid rgba(128,128,128,.25)}
#tmh .tmh-hls{margin-bottom:6px}
#tmh .tmh-hend{margin-left:auto;text-align:right}
#tmh .tmh-hls{display:grid;grid-auto-rows:1fr}
#tmh .tmh-hrows{margin:10px 0 0;border-top:1px solid rgba(128,128,128,.25)}
#tmh .tmh-hrows .tmh-hl:last-child{border-bottom:0}
#tmh .tmh-hd{display:flex;flex-direction:column;gap:2px;min-width:0}
#tmh .tmh-hi{display:inline-flex;color:#bbb}
#tmh .tmh-hl.off .tmh-hd,#tmh .tmh-hl.off .tmh-hi{opacity:.55}
#tmh .tmh-cl{display:grid;grid-template-columns:32px minmax(0,190px) 1fr minmax(40px,auto);align-items:center;gap:4px 12px;padding:8px 10px;border-bottom:1px solid #222;cursor:pointer}
#tmh .tmh-cl:last-child{border-bottom:0}
#tmh .tmh-cl.cur{background:rgba(255,255,255,.05);cursor:default}
#tmh .tmh-cl.off{cursor:default}
#tmh .tmh-ci{width:32px;height:32px;border-radius:50%;background:#3a3a3a;display:grid;place-items:center;font-size:13px}
#tmh .tmh-ci{position:relative;cursor:zoom-in;background-size:cover;background-position:center;box-shadow:0 0 0 1px #000}
#tmh .tmh-cl.off .tmh-ci{filter:brightness(.6)}
#tmh .tmh-ci i{position:absolute;right:-3px;bottom:-3px;width:14px;height:14px;border-radius:50%;background:#222;color:#bbb;display:grid;place-items:center;font-style:normal}
#tmh .tmh-ci i svg{width:10px;height:10px}
#tmh .tmh-ci{color:#bbb}
#tmh .tmh-ico{display:inline-flex;vertical-align:middle}
#tmh .tmh-copy{display:flex;align-items:center;gap:8px;margin-top:6px}
#tmh .tmh-copy .ok{line-height:1;margin:0}
#tmh .tmh-cc{display:flex;justify-content:flex-end;justify-self:end}
#tmh .tmh-cc .torn-btn,#tmh .tmh-hend .torn-btn{margin:0}
#tmh .tmh-hist{margin:0 0 6px 12px;padding-left:10px;border-left:2px solid rgba(128,128,128,.35);max-height:240px;overflow-y:auto}
#tmh .tmh-ev{display:flex;align-items:center;gap:10px;padding:6px 0;border-bottom:1px solid rgba(128,128,128,.2)}
#tmh .tmh-ev:last-child{border-bottom:0}
#tmh .tmh-ev p{margin:0;flex:1;min-width:0}
#tmh .tmh-ev time{flex:none;text-align:right;font-size:11px;color:#999;line-height:1.3}
#tmh .tmh-cn b{color:#fff}
#tmh .tmh-cl.off .tmh-cn b{color:#999}
#tmh .tmh-cs{font-size:11px;color:#999;margin-top:2px}
#tmh .tmh-cc{text-align:right;color:#bbb}
#tmh .tmh-lst{margin:-10px;border-radius:0 0 5px 5px;overflow:hidden}
#tmh .tmh-row{display:flex;align-items:center;gap:10px;padding:6px 10px;border-bottom:1px solid #222;min-height:34px}
#tmh .tmh-row.ch{cursor:pointer;background:rgba(0,0,0,.12)}
#tmh .tmh-row.st{padding-left:24px}
#tmh .tmh-row.now{background:rgba(255,255,255,.04)}
#tmh .tmh-sq.n{color:#e8862a}
#tmh .tmh-dot.n{background:#e8862a}
#tmh .tmh-row.off{color:#888}
#tmh .tmh-sq{flex:none;width:26px;height:26px;border-radius:3px;background:#1c1c1c;display:grid;place-items:center;color:#777}
#tmh .tmh-sq.d{color:#8dc63f}
#tmh .tmh-rn{flex:1;min-width:0}
#tmh .tmh-rs{font-size:11px;color:#999}
#tmh .tmh-dot{flex:none;width:12px;height:12px;border-radius:50%;background:#444}
#tmh .tmh-dot.d{background:#8dc63f}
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
    const medal = ['#e8b923', '#c0c0c0', '#cd7f32'].map((c) => `<span class="tmh-ico" style="color:${c}">${ICON.medal}</span>`); // gold, silver, bronze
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
      ? `<div class="mut" style="margin-top:8px">Testers (only you see this list): ${S.devs.length ? S.devs.map((d) => `<a href="https://www.torn.com/profiles.php?XID=${d.id}" target="_blank" rel="noopener">${esc(d.name || 'Player')} [${d.id}]</a> <a href="#" data-act="deldev" data-v="${d.id}" title="Remove this tester" class="tmh-ico">${ICON.close}</a>`).join(' · ') : 'none'}</div>` +
        `<div class="row" style="margin-top:6px"><input id="tmh-devid" maxlength="12" placeholder="Player ID" autocomplete="off"><button class="go" data-act="adddev"${busy ? ' disabled' : ''}>Add tester</button></div>`
      : '';
    // Daily clue check: the server reads the Torn data again. Only the owner gets the problems list.
    const clues = S.clueErrors && S.clueErrors.length ? `<div class="mut" style="margin-top:6px">Clue check problems (only you see this): ${S.clueErrors.map(esc).join(' · ')}</div>` : '';
    return `<div class="sec"><div class="lab">Developer</div><div class="devrow">${btns}</div>${devs}${clues}${devMsg ? `<div class="mut" style="margin-top:4px">${devMsg}</div>` : ''}</div>`;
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
  // Case pictures (ComfyUI, in the style of the Torn Crimes pictures: grey photo, one yellow accent; 384x384 JPEG).
  // They show only the mood of the case intro, never a clue or an answer object.
  const PICS = {
    demo: 'data:image/jpeg;base64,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',
    c001: 'data:image/jpeg;base64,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',
    c002: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAkGBwgHBgkIBwgKCgkLDRYPDQwMDRsUFRAWIB0iIiAdHx8kKDQsJCYxJx8fLT0tMTU3Ojo6Iys/RD84QzQ5Ojf/2wBDAQoKCg0MDRoPDxo3JR8lNzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzf/wAARCAGAAYADASIAAhEBAxEB/8QAHAAAAgMBAQEBAAAAAAAAAAAAAwQBAgUGAAcI/8QAVBAAAQMCBAIFBggKBwUHBQAAAQACAwQRBRIhMUFRBhMiYXEycoGRobEUIyQzUmLB0QclNEJjc5KTsuEVFkNEU1SCNmSDovAmNVV0lKPiN0WEwvH/xAAaAQEAAgMBAAAAAAAAAAAAAAAAAQIDBAUG/8QAJhEBAAIBAgYDAQADAAAAAAAAAAECAxEyBBMxM1FxEhQiQQUhI//aAAwDAQACEQMRAD8A+JOFkNMPCC4IKjTUK/Wv5+xUXkBOufzHqUid/d6kOymyC/Xv7vUrdfJ3epDDVYNQWFRJ3epSJ5O5VyqQ1Bbr5O5WE8ncqhikMQW69/IKwnfyCqGK4jQeE8ncrCd/JeEav1SCBUSKwqH8lIiVxEgqKh/JWFTJyUiHuVxB3IIFS/6KsKl44KzYFcQFBAqn8lPwl/L2qwgKkQHkoECqfy9q98Kdy9qsYSoMOqkQat30Shmqd9Eq5hQ3QlBU1TuRVDVO5FWMJsqGLuQQ6qPIqhqu4qTGqGNB41XcVU1PcVBj12VTGgsanuKr8KHIqpYqFiAhqRyKg1I5H1IZYq5UBPhA71BqG96EWqpagN145FR145FBsosgMZgqPluLBUIUIPAK7RdQ0XRmN2QSxuiK1vNSxqM1qBZ7UB41Tb2pd4QAIXgFYhWAQVAVg1WDVcNQVDVYNVw3gFIagqGqwaiNb3IgYgE1miuI+5FaxEaxAAR9yI2LuRxHdGZF4oFmxbaIohTLIe5MCHbRAk2G42RGwcE62KxCK2G/BAg2n20RGwa6BaDYO5XbB3IEPg4tsrCDuWvQUJrsRp8PidG2eckMDzYbX15bLWqOiGK00kLJ4omCaQRxv6wFrnHYc/Yg5P4OLgKfg44BdPVdFMYpml8lC8saLuewhwAHgsoRC2yDNMGuygwDktUwdygwa2sgyjT3Ko6n12WwYNLWQXQdyDJdT9yEYOQWu6FDdBYoMd8HchOhWs6E8kN0Q5IMl0XchuiWo6LkgvhQZzo+5DMfctB0SC6PVAk5ioWJxzEN0aBUsVS1MFqqWoFi1QWo5aqlqABCgBFLVWyD0YTDGqkbUxG3VBeNvcjtYvRs0TDG6IEJGpaQJ6Ru6WkCBUtVg1WI0XgEHgFcN1UgIjW6oKhqu1h4KwaiMbvogqGojG3Gyu1miMyNBRjEVrFNEfhGJMow3Lme1pdvuQFvdKcFb0exWalM/WxMeWsky2J0B1HpQYrI9kdkftVGzwf4g9SO2aH6Y9RQXZHxTAjuNlWKWEjR49RTEbo3bO9hQVZFojMj7kRjGkb+xJ1mKwU3xcBEsvEDZviUDTzHDGXyuDG8ysqsxe920rS0fTO58BwXY4V0Eh6QdH4MaqsdFLnBDmyxDJGQbWvcaLEj6CVs2JyUFLV0ks7ZpImgvLc5a0O0vzB0QKdBHu/rdh7ySXGQ6k/VK+hY1Uuk6VYQLnLeI2vpfOdVwnRWjloullEyduV8c5a5vIgEELsMUdfpRhRv+dD/ABlB3lebYZV/qH/wlfHWNBA04BfX64Olop4oxd743NaOZIsFwA6JY2Gj5C79tv3oMPIpDLbrdb0Vxq35C7T67fvUnoxjP/h8noc370GC5l0Ix6ldAei+NHbD5vZ96r/VjGtjhs/qH3oOfMY5ITo+5dDL0dxeMXfh04HgFnVFFUQkiaF7DxzBBkujudkF0QC0HBoO4QnhgFyQB4oM58R4IDo+a0ZOrGzm+tLvMf0h60CMkaXfHZPPLPpN9aC/J9JvrQIuYhOYnnBmwc31oTmg7EHwQJliE5qcew8QhObqgUc1ULUy5qGWoFy1Vyo7mqoag9G1NxMsgxNTcbeYQEiamGsURsTDW2CDNlHFKSN3WhK3QpOQIFiOyoARSOz6VAaglg0RGi681qK0IPNaiMbzXmN5ooCCBZouUtNiIj0jZcjiUedpyLKlb2vSg1+jMjp8dglfa7nxmw88LvvwvxZaiWQDtGrfr/pauC6Itvi9MO+P+ML6R+FuMyVZZzne72NQfLKeS8oDgnw+0hHBTDRuzi7bpwUmV2Yiw31QWpcp2ITr54KOLrJnho4cz4BZVZi0dO3q6UNe/i8jQeHNYs00k7y+R5c48Sg1K/GpqoGOH4qHiAe07xKJgD8Pjr2vxdsrqUNdcRC5zW7PtWRGPanIm3CD6z0KoqfHPwfPw+sz9TLM++U2IIcCCFxHSWgqcKmqYsHmlLqWsA6x8hLzeNut13f4NDk6MZRqeueVz2M9rEcVJ2NX/wDqEGP0UfL/AExRGd5dJmOZ19zlK62tdm6SYTc/nRfxrlsCblxun4WefcV0dU6/SLCu90f8aD6Pm7TPOHvWiBIdLrLB7bPOHvWuHnkfUgo7M1tzwFysnCsepcUlfHRucXsaH5XNsSwmwd4X9K2S71rPw/DKHDZJ5KGljhdO7NIWDyj/ANcEDrHuG4PqVnS2GxU9YANSgVMwDDY8EGRjeJPaRGwWHNcXidVJI5xczTxWvjNRN1rhcOHNczXvJa7M303QIVFib6D0pCqAIN7nuVp4sw8v0XSzGZDdz7910CU9gdAk5Rrdp1WnUPJ0a4EcrIJYwt7bAUGTITxCG7W1hcpqaG7yQ0+hebBIWizPSg1MCwjBZ6OWqxzEvggD2siYG3zE3uSeAH2rAbV0sE80cbi6EyERvtuAtH4K58WR1jHuQVj41TtgkgawAAtO3ig0rBzbtIIPFDexeoQepCM8IE3NQ3NTT233QnN5oFnBVa3Qozgoa3QoJjam4m6hAjCcibzCA0bUwxtyqRtTLGoMmQaFKyNunXjdKyDRAqR2fSvNGqK4dn0rzW6oJYEQNXmt9SI1BLAitbdQxv8AJFaEApm9ghY041Pit6VvYKw60t2uL5tkGx0QiecWp3Na4tBj2F7dsL6j+EaBs9e5xDiwSvOYDSxDeK4j8GUwixaBzpGtbmFy5wC+t9KHtf0bl6t7X9omzHA+5B8wfhNLVYa6Kad8Pba4SReVbXRcA2jxGpD5IYaueBj8peGucAb6AnmukxDpVimFlkVHIxty4OD4muBGmhBC2eiWIS0n4P8AGatjWveKqBxa7QHtexByM1KHsjLBY2sQeatiOGOoWROMgcJIWS2A2zcEu3EZGzkOaDeVxPrK1+kjrmkPA0EBt6EGX1L4yA7TS6chaA0k8VFXqIyN8qpWP6mjdrqRlHiUHqLpZjWHBzMPr5IYMxLYwAWj1hGouk2I1s9QakxPzu61zsliXaBc3IcrCtDCY8sMj/pEBB1fR2qdLjlKHNAJeTp4FdPUG3SLB/Oj/iXI9F3fjul8T/CV1E7v+0GEa7PZ/EEH0HGXubg1c+N2R7aeQtcDaxDSQbr4TH0k6SBgticpFv8AO/8AyX3TGWCXBK5hOjqaQH9kr4Uzo9QkC76jbk1Y75KU3StFbW6CDpR0nH/3Kb/1v/yU/wBaulH/AInP/wCr/mh/1doP8Wp/ZaoPRyh/xan9lqp9nF5Tyr+Bv629KOGJ1H/qv5qp6XdKSP8AvGoP/wCR/NBPR2iH9tUfsN+9UPR+i/xaj9hv3p9jF5OXfw9L0m6ROJL62ck73lv9qA7HcccbmomJ550V2AUYGk0/7A+9U/oKk/zE37sfep5+Pycu3gE4xjJ/tpj6iqnFcYP58n7I+5FOCUv+bmH/AAh96qcGpR/fJR/wv5qedj8nwt4UOI4yRbrH25ZG/chPr8VA7Ur/ANlv3J6n6ORVBHVVz/THb7VoQ9Aauqe2KlrGvkdo0PBaD6VXn49dNTl206Oadile06zH9kfcu9jommkpy0XLoWOJ43LQT7VxVBhD5qHFah7T8jawX7y+32FfRqRjjHTtaDpDGP8AlCzqMn4K5pIy6Fc10ri6uqpha12n3r6XSxvq6w0c0GcgNLXk2eLA9nwXz/pvY1tK0xyRSsD2yRvt2Tm0sRvogHQt+Jb4Ir2qaJvxLfBFe1Ao5iE9vFNuCC4cECbm72UMbofFGLVEbdHeIQTG3WybjbayBG1NxjZAeEX0TAFkOFqYDUGTILhKyN0TrxZKycUC+XsX7/sUjTRXcOx6VVoQWaN0VrVVgRmhBLWooFlDRoiNbyQK1hcIjluFz8zCXC54rpqu3V2ssCqAzNP1kHYfg5oKSqxKEVNNFM0usRIwOB9a+hdMcCweLA5JafDKWCQOsHRRhh9YsuG/BhpidP8ArAvo3TVw/q/KP0hQfAMXGWSzXSEX0DnZveux6Pf/AE0xkfp4j/zLjsZ+d/1LpOjdXXVPRXEcKocLnqA8tkkma8ARhrrkkFBzLx8rd+sd71v9JNY6PuoIR7CsEMe+frDG5rHvJaSO9b/SUWjpB/uUXuQLMBk6vMdgClMXkzOZGOAuU9Si8IPMALIqH9bO9/AnTwQJy6ua30rapI+rpGt47lZMDOsqByuty3xSDR6OG2MU3DtH3FdPM78e4Vzzs/iXL9HR+OKW30j7iujndbHMKPJzP4kH0iuObCqkc4Hj/lK+aMoDYacF9Kn1oXN5xkexc02k7OoXO43rDZwdJc4aE22UGi20Gq6Z1KA06IIpRbbVaOjYc06jOuiE6lIXSS0wG43S76bXbRQaOdfTabIDqfuW/JTjZKy09uCnVGjCkhsgPi7ltSwdyWkp7K8WRMC4LDmLdF3nRyntiFPpsT7iuVwKHydF3WBMDayE+PuKpSdc1faZj8S+dUVKB0X6TG274b+iRy3sKFoew4Nl6lojJ4HKNUHCJ5YMI6RCKKmlZDC6dzJr2cQ/TblcrPdHPV09K6nqXUszI2lrmC48kaEHcL0Eue0+i9VXHG+plwyQTwRFzmMkDusNj2sziBre9u5fP+nVb8JxkvMEkLmGzmSWve/cSF9M6E/CB0jIrZWSyfBXdpjcoOvJfLOmw/HEvDtH3lQG8MqGTQgDQpt4XO4Tdr9CujaSWi6AD2cUB7U48Jd4QLOFhsoY0AO8UR4UNb2T4oLRhMxNQ429lMxhAeJqMAqxDVFtogynjRKyDUpxyWeO0gXcOwfOUAa2V3DsHxC81qCzRoisGqq0c0VrdUBGNuEVrbKsY0RAgWrdGLnaw5bE7By6Ou8krnqtuZhHeg0+jnSn+g5WzspDMWOvrJl+xdDiv4UBidG+mkwoxBxJzNnvv6FkYf0XFZRwymQNEsYcdFoM6DUtw6Wqc4cWtbZBxlfVx1TrtDm67FfQ/wAFoBwfHCNfkxsfSvn+NUTKTEaiGLSOO1r94C+g/gsH4nxgc6Q+8oOVm/JaIcA0j2pjpKbtov8AyUf2pef8lo/A+9OY0zrH4eOBpIr+1ApK74PQfWygekrGdo0laOKyfNx/6iPckXgOAt4lBNCyzieQWwG/EX71n0jLMB4uK1CPk/pQMYBpitN5x9xW7M++NYZ3PZ/EsDBf+8oPOPuK1ppPxtQHk9nvQfUi/NTAfUSrIh1RzcF6J94WDmAE06MNYd91ocZ1hs4Okk3RDKUFkYDNea0HRnLoLhDbDdlyCtCYlss+WIE3KXliFtOK0nxkAi2qVexY5W0ZkkO+myUlhvwWtIxLyxhRqaMWWHXZJywm3ctqWO+4Sk0emymJV0NYFFsuxwtuWojPK/uK5rBI7ALp6bsOaVOPux7TaPxLg8PJGEdK+6iI/wCZDw4HqKc/oW+4JuhpJzgXSmVsEhY+mc1rgw2cQ43seKXoKmCipjJUUtRVNbE1rGU9rh1hYnuXoZcxtdFdOk5B/wAoV8o6am+MSkcT9q+nYMTU9JgaKtfTsdARnEAziwNx2tF8x6Zs6vFZB1plsbZi0C/qQLYSLkLoYx2QsHCBchdCwdhBVw00S7xcpp3K6C4aoFXtUNHZPiiyN1VGjS3egIwdkI8fehs8kI7BogYjGiOBoEKJHbsgyDsl3jUplyA7coAOHZPiFIGi87yCO8KwGiCzBoitGqiMaIrW6oLNCIFUcERoQDlhEosVl11C2KPN3rcaEljA+THxQbeBuP8ARdGBsIwtYSAEX5LCwSUNw6mH6ILS6wWHa1KD5/0jGbEq5w2sz7F2H4NKmCnwrEhNPDG6SmIYHyNaXanYE6rksdF6+ttxY37F0HQqjwh1PO7EoKR14bjrgNTfhfigxqgj4LR25H3rSrWZhQSX0+BsHtI+xZdXC7rBHBGSxriGNYL6X4LWp6ecxxNq7xZQ1l5BYM14+tBy2Iz562Sx0aco9CNSMzQlx3cbBMdJMKoMMcx1FizK/P5WWMsLT6dwgUk7XGNjAS1oQNMYGytaOCecPirAJWFpdJchaNNI6nnjna1rnRODw1wu1xHAjiEFMJBbiUIcCNT7itCZ340ovPb70pDilfi2OfDMTDRO9+uRgaNG22CNKfxtQ2+m3+JB9GilOSAA6aD2hdDI0EZVyEUvagH12+9dffXULQ4ydJhs8PH+pUvoAQvCwjPNTYHxCprlyrR+TZ0Bkbe5ScjRronXk5SlnhYrzqtEEpGW0S0jE88IEje5USzpI0pKxacjErIwEqUHsIZZrVvjsx5uSxsKZZoWzLpTPPJqnF3I9l9svjPSo4jLdtM5ppml2YHcFztV0VIHMpmMzdsMaCRzsFn1wDqSp8R703HJleRfYD3L0cuU53pBUY1h8kEtLXzhwZlfLHZmvo7lytRLUTEPqZXyOcb3eblfTJmslGV4DmkahcX0nooqaen6gGz81wfEIlTCBsuhaLNHJYeFQvaRmC3WA5AEFHBDeEY8kJ400QAeLlVaND4ojwqt8k+KAsY7ARWocfkozNUDESOEGMaaIzQgyDsgPHaKYKA7UnRAIi7fSFYC4XnDs6c15nBAWNHACC1FZzQEaiNGqG0IjUFwk8X/ACUp0WSOL/krkBMPkIoYMuvxYTEczw9hO3FZtE+1FDqR2AmYJDcdr0IMXFml+IVLBqSxtvYnIxTx4cwtm+VCUMMR4tt5Q8EKpZmxGWXhlaFn11a2CW0TGukGhceHcg3aarLSGyNaW/SDbOb4FOVMrpIjHI8yNcOOod4rn8Oq/hL2RyNyPdqLbELpsJpm1sUsbDd8JuO9h4+g+9BzNTh8M8t3MEJG4iGh79SiUlLEw2yWeON9101Tg723OU6AnbggvwZ/VZ2akatKDIyuiJ00VhKSLFPtgEsd7G44FJPp3NcbAoL0RvWRnY3PuRpHfjKjP12/xIVKxzahjiCBr7lDn3r6Q/pB70HcU8vxtP8ArW+8LuiRx5r5zTyfKqUfpG+8L6Kdyudx0/qra4bpKHHkh6i/erEG2ii9h4Ln6trQGTVCeNEdw1Qnbd6xyks8ILmppwQXhQkpIN0rKxPPal5GhEHcMGgWnVG1HL3MKz8PFgE9WH5FN5hV8O+PaL7ZfLqjWlqB3j3qsj7TvF9P5KT2qeo8R71n1k1qp4B2P2L0bltITC4sblc30ncHVVJY/Sv6wnmTm+hWTjb89TS+J+xBtUUY6kG3BNWQaH5hqMd0FHDRCdyRSTYoTkAX/aobqD4qz91VuoPigKwdkIrdlRvzYRGIGoR2QigKsI0CMBogwydCUF3NGdsUF3JBBHY9KgbqXaNPiF5uqAjdkRiG3REagK3dFbsgtJ5qJpxDGXHU8Agba1zh2QT6EridLUSQFscL3HkArdHq2N0earMrxJMW/F/mHgTodFrRVEUji6CTrGXtmtxG49aDBp6CrFLE11PI0hguC3YokOHVQkBMEtueUrow9u6xp+llPC2WjbTGSqcZInl5IDWnyS23Hc3Qc7iFR1Mb33u4aN8VzhJJJOpO60cWlu5kY2AzFZ9kD9U0sp6GRhsSwnTmCuw6GVzG4tRSSG0UzhFIOQdofbYrl54z8Eom8Wxu96dw4mNtm6HcEcCg/QB6Nxh2rQbcUpTdHI2Pnp7aRuGW4vdh1H2j0LpcCqxiODUNbuZ4GPNvpW19t1yWJdNRD0mioKZsDzK0ND2PzEN1NnDg4OB9BQc70jwI4VizMrfiakFzdNnDce4pg9EHTwCVpHaFwtXGauathvVATiI542kWsfFcq3ppi0GJVVKHsZBFEwsjLAcvPVAPF+j8uH08ksjNGNJuuRv8upP1g94XV4j0rqsToZ6apEdnsIuG2XHtPyykP6Ue9B1cD/llNr/aN94X047nxXyumeHV1Nb/ABW+8L6mdz4rmcf1q2+G6S8VRSeKque2kO0KG4DdEcbqjttFCQnhBeEd2yC5VC7xogPCZegvGuyByhGgTVcfkMx+oUvR7BFxE2w6fzCr4t8e1b7ZfL4nXhqh3j3rHxEn4bLbgfsC1Kd3xVT6PesbEnkV03LMvRy5aGPym500SGJOz1NOe8/YmmuDwbnXgka0/KKfxKDqKMfEtRHIdH8y3wRHWQVJsPFCdvoiFCcUA3qGDRysbFQ387kgK3yFePdU/MCvEg0ItgigIUWyMCgwHbXQjrdEcdEJx0KCHHsFWYOSr/ZleaUBQrtKG06ogQXBS9YMzHHuRwh1HzbieSDEojT9szVbqd2cjskjM1dDR4phVNCyNlVE1rRYAX0WFQU8c8UofwlNtO5MjDoRw9iDdOO4YRpWR+1c7XGlmxN1RSzNkBbrl4HZMjDIHDh6kvUU8dK5uTiOSDErXZ6l577BRTR9ZOxvC9yosXPJ9Kcw2O73PPAWQPTgdXT24Nd70CGpyYjFCPJIs7xOyPVvEdPG92zQ5YcUrjVMlJ1zgn1oP0r+DLEmnodE2V3appXx+i+Ye9fG+lra7AOldZW0crS3rXPheTmc0HXUHxXTdE8Skhwuspo8xvK12neP5JLG8Jfiry+QPBII1G6DlndPOkBBDqtv7pv3JejxOqq6qeaokDpXNAvlA4ozujZdRRTNZKHOYDtoVWhwqWOaoGV1mkAHxF0DNHNI+rZG86En3KRpW0g/SD3r1JEY66K/M+5Q/StpD+kQbENaymqY5pAXMieHuANrgG6+ldHuleCdJKg0tFI+mqyC5kczwQ/uBHFfKKa0ldCx4u0ytBB2IuFsdLaKlwX8IFJ/RkLKZksbXuZGLNBu4Gw4XWDJWl7RS0MlZtWNYl9TuCNCouuf6EVctZ0eilmeXPEkjbnkHGy3rriZK/G018OhSflWJeNlQkcVJO5VCVRZQlDfrdXcEN2iqkIoT9kVxQnIHaXQK+JH8XVHmFDpvJCnFD+LKjzCr4d8e1b7ZfKqV3xdR4j3lZVf2q2YfWWhRm7KjvcPtSVU4CplPEuK9I5RcMsdOSSq9ain8SuowGjwipiqn4vXvp3tZ8RGwC8jteJ4BctVlvwyIMcHNDjY8xdB1FJ8y3wRD3odJ8y3wRCgqdUNw4K5VCdd0ATupaey5Q/mvR6tKA35g0Vo91UnshWj0KDQi2CLdBi2CKEGA46XQnndEd5KE9BIPxZXmKB5BClqAgOmiuChgqwQFGu6rUD4o+CkFRMfiiO5Bl4Z5M1v8Q+5O5iCNVn4ebNm/WlNZ72QONcbErNxJxc+3JhTRkLGE9yzPhBrMznQiNzRlsCdUCTWeV4JygytY+9xqFAh0d4BXjiLW6A666BBfFaaWXDWzwkOhY+z9dQbXtZY1NCZJAOG5XYdHKcVdTJh8zDlq4jkNtnt1aR7R6VmfAW0sj2C9r7EWLTyQdn+Dwxy4jUxSuyh0IcO+x/mvo4pMPLSXSgkBfH+jFQ6nxG7DlzRlt/UuvlqnZezVMJttYj7EG/h9RQR4I2EtYXROkYCRrYOdZcSHwtxGqYbAPijcPEXBWlhGHVeJNnFFU0sjuse7J17Q4C/LxQavohi0dT17vg+XJlJFQ3TW44oOaqWMZiMeTa/2LOm0qqb9YtavoZaWsYJC1x+o8OB8CFn19NLT1tCJg0dY4OFnh2h8EBKE/L4D+lb/EFvfhCN+neHn9C3+Jyx6ebDicPNO6pNW+drZGvawMHaHkkG59IWv+EC/wDXrD9/mm+9ywW71fUskbJdL+Dz/ZqP9fL/ABFdISuZ/B4b9GWD/eJf4l0pXF4ju29t7FshBKqVJKqSsLIglCerFDcdSUSo4obld2gQidUQcp9gvYsbYXU/qyogOgKri7rYVVfqyrYe5HtF9svk9K6zJ9fzh9qRrnWqZLfSKapnfF1HnD3pCucfhEtvpFelcpSXJK0NkaHDvStQAKqnA0GuiJ1vcgzOzVMHpQdVS/NN8EU7INL803wRHHRBUlUcFcqjigG7UFQwdkqDurMHZKC52CtGdVV2ytGdUGhEdAjXS8OyNwQYD9AguOqLIUG+pQWB7LlYd2ioPJKs3Tigu3RXBQ2nmrjmgI0qJj8W7TgvBVlPxZ8EGPRn539YUyXcNklTGxl/WFHDkDDzaNKQvGfLbyja/JGJ7CVgI6z/AFoDT9iUiztANQt3CulctDE10FLSMfHGYi8RC8ne7mdAlpaF8lcWNje9xia4Bo7yFm4tQOglayVjmFwB5XQPM6T1NW+nnkZHHPFI93WxjKXZjfYaaa7c1mVOLMe4uzPlkJuXHifFAkY2CnflFrDRZsOsgQdRhM7vi6i1jY6exak2IubE48hssOkd1dCDyb9qDLUvcLBBsUWPQUWJmowGKSngAAAmkzuJsc2vI3WhifSyqr6F0DqpsYda+U2O+y4FwOZ/DtFCcLAIOkwepMlZC0u7JmtvputTpHR1NNX0E8743Nk7LMjrmw2uOGh9i57CRklg7nXWhW1NTUVlGKmd0rWuDWB35o2AQMYfh8DDS1vwr48zNIhtr5Q1XQfhCf8A9uMPJP8AYt97lhisMtPg8Aq3TdS82pyy3Va8DxutTpzJK/pvRGeIREQts3Nm0u5Ybd6vqV42S6r8Hn+zjf18v8S6a64zoLPVx9Hw2CGN7BUSWLnkHfwXQGoxH/LU/wC+P3Li8RH/AGt7b+KfxDQO6qSs81OIcaan/en7lV1TiHCmgt3yn7lh0ZNT5OiG4pI1GIH+7QfvT9yEajEP8vB+9P3JojU+5BcdUm6or9vg8P70/cqGor/8tB+9P3JonVswHRUxlwGE1Ov9mVFO45RmtmtrZKdI4pJsLe6KYx9Vdzm5Q7rBbbXbxCtgiJy118q32y+X05tHUecPeka13yiUH6RTNNITHUX4OCRrn/K5R9Yr0jllyTdVOtTCpcoH5TCg62n0hb4KTsqwH4pvgrHZBW6o7dePeovzQUfpspYdCodq4WUt2cgu7YKY91UnQKWHVBoRbBG4JeA9kI17oMAgnYXVC3LfOWt8Sk5a2ol5gd5t7AgHO7ypLeaLIH3VEETSXSHbg1DFdEf/AOpINa09/M6q7QEDfw6HmPWFdtfEBv7QlArhA0K+H6SiSvgLSM3uQAocBY6BAvSMdJ1rmNJHWcBfgmG08p2jef8ASUbo6+UOkjhle10stg0SFgNhxIWnW1csVS9lNVSFgtq2Vx4ajxGyDKdTy5fmpP2SlaeJwmcHtcNb6hbTa2r3+Ez/ALx33qpxKgmbGKl1VLXMle0te67cpGhF+N7oPplFgjG41RPyjLNRuHqLXD3lcd+EykjpKunaXAS3d2R9Hmu8jxOCDo7geJTPDQxjRI7ucwtPtaF8d6WYy7EcUqayUnM91o2H81vAIMaqd1rmU7Dq5wuTsjz4LPTQMm1NxdKSXEFNIT2rE39K7XCXDE8JfEdZKcC3ew7eo6ekIMBhtQC/FqULgALG905WWbG5o2uEgXNsUACLh5+sUu8XITbWkxXtuSlwLzNCDSodKmEfWCaqvyunI+mErSflMVvpI9QbVFP56A1G9vXQMytBa9pa7ibnVdL+ED/bWgI/wW/xOXPUr7yUsZii7EjRnDbOPa4m63+nzHf1uoNDfqQfa5YL96vqWSuyW/0ANuj9r/3iX3roy665noEfxCf/ADEvvXRZlxuI7tvbexbIWuqkqC7VVLtFgZHnO1VHGyhzkMlSPPN1XMocbKl9UQfhdsh4y78UVX6sqYTshY078UVXmJi7lfZbbL5RTnsTeI96QrfyyXzinYT2JfR70lWWNZKfrFemcozR4VX4lHM/D6OeoEDM0hjYTlHes4kMqYi7S261qHHMRwulmgw+pdFHMQXtBIDiNisdzi6pjLjckkkoOijxKBrAAb6c152Jwnh/zJZvkrxQH/pOHkfWqnE4eHvQSqlAY4lDy9qLHXwOjsdCTz+9JFQ5rS3tNDh3i6DUbPE4aPt4hFYQSCHNPgVitiYPJuzzTZXaJWnsygj6zfuQdNCCBqigrn4aqpjtaIHvY/7043FC350vb3SM09eyDBJVSV4qt0HidVIPNVC8gK06K4KE0ojSgIDZed5JsqgqXHslBnwVEcbpGTOe0ZszXM3BTkOI0UMYYwvsPq7rMlYS52nFCLNL2KDdGLU1tDJ+ws2WeOTE2TMzWJG4smKOAOp4zbcJavj6uVpGhCD6JT1prOgjqRjj1kLXgd2V2Yewr5jMJXPL5cxJ1LjxXYdFqo5Z4HHsus8DnwP2IUGEGslmo42udIx5a0AakcPYg5+qy/BqfJ5OU2utTovigoayKWRhkjF2SMBtmaRb7j6EjitJLQOFJO0tkhc5jmncJahuKkDgd0D9dIQwcy5XwnDziAMk8vwaDNk64xFzXO3yg7XtwulcQJLw0cAq0tbUsijonSvFKZhIWZjlvzsg3RhGEssx+LzPYNhFSHMfW5IyUuER1mSCqrH2bd3WQtBHqcvNq4Y7kTBp1Fw6xss10rH1rnRm7bWBQaTBSiqZ8HMx7WhkAHuVKg3npz9dBpj8oj8USb52A/XQNU7gyVsh1DXB3qN10+P9J8MxqRsmHYbK7FHjq2PL8xDfotAFtb6krmaQAzxtcLguAI5i6+pU9FSUZJpaaGD9WwBavEZ64ZidNZZcWOb/ANL9GsPfheDQU0xBm1fLbg5xuR9i0kMFTmsuLe02tNpb9Y0jRJKqSvX2sqkqEvEqhK8SqOdYboIcVS+q852qHexQPxFBxp1sIqvM+1XYUDGj+J6rzPtTF3K+0X2y+WwnsS+j3pKsNqqXzimoT2ZfR70pV/lUvnFelctQnRCJvURIl9EM/lEaDZaeyF5VaeyFYlB47Kh3UlVQQV4qHL35qCw2Cs0qg2VgdUDsfkhEBKDHsiBBju20VCrEqhQS07qdCqtUjvQWCuFQK4QWBVtwhqwQSI28QFSdjRE4gIl7qk/zTkFKWTLAwcgla52Z4KLCbRN8FSZuYaIGcMrOqqIXtaGhoyOsd+/3LposXnwLE4sVo2tcHNs9jxdrxsQfEe5cTA7LI9h46rdpqoVFMKeU304hAp0ixF2LV0+IPibE6omc8xs2btoEvhkWdxOg4AlNNa6inbJLSRVMbCezMCWG442IOiC+RrYi8NDSQTZugBQBqH3nftobepLvf2/AKrnITj7UHpDuiUo7QQE1TjW/cgdpT8pj85EqdJIPO+1Bpj8oj85Gqz8ZD532oHoW5KqP9YPevqjna3PNfLo/n4/Pb719NcQb+K5n+Q61bXDf1e+qgkKma6qXd65raELrKpcqF1yoLtwpFi5Uc71qpNlUu0Q1QSq31UOOlwqX1QPsdqPBAxo/iiq8xXY7UeCBjTvxRU+Z9qnF3K+0X2y+Yw+TJ6PelqnWplP1ijwnsyf9cUvUflEnnFejcwN2hQv7xGivQf7xGg2W+SF4qGHsr10Ekql1JPBVKCCdVBOi8VB2QWBVwdUMKzdwgdjPZARAhRkZVdpQY5OqqSvEqpQWB1Ug8lRu6uCgu0q/C6oDyUoLKwVFKC6HP82VcKlR80UAYD8S1ePFUh1ib6VbggRmJbO4jcarSgraduGywupmOqZXsdHOSbxAbgcNVm1Hzz/BQzO0Xa0njsgedI+TyiT4lL1MtrMB7yofUFpsAL23BVDESA9xJuLoBFxKhFqBEMnVb5e1rfVUex0brPFighouU3EOyUswJuEhpaXDMAbkc0BqfSZnijVR+Mh8/wC1HxLEaXEsVM9FQRUMRygQxXygganVL1mj4fO+1BpMPxrPPHvX0om1/FfMg7LIHWvlN/UV0Lumsf8AknfvP5LR4zDfJMfGGfBetddXVZlBK5J3TJnCid6ZP5KP65j/ACXo6z+S0/p5vDPz6eXWlw53UXI4rkT00/3G3/E/kqHpoeFF/wC5/JPp5fBz6eXXOchucuSf00J2ov8A3P5IbumTx/cm+l5T6eXwc6nl1xdzUZtVx56Zy8KJnoeVA6YyZh8jbYnbrCp+nm8I59HdB1iEDGXXwmpv9H7UrheJwYlB1tOdW6OYd2ouLu/FNR5v2rBSk1yxE+WS0xNJmHziPyJPR70vOfj5POKOzyZP+uKWn1nf4r0DnKk3Qv7xGiEWQj89Gg127KVRuwU3QeUeK8SqoPFQ46BeKh2wQS0q43CE3dXBQORnSxRdggMOgRAdEGQVUrxUXQS06q11Rm6ugu08CrAodlYFBcaqwVAVZBZUnPxRVgqT/NOQAg1jAVxqqU4uxHdG6O1xvqEGbUj49/gm8JNut/VPHuStT8+/wTOFf2vfG4e5AjKLSOHenYyCxjT9AJKb513imA7LJD3xgIF5WGORzTwK0XRifD4pAO2zsO+xUqoMwjlH52jvEfysnIYjHEW/myN9o/kgyg3WyMFeeLI6/NDQFp/yiPzkes8uLzvuS9P+UR+cExWntxecge3dY7E2Wz/QNERo2f8Ab/ksVpvK3zh713QhtYa67FBgswCjLbhstu9/8kGTBqJkha5khI/SLqYoC9ptHlGVKNid1oEjQQDr4IMin6P4fUNNmyhw4dZ/JDfgFJG/JJHIO/rF0lXTmnyvg7IPJVEbqgHrG5u48EHMOwShD8pY/wDbK8cDoALmN+n1yuqgoo3Oc17Qg1FGWBwLA6PYH6KDmv6FoDq2FxHH4w6KkWEUBkaHQPtfWzyt1sDIpAQCDxB4o81CyVokhGV+/ig45jKrBa/rYD2QdOT28iurkxKHEcDnkiNnBgD2E6tKXlpWTtdFOz+RWJNTS0M7m6hrhY8nBYcmCt5i39heuSaxoyG7SeP2qHQmSZ9ua38H6NOxTB6mtgxKibJHqad8lnjW2t9ufFZlFXyYXW/CYbdZG+7XZQ63fY6FZlDEfR6ofhxrOzkzFhbm7TT3jgsGpj6qrYw7hdbR4ritNjVXVjEstY7tPkBEhJ79wuYxPEazFMRFRXTmaW57RaBpfbQIGWnQLxKq06Kb7XKDxKrcqSVW9kE3UHZeJUO2CD11ZqHdWadkDsZ0CuEKI6IgQZF1C8ougs3dWHiqN3CsgsCrgqnBS1BbirAqiuCgsqTkBhzGw4lWul613xJF+IQM01K99m0rmyi+liLn0JjE6TEi8SVEPUtDQAC0MFllYd843xW10gN5HeaPcg5+fJmJLgXHkbpnBwXPm5CMlZ7t1pYU4xw1MjGtOVnazOtYHlzQITfOu8VefTqj9QKk1jK7Kbi+9rK0/kxeYEGtS2np5GcS0SN8Rv7CfUnoos9G6wu5naHoWRhc/Uvje7UMdcjmOK6jC4bVD4QbjYHny9iDCqo80Vxw1Czdl0NXTdRPLAeB08DssOoj6uUjvQep/wAoj85GrfLi8UCD59nnI1ae1H5yB5vzrfOHvX0BzHtaDc5gb2BXz9nzzPOHvX1uipG1FOSdHXIFkCNGQ+Eaa80GeBxkHG+i030Ip42EG93W22SlRTG7zewBUCWwmaADiNCDwKGwMY4ZnBp5EJ3DYsj8hNw8aehGqIBDKSRdrhexQZryDK1zLZ2mxaPzgruexocXA5dnAjZHia0F7dNOamSISDPl1A1HNBj1BiYcj782usrjRoLfYm6uhdLEMtiD5DuSCynfD8VJpyP/AFwUgclOJWh+/esnHYGDDJHEXcwjKeXNbwiew6HfQhZfSNmXCZnG4IIv36qB87aT8ArbG2jfepjbnjb4D3KG/kFb4N96LSWyjwCkFw28UtSzq2OHV3AI71kSvvV3ytaATYN4Lao/yip/V6etYVTpUO84oNJhBaFKDTuuzVFO6DxUG1l4qPFB4rztlBUOOgQRdWbuqKWHtIHotkQIERsEUHRBkqqlxVboLMPaCJuhN8oIgQSrBUUhBdWG1lQFXBQTdKVbrtPimXHRJzglpQGw0DrG3Ld97hauPSRGV2WRhFuDgVjUIjLx1gae4rRxs0bHj4N1LQWjSMDe2qDEdvonsPPySt/Vj3pSPIJGula50V+0GmxI8U5h+tLXFugEWl/FAg7yj4ok+0XmD7VSVoZKQDcc1efaLzB9qAlMbFo56LscHlzRUtR+c13Uv8W2sfUR6lxTTZoIXRYBNm6+AutnYJWec3f2E+pBv9IqYF8NU0WDjkfb1j7VzGJQaZwNl2D71mFmI9p2XQ942XPyx9bFtuPUg5+EfHM84Itb5UfipMZjqGtO+ZVrjqzxQPx/PMH1x719fppXQNc0Rg9rQ34L5BH8+wc3j3r6vGXDMHTHMeSByaoMkIa6PLYg31+0KJYTqRbUWSLXFzgHTPd4kpl1TaEaajU6qBRjXwlrxqWm4WtUxtnpw5u4GYEcli/ChY6HmE3RYpGyIRua4200tspC80LmASMcLtPaHcrwkgAkjK7exuvOqmtDrsJadPBDdK2OPO1undwPNAxE4RuLP7N2oB9qmohbLFl3c3yTxSArg5/zem+/FM/0gxoa7IdBa32IE2SEExyNN9gs/pQQcEmDt8zdeYutWrc2p+OjbldxF1j9JHh+Byjjmafag+fMqQzB6uEMeS9wubAga+sbKaGYUskMr42SBhBMcgOV9uBtwQ6fWkqhzy+9WIbrm243QN07hJW1bw1jA8E5Y/Jbc7DuC5+r/KH+cfet+SaXDKmYV1OHySRtsSbZbgEHTussKrm62QcGgkgcrm6BmmPZRigUx7KMgrde3XjsoQSoOy8odsEEKWbqpUt3QORnREugx7Il0GS4qLrzlABJsBqgvEC54A3V+sYNM7fWl3yW7LDfmef8kI7lA6JGfTb61PWR/Tb60gvINASx/Tb61YSxD+0as5TbRBoOmit841LzPYWOAcCUvqoKA9CLyuB+gUXFmgVAIAF2jQeAQqH513mFHxf55h+oPcgVPzI8ENsj2Nc1riA4WcAd1brBkDSNF6V8bgOrjyW3Oa90Hpnh8gLeQHsUzeTH5gQwCdl7xQXb5IT+GzugljlbqY3A259yQBR6Y2fbmg+n4PGyRj2xuDmOAfGfqkaJOrwwQVDmu+blGZh7+IXP4fj+JUlGymp5msYy4a7q2l4BN7ZiL2SOK4jW1TXGpqppLEWzO232QGxiF0dc0ufn1Gt1mVu7PFChJM7LkntBErd2ecg0Y/nmeePevpzpCJLnSxXzGDWojHN496+3HAKMn8prPRRlBzwJAvyN0TOC0A7Fb46PUR/t6/0UquOjtHYAy4hYf7sEHK3ItfhoqMJjltrY6LrT0covp4i4d0AUf1coHDtNxL0RtCDmXyWIO4O69HJlOQ7H3LpX4Dh7bXZiZHeGKDgeG2HYxHTzEHKSMyOu3Vp58FaJ5N2uF2ldV/Q1ERbqq4/6o/vQzgtAPKpa794xBzQLo3XadEn0iynCJiBbMRp33XZDCaEbUda7/jMSmLYHBU4bUQU9BVNke3sF07LB3C/cg+K0o+TVF+Q96s4dorVxTo3iWDUrjWRMaX6jK8OuL6+q4WRNJlzDc3QL1AzaZiQNrpKcAPaNtFvUcOFy4VVS1dXLHWggU8LWXa7xKwav5wDkEDMMsTG9qQX9Kv18P+IPUVmqUD5ni/xPYVBqIfp/8pSKkjVA98Jh+kf2UaWP4mOVjw9rm3Nvze4rJ1TIlfEW2vbKA4HigO46LzXC4UAtlbmj4bjiF5o1CB1nkhXuhx7K3ggzLEmwFzyVJX5QWMN/pOHHu8FaZ4YCxjgXfnOG3gEOGJ80gYwXJQTSwmaUN2bftHkFp1ENEx5bHC54H5xNvcoEQgiysB0Opt5RQsjnOuTYHgg8GUx/u7bcy4r3yO9uob6HlWETXixubepSymaSMuveghjaZ47NM025koggiOopB3b6ozGhrQNmjkvPkI2Nid+4IKCBjiA2kjA8NUvVQt6shsTGHuanw8ZRd1kpUvaXZQN0CUMMkMouNHMNiNkbE4numjAF7sbqDfgEzHmbq24HcprpSQANG22KDLdTtFrOPehvjLRe9wmDe+uig2BPEIC4ZVvopesiDXNPlAi61KnCYMTh+E4VZsn58G2vdy9ywiMjrsWhQ1UkMjZqZ2SVu4vuEGbJE+J7mSMLXtNiCLEJvBxSvxKnGIF4pesHWmM9rLxsulPwHpDDknAgrWjsvHH7x3LnK7DqnDJwKhnZPkvbq13gUD0rYBVTto3ufTtkIjc7ctvpdJ1jwbtBvctsR6VWOsiigezI5xdtwslZKiSUkyHM427TtwBwQMQtAe3ndTW7s8UKnkc6Zl7WzBFrj5Hig0IiRMzh2hr6V9eOI4hcAYrUWO1gvj7D8czzh719QhAzXvrfmg0/huJWJ/pWo9KE/EK8E3xCpNt7BB60EgDwXi8CXY6ix8UBRW17jlGJVKXfiVVmLHV9UXA20NvtRYnR2s8WOyXxCFgcyRthfc96C0tZVNALsQqrHk5CGISuv8sqtBr21dmWaMsLg4gXCTEbY3l/a0OoHJA0yeR7rGsrBf8ASKS9+fL8LrCTteVKMeMxbc3B7J5pgx5g1zXab2KCHSkOyuqaz98V6Q5HX66od3OmKiQh7cwsS3e3JDkmcyElrQSBp3IAzijrmGnq4XOF9CZNWnuXJ4h0bnjlkkZKx7XOJAaCt81LzJYtbc6229CYFW4NItqef2oOBmoHxg3eR/pSslE0OzlwOlrErvX1MLnGOphjkH0mixSL8NparNoGnv5IOViETRYQQk8MwRY5oQSDSU5HG7E/VYC+Fzsj7jfuskZMOnA7DAe9qCzpY22+SwtB2OQFeE7Do2ngufqBAa2WMlkoIB7tlTWN2oKBqKqyStPUwtAP+GEvisXwlzqiLV27wPeixOgkcL9l30joPSofIwNsxwLhxGiDGie6Nwc02IWhC5s+rLB/FvPwVaml60GSJtn7lvPvCTY4tdcXBGyDWbspvYXUUs7KgZH2bNwPB381dzS0ua4EEaWKDEYx0jg1ou4mwC2qSFlIyxAc87kce7wQ6Wn+CszuDTK4fs9yvmcblxyjgg9O+981kNgc7a1uJKgm51vZGZZouduAQFZE3LY7le7LQA0DfXvVMxtcm54kqWkj4wi1tACguQGsJOwQGNMjyTtuVEsrnG19uCkPexosAOSCzg7VxCG2K4LnCxO3gidbK7svdcu7lZri0aggbm9kAyMpAHDdUns42PsRc7Q25Fz4r2YP3FrIEJIzfTbc6bIBbqtEsvcjjzQZYCO0GnLte2iBVrb6cyoIyuzM3BRHRkHQEW1UZDa+qBmnqM5GuSUbELoaHFYquI0eKsa5rtLuG/8APvXLime4OcNCESGa9mTGxGx5INDG+jk1EDUUhM9LvcauZ48x3rDiYZJWRgtBcQAXGwHieC6rCsYko3NinBkgOx5IuL9HYa6M1mEZQ46uhGzvDke5By0TMlSG3a7K+12m4OvBFrd2+KpGx0cwa9pa5rrEEWIKtVa5fFA60kyt84e9fTo3kElxAHKy+YN8tviF9OzAAuG9tigu6Vo5hFiIIJGwPFUkc0G+W/CwC9Cc1xoLhBciznWB5r0zDLSvaLkt1HoViQw+zVRTyjMcxGuhQIU0hbKHHYb+CPVsc1+cAFvFKOHVVDmnQA28QnmuL2AE5gRYoEpiRlebb2OiPTyA9g6h2o14oUwDA5rzYEWufYg077Da9uIQNizJNSLHmEOsDWxnIfBXlbnizM0+woEhdLCWkNzBBnFwewm7cw35qJWiRgnhJuNHBClYGFxa2w4f9cESic6QOMbQ9zdCHOAJHJArXscYxKxliB2vvS1LUZQOsc0u4Aha7TYmN7Q021yEElY1bR9S/rGxkxk7A2IQbLZqeakbEI3dduH9Zp6rIDqdrPjaa92ntMck6OZjmjgL+kFOfCDFLmAuNnAcUEVVLFURhzWjXuWa6jY/syNGbg7n3LbL7hrmFpjfy4JaohaXOzHfYgIMOfDGbsuHX9qH8ADhZzrO59/ethov8XJodg7mhSR5Cb7cb8UGSKGRhs11iDsg1mGulaZYmjrB5TG8e8d62HDQa3bwdxHcojcM30HDjzQcjYtNitOlq2zNENSQHDRkp4dx7lo4nhrKwOmpm2qB5TB+f3jv9651wLTY6EINR1nEk2CC92c2bo0KHvaARqR71EQL3WFuaAjWj0ImxF7HkAoA5C4HtK9fKMztTwQWy53W431XpO47e0r2bKMoNnH2LxsRbdANjOJ34qzm2Aad1cdjUkd6HK/Nz1QVB4knkLcF4FpcA7MRueagdWPpEomXK0G1ygh3VFwyxuPidFcOaQRlseAAVcri3V1xe1rqwDc9ydtdEFzG0kg/m7iyvHEDYPLsoFyFDLdkfSI0R2Xfm+LcMxsEAZaeNzT1YJubC+hsoMMbXADZOtiPWBhY4BoJuqywA5hlN2iyDKlcBmLbanZLTtz2c0dpabqAuuWXB8UtLh0zHC1jcX1QKQVGQZH6tPsWvh2IzUMgkideM7jgfFZ0dA8yfG9kDXROSUnUt6yC7m8WlB0k1Dh/SFraiN3U1ItdzdT4EcVafobSyUmSGWQT3B61+otxAaFzVFUvppBJTuII3auzwXF46tgaTlePKaUAabolRNsZZJpSHAHUNHsWu+7S5tyLGybgt2sx2cCoe0EvIYDruUAJQS1jgeRNkWNoBAdfQ6oht8H22+xVkAIzi9yAgu0iRpAzaOshStDHgjiFI+JkdYEhwBHiqPJeASLEOugVxBtnskI30NuarDLI/OctwLEJqXLIC13PTxXosrSCfJd3IByZy8kEC9tHKwpw/hqRcW58UdzbsaNjq37kNhc24Ojgbi6CosGi2nA9xQHyOa/Rx70w4BziRq149SUnBfH9caEfagWrYWvzW2cL6Lm6umDZbuNnciF1DRnjIsQeHjxCzK2GNwzvaLt2JvdAjBA5zTdwEkQuWjfLwKs95Is4kg6OBKpSkQTZg03ccrkw+MMlIcBlI37kCwYYe21pLb6nuTGbONTpa9xvZWgDLmN97HyTyS07pKaQs0AvcWCBqGV0JtuwnXkO/wAE5bOMtgDwvxWbHLmFnOuEaGZkbg2d1ozo1xPsugmWDO3KTYjyTy7kG7gerkHaA0vxTMmrSdy3u3CHI1kgFjf6LuXcgUkDoXZrXad7qHtD23bax2PI8ijEEOyvbv7UA2hfdtnMcglr3NIBNnDbkUDE8Ojr254GZKsaluwk/n70wQxzdNW8DyKCXObI1j75joHX0KD/2Q==',
    c003: 'data:image/jpeg;base64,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',
    c004: 'data:image/jpeg;base64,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',
  };
  // All cases in one list: demo, past cases, this week, the next case.
  function caseItems() {
    const a = [];
    const short = (t) => new Date(t).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
    if (S.demo) a.push({ id: 'demo', title: S.demo.title, sub: 'Demo · free', x: S.demo });
    (S.past || []).forEach((p) => a.push({ id: p.id, no: p.no, title: p.title, sub: p.unlocked ? (p.unlockedAt ? 'Purchased, ' + short(p.unlockedAt) : 'Purchased') : `Past · ${cr(S.unlockXanax || 3)}`, lock: !p.unlocked, x: p }));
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
    return `<div class="tmh-story"><details class="tmh-old"${storyOpen ? ' open' : ''}><summary>Previous story (${p.length - 1})</summary>${p.slice(0, -1).map(par).join('')}</details>${par(p[p.length - 1])}</div>`;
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
  const creditLine = () => `<div class="mut tmh-cred"><div>Purchase credits with Xanax. 1 Xanax = 1 credit.</div><div>Xanax sent to ${who()} with the message <b>"${COPY_TEXT}"</b> counts as a credit purchase. Xanax sent without the message counts as a donation and is greatly appreciated.</div><div class="tmh-copy"><button class="go" data-act="copy">Copy message</button>${copyMsg ? `<span class="ok">${copyMsg}</span>` : ''}</div></div>`;
  // What each hint gives (the same for all steps).
  const HINT_WHAT = ['A small push to the right idea', 'The Torn page where the answer is', 'The answer'];
  const cr = (n) => n + (n === 1 ? ' credit' : ' credits');
  const blackBox = (title, inner, right, cls) => `<div class="tmh-box ${cls || ''}"><div class="title-black top-round tmh-tb"><span>${title}</span>${right ? `<span class="tmh-tbr">${right}</span>` : ''}</div><div class="cont bottom-round cont-gray tmh-in">${inner}</div></div>`;
  // Hints: one row for each hint, as the rows of the Missions rewards list.
  function hintRow(c) {
    const h = hintState(c);
    const rows = [1, 2, 3].map((t) => {
      let end;
      if (t in h.got) end = `<span class="tmh-htx">${linked(h.got[t])}</span>`;
      else if (t === h.next) end = `<button class="go" data-act="buy"${(!h.free && h.bal < t) || busy ? ' disabled' : ''}>${h.free ? 'Open' : 'Buy'}</button>`;
      else end = '';
      const ico = t in h.got ? ICON.done : ICON.lock;
      return `<div class="tmh-hl${t in h.got || t === h.next ? '' : ' off'}"><span class="tmh-hi">${ico}</span><div class="tmh-hd"><div><b>Hint ${t}:</b> ${HINT_WHAT[t - 1]}</div><div class="mut">Costs: <span class="tmh-price">${h.free ? 'Free' : cr(t)}</span></div></div><span class="tmh-hend">${end}</span></div>`;
    }).join('');
    const bal = `<div class="tmh-hls"><div class="tmh-hl"><b>Balance</b><span class="tmh-price">${cr(h.bal)}</span><span class="tmh-hend"><button class="go" data-act="hist">${histOpen ? 'Hide history' : 'Transaction history'}</button></span></div></div>`;
    return blackBox('Hints', bal + (histOpen ? histList() : '') + creditLine() + `<div class="tmh-hls tmh-hrows">${rows}</div>`);
  }
  // The credit history, newest first, as the rows of the Torn event log (time in TCT, as Torn shows it).
  function histList() {
    const list = S.history || [];
    const tct = (ms) => {
      const d = new Date(ms);
      return `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}<br>${two(d.getUTCDate())}/${two(d.getUTCMonth() + 1)}/${two(d.getUTCFullYear() % 100)}`;
    };
    if (!list.length) return '<div class="tmh-hist mut">No transactions yet.</div>';
    return `<div class="tmh-hist">${list.map((x) => `<div class="tmh-ev"><p>${esc(x.text)}</p><time title="${esc(when(x.at))}">${tct(x.at)}</time></div>`).join('')}</div>`;
  }
  // All cases in one list (as the Missions list rows): icon, title, state, a 10-segment bar, steps solved.
  function caseList(items, onScreen, withCredits) {
    const row = (it) => {
      const x = it.x || {};
      const cur = it.id === onScreen;
      const go = !cur && !it.lock && it.id !== null;
      return `<div class="tmh-cl${cur ? ' cur' : ''}${it.lock ? ' off' : ''}"${go ? ` data-act="play" data-v="${esc(it.id)}"` : ''}><span class="tmh-ci"${PICS[x.id || it.pic] ? ` data-act="zoom" data-v="${esc(x.id || it.pic)}" style="background-image:url(${PICS[x.id || it.pic]})"` : ''}>${PICS[x.id || it.pic] ? (it.lock ? `<i>${ICON.lock}</i>` : '') : it.lock ? ICON.lock : ICON.now}</span><div class="tmh-cn"><b>${esc(it.title)}</b><div class="tmh-cs">${esc(it.sub)}</div></div><div class="tmh-seg">${segs(x.step || 0, x.total || 10, cur && !x.doneAt ? x.step || 0 : -1)}</div>${it.lock && it.id ? `<span class="tmh-cc"><button class="go" data-act="unlock" data-v="${esc(it.id)}"${busy || (S.balance || 0) < (S.unlockXanax || 3) ? ' disabled' : ''}>Buy</button></span>` : `<span class="tmh-cc">${x.step || 0}/${x.total || 10}</span>`}</div>`;
    };
    const msg = caseMsg ? `<div style="margin-top:8px">${caseMsg}</div>` : '';
    return `<div class="tmh-lst">${items.map(row).join('')}</div>${msg}${withCredits ? `<div style="margin-top:18px">${creditLine()}</div>` : ''}`;
  }
  // Line icons: Dazzle Line Icons by Dazzle UI (CC BY 4.0), from SVG Repo (svgrepo.com).
  const svgI = (d) => `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
  const ICON = {
    done: svgI('M4 12.6111L8.92308 17.5L20 6.5'),
    now: svgI('M15.7955 15.8111L21 21M18 10.5C18 14.6421 14.6421 18 10.5 18C6.35786 18 3 14.6421 3 10.5C3 6.35786 6.35786 3 10.5 3C14.6421 3 18 6.35786 18 10.5Z'),
    medal: svgI('M15.9201 12.8959L19.2583 8.89003C19.533 8.5604 19.6704 8.39557 19.7681 8.21065C19.8548 8.0466 19.9183 7.87128 19.9567 7.68973C20 7.48508 20 7.27053 20 6.84144V6.2C20 5.07989 20 4.51984 19.782 4.09202C19.5903 3.71569 19.2843 3.40973 18.908 3.21799C18.4802 3 17.9201 3 16.8 3H7.2C6.0799 3 5.51984 3 5.09202 3.21799C4.71569 3.40973 4.40973 3.71569 4.21799 4.09202C4 4.51984 4 5.07989 4 6.2V6.84144C4 7.27053 4 7.48508 4.04328 7.68973C4.08168 7.87128 4.14515 8.0466 4.23188 8.21065C4.32964 8.39557 4.467 8.5604 4.74169 8.89003L8.07995 12.8959M13.4009 11.1989L19.3668 3.53988M10.5991 11.1989L4.6394 3.53414M6.55673 6H17.4505M17 16C17 18.7614 14.7614 21 12 21C9.23858 21 7 18.7614 7 16C7 13.2386 9.23858 11 12 11C14.7614 11 17 13.2386 17 16Z'),
    close: svgI('M6 6L18 18M18 6L6 18'),
    lock: svgI('M7 10.0288C7.47142 10 8.05259 10 8.8 10H15.2C15.9474 10 16.5286 10 17 10.0288M7 10.0288C6.41168 10.0647 5.99429 10.1455 5.63803 10.327C5.07354 10.6146 4.6146 11.0735 4.32698 11.638C4 12.2798 4 13.1198 4 14.8V16.2C4 17.8802 4 18.7202 4.32698 19.362C4.6146 19.9265 5.07354 20.3854 5.63803 20.673C6.27976 21 7.11984 21 8.8 21H15.2C16.8802 21 17.7202 21 18.362 20.673C18.9265 20.3854 19.3854 19.9265 19.673 19.362C20 18.7202 20 17.8802 20 16.2V14.8C20 13.1198 20 12.2798 19.673 11.638C19.3854 11.0735 18.9265 10.6146 18.362 10.327C18.0057 10.1455 17.5883 10.0647 17 10.0288M7 10.0288V8C7 5.23858 9.23858 3 12 3C14.7614 3 17 5.23858 17 8V10.0288'),
  };
  // Chapters (as the Missions step list): each chapter is one row, its steps are under it.
  // A solved step has a Read button: it shows the story part of that step.
  function chapterList(c) {
    // The shape (steps in each chapter) comes from the server. Older data: 5 chapters of equal size.
    const shape = c.shape && c.shape.length ? c.shape : Array.from({ length: 5 }, () => Math.max(1, Math.round(c.total / 5)));
    const n = shape.length;
    const first = shape.map((_, k) => shape.slice(0, k).reduce((a, b) => a + b, 0));
    const chs = c.chapters || [];
    const tale = c.tale || [];
    const curCh = c.doneAt ? n + 1 : c.current ? c.current.chapter : 1;
    let h = '';
    for (let k = 1; k <= n; k++) {
      const ch = chs[k - 1];
      const done = k < curCh;
      const now = k === curCh;
      const open = chOpen[k] !== undefined ? chOpen[k] : now;
      const per = shape[k - 1];
      const solved = Math.max(0, Math.min(per, c.step - first[k - 1]));
      h += `<div class="tmh-row ch${ch ? '' : ' off'}" data-act="ch" data-v="${k}"><span class="tmh-sq${done ? ' d' : now ? ' n' : ''}">${done ? ICON.done : now ? ICON.now : ICON.lock}</span><div class="tmh-rn"><b>${ch ? `Chapter ${k}: ${esc(ch.title)}` : 'Chapter ' + k}</b><div class="tmh-rs">${ch ? `${solved}/${per} steps` : 'Locked'}</div></div><span class="tmh-dot${done ? ' d' : now ? ' n' : ''}"></span></div>`;
      if (!open || !ch) continue;
      for (let s = 0; s < per; s++) {
        const i = first[k - 1] + s;
        const sub = ch.steps && ch.steps[s];
        const sd = i < c.step;
        const sn = i === c.step && !c.doneAt;
        if (!sub) {
          h += `<div class="tmh-row st off"><span class="tmh-sq">${ICON.lock}</span><div class="tmh-rn">Locked</div><span class="tmh-dot"></span></div>`;
          continue;
        }
        const t = tale[i + 1];
        h += `<div class="tmh-row st${sn ? ' now' : ''}"><span class="tmh-sq${sd ? ' d' : ' n'}">${sd ? ICON.done : ICON.now}</span><div class="tmh-rn"><b>${esc(sub)}</b>${sn ? '<div class="tmh-rs">Current step</div>' : ''}</div>${sd && t ? `<button class="go" data-act="read" data-v="${i}">${readOpen[i] ? 'Close' : 'Read'}</button>` : ''}<span class="tmh-dot${sd ? ' d' : sn ? ' n' : ''}"></span></div>`;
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
      // A refresh rebuilds the panel: keep the "Previous story" fold as the player left it.
      p.addEventListener('toggle', (e) => {
        if (e.target.classList && e.target.classList.contains('tmh-old')) storyOpen = e.target.open;
      }, true);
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
    p.innerHTML = `<div class="h"><span class="tmh-ico">${ICON.now}</span> <span>Mystery Hunt${S && S.player ? ' · ' + esc(S.player.name) : ''}</span><button class="x" data-act="close" title="Close">${ICON.close}</button></div><div class="b">${b}</div>${zoomBox()}`;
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
    if (what === 'hist') {
      histOpen = !histOpen;
      render();
      return;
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
      copyMsg = 'Message copied to clipboard';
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
