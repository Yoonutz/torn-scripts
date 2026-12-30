// ==UserScript==
// @name         Torn Minigame - Mystery Hunt
// @namespace    kamiren.torn-mystery-hunt
// @version      1.0.50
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
  const VER = (typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.version) || '1.0.50';
  const OWNER = 2805199;
  const KEY = 'tmh.key';
  const REFRESH = 30000;
  let state = null; // last /state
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
  let histOpen = false; // the Transaction history fold in the Balance row
  let copyMsg = ''; // the note after the Copy message button
  let caseMsg = ''; // the result of a past case purchase
  let zoom = ''; // id of the case picture shown larger
  let home = false; // the Home page (welcome) is on screen, not a case
  let keyNew = false; // the player saved a key in this page and the server did not answer yet
  let picked = false; // true after the first /state: then the page asks for the case on screen
  let devMsg = ''; // the result of the last developer action
  let rateStars = 0; // the stars that the player selected, before Send
  let rateText = ''; // the feedback text, kept when the panel is built again
  const rdOpen = new Set(); // Developer mode: the cases that the developer opened in the ratings list
  let rateMsg = ''; // the result of the last rating
  let caseQ = ''; // the Cases list: the search text
  let caseMenu = ''; // the open menu above the Cases list: filter, sort or rows
  const caseF = new Set(); // the selected filters of the Cases list
  const caseG = new Set(); // the years and months of the Cases list that the player opened (or closed, while a filter is on)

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
  const two = (n) => String(n).padStart(2, '0');
  const profileLink = (id, name) => `<a href="https://www.torn.com/profiles.php?XID=${id}" target="_blank" rel="noopener">${esc(name)}</a>`;
  const bad = (text) => `<span class="bad">${esc(text)}</span>`;
  const good = (text) => `<span class="ok">${esc(text)}</span>`;
  // An input box with its button (key, owner key, tester id).
  const inputRow = (id, max, placeholder, act, label) =>
    `<div class="row" style="margin-top:6px"><input id="${id}" maxlength="${max}" placeholder="${placeholder}" autocomplete="off"><button class="go" data-act="${act}"${busy ? ' disabled' : ''}>${label}</button></div>`;
  // Torn time (TCT = UTC): "Wed, Dec 23, 13:31 TCT" for the leaderboard, "13:31:06<br>23/12/26" for the event log.
  const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function tct(ms, log) {
    const d = new Date(ms);
    const hm = two(d.getUTCHours()) + ':' + two(d.getUTCMinutes());
    if (log) return `${hm}:${two(d.getUTCSeconds())}<br>${two(d.getUTCDate())}/${two(d.getUTCMonth() + 1)}/${two(d.getUTCFullYear() % 100)}`;
    return `${WEEKDAYS[d.getUTCDay()]}, ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${hm} TCT`;
  }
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
  const shortDate = (ms) => new Date(ms).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  const day = (ms) => shortDate(ms) + ', ' + when(ms);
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
#tmh.pg{position:static;width:auto;max-width:none;max-height:none;overflow:visible;box-shadow:none;z-index:auto;background:none;border:0;border-radius:0;color:inherit;font:inherit}
#tmh.pg .h{display:none}
#tmh.pg .b{padding:12px 14px}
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
#tmh-home+.tmh-devsw{margin-right:14px}
#tmh-home{float:right;font-size:12px;line-height:24px;color:#7fb0e6;text-decoration:none;cursor:pointer}
#tmh .devrow{display:flex;gap:6px;flex-wrap:wrap}
#tmh .tmh-lbw{border-radius:5px;overflow:hidden;background:#333;box-shadow:0 1px 3px rgba(0,0,0,.5);color:#ddd}
#tmh .tmh-lbh{background:linear-gradient(#555,#333);color:#fff;font-weight:bold;padding:0 10px;line-height:30px;border-bottom:1px solid #222}
#tmh .tmh-lbm{padding:0 10px;line-height:27px}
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
#tmh .h{display:flex;align-items:center;gap:6px;padding:8px 10px;background:#222;border-bottom:1px solid #444;font-weight:bold;color:#fff}
#tmh .h span{flex:1;min-width:0}
#tmh .x{background:none;border:0;color:#aaa;font-size:16px;cursor:pointer;padding:0 2px}
#tmh .b{padding:10px;font-weight:normal}
#tmh .cont-gray,#tmh .msg,#tmh .msg p,#tmh .tmh-lb td{font-weight:normal}
#tmh .sec{margin:0 0 10px}
#tmh .lab{color:#9a9a9a;font-size:11px;text-transform:uppercase;letter-spacing:.04em;margin-bottom:2px}
#tmh .note{background:rgba(0,0,0,.28);padding:7px 9px;border-radius:3px;color:#eee}
#tmh .tmh-par{display:block;margin:0 0 8px}
#tmh .tmh-par:last-child{margin-bottom:0}
#tmh .row{display:flex;gap:6px;flex-wrap:wrap}
#tmh textarea{width:100%;box-sizing:border-box;min-height:54px;resize:vertical;background:#1e1e1e;border:1px solid #555;color:#fff;padding:6px 7px;border-radius:3px;font:inherit;margin-top:6px}
#tmh .tmh-stars{display:flex;align-items:center;gap:2px;margin-top:6px}
#tmh .tmh-star{background:none;border:0;padding:2px;cursor:pointer;color:#888}
#tmh .tmh-star.on{color:#e8c547}
#tmh .tmh-star.on svg{fill:currentColor}
#tmh .tmh-star svg{width:18px;height:18px}
#tmh .tmh-avg{display:inline-flex;align-items:center;gap:3px;line-height:1;color:#e8c547;font-weight:bold;vertical-align:middle}
#tmh .tmh-avg svg{display:block;width:12px;height:12px;margin-top:-1px;fill:currentColor}
#tmh .tmh-rd+.tmh-rd{margin-top:8px}
#tmh .tmh-rd summary{cursor:pointer}
#tmh .tmh-rv{margin-top:4px;padding-left:8px;border-left:2px solid #444}
#tmh input{flex:1 1 150px;min-width:0;background:#1e1e1e;border:1px solid #555;color:#fff;padding:6px 7px;border-radius:3px;font:inherit}
#tmh button.go{background:#4b6f2a;border:1px solid #5f8a36;color:#fff;padding:6px 12px;border-radius:3px;cursor:pointer;font:inherit;font-weight:bold}
#tmh button.go:disabled{opacity:.5;cursor:default}
#tmh button.opt{background:#3a3a3a;border:1px solid #555;color:#eee;padding:6px 10px;border-radius:3px;cursor:pointer;font:inherit}
#tmh .card{background:#333;border:1px solid #444;border-radius:3px;padding:6px 8px;margin:4px 0}
#tmh .ok{color:#8fc45a}#tmh .bad{color:#e07b6b}#tmh .mut{color:#9a9a9a;font-size:12px}
#tmh a{color:#7fb0e6}
#tmh ol{margin:4px 0 0 18px;padding:0}
#tmh .tmh-box{margin-top:10px}
#tmh .tmh-tb{display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;padding-right:10px}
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
#tmh .tmh-hr{scroll-margin-top:60px;border:0;border-top:1px solid rgba(128,128,128,.35);margin:8px 0}
#tmh .tmh-lab2{font-weight:bold;margin-bottom:4px}
#tmh .tmh-hi1{display:block;font-size:18px;line-height:22px;margin-bottom:8px;color:#fff}
#tmh .tmh-in .tmh-home ol{list-style:decimal;margin:0 0 0 18px;padding:0}
#tmh .tmh-home li{margin:0 0 4px;line-height:1.4}
#tmh .tmh-in .tmh-go{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}
#tmh .tmh-kf{display:grid;grid-template-columns:90px 1fr;gap:10px;padding:6px 0;line-height:1.4;border-bottom:1px solid rgba(128,128,128,.25)}
#tmh .tmh-kf:last-child{border-bottom:0}
#tmh .tmh-seg{min-width:0}
#tmh .tmh-seg svg{display:block;overflow:visible}
#tmh .tmh-seg rect{fill:#3a3a3a;stroke:#111}
#tmh .tmh-seg rect.t{fill:#111}
#tmh .tmh-seg rect.d{fill:#8dc63f}
#tmh .tmh-price{color:#8dc63f;font-weight:bold}
#tmh .tmh-htx{font-style:italic}
#tmh .tmh-hl{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:5px 0;border-bottom:1px solid rgba(128,128,128,.25)}
#tmh .tmh-hls{margin-bottom:6px;display:grid;grid-auto-rows:1fr}
#tmh .tmh-hend{margin-left:auto;text-align:right}
#tmh .tmh-hrows{margin:10px 0 0;border-top:1px solid rgba(128,128,128,.25)}
#tmh .tmh-hrows .tmh-hl:last-child{border-bottom:0}
#tmh .tmh-hd{display:flex;flex-direction:column;gap:2px;min-width:0}
#tmh .tmh-hi{display:inline-flex;color:#bbb}
#tmh .tmh-hl.off .tmh-hd,#tmh .tmh-hl.off .tmh-hi{opacity:.55}
#tmh .tmh-cl{display:grid;grid-template-columns:32px minmax(0,190px) 1fr minmax(40px,auto);align-items:center;gap:4px 12px;padding:8px 10px;border-bottom:1px solid #222;cursor:pointer}
#tmh .tmh-cl:last-child{border-bottom:0}
#tmh .tmh-cl.cur{background:rgba(255,255,255,.05);cursor:default}
#tmh .tmh-cl.off{cursor:default;opacity:1}
#tmh .tmh-cl.off .tmh-seg{opacity:.45}
#tmh .tmh-cl.off[data-act]{cursor:pointer}
#tmh .tmh-in .tmh-fbar{display:flex;gap:6px}
#tmh .tmh-fbar input{box-sizing:border-box;height:34px;border-radius:5px;padding:0 10px}
#tmh .tmh-dds{display:flex;gap:6px;min-width:0}
#tmh .tmh-dd{width:auto}
#tmh .tmh-dd .dropdownList{width:max-content;min-width:100%}
#tmh .tmh-dd.end .dropdownList{left:auto;right:0}
#tmh .tmh-dd ul.multiselect{display:grid;grid-template-columns:1fr 1fr;max-height:none;max-width:calc(100vw - 60px)}
#tmh .tmh-dd .col{min-width:0}
#tmh .tmh-dd .checkbox-button__input{position:absolute;inset:0;margin:0;width:100%;height:100%;min-width:0;opacity:0;pointer-events:none}
#tmh .tmh-dd .col+.col{border-left:1px solid rgba(128,128,128,.35)}
#tmh .tmh-dd .grp{padding:6px 10px 4px;line-height:14px;font-weight:bold;opacity:.7}
#tmh .tmh-dd .n{opacity:.6;margin-left:auto;padding-left:14px}
#tmh .tmh-cnt{color:#9a9a9a;padding:8px 10px}
#tmh .tmh-ci{width:32px;height:32px;border-radius:50%;background:#3a3a3a;display:grid;place-items:center;font-size:13px;position:relative;cursor:zoom-in;background-size:cover;background-position:center;box-shadow:0 0 0 1px #000;color:#bbb}
#tmh .tmh-cl.off .tmh-ci{filter:brightness(.6)}
#tmh .tmh-ci i{position:absolute;right:-3px;bottom:-3px;width:14px;height:14px;border-radius:50%;background:#222;color:#bbb;display:grid;place-items:center;font-style:normal}
#tmh .tmh-ci i svg{width:10px;height:10px}
#tmh .tmh-ico{display:inline-flex;vertical-align:middle}
#tmh .tmh-copy{display:flex;align-items:center;gap:8px;margin-top:6px}
#tmh .tmh-copy .torn-btn{margin:0}
#tmh .tmh-copy .ok,#tmh .tmh-copy .bad,#tmh .tmh-copy .mut{line-height:1;margin:0}
#tmh .tmh-cc{display:flex;justify-content:flex-end;justify-self:end;text-align:right;color:#bbb}
#tmh .tmh-cc .torn-btn,#tmh .tmh-hend .torn-btn{margin:0}
#tmh .tmh-hist{margin:0 0 6px 12px;padding-left:10px;border-left:2px solid rgba(128,128,128,.35);max-height:240px;overflow-y:auto}
#tmh .tmh-ev{display:flex;align-items:center;gap:10px;padding:6px 0;border-bottom:1px solid rgba(128,128,128,.2)}
#tmh .tmh-ev:last-child{border-bottom:0}
#tmh .tmh-ev p{margin:0;flex:1;min-width:0}
#tmh .tmh-ev time{flex:none;text-align:right;font-size:11px;color:#999;line-height:1.3}
#tmh .tmh-cn b{color:#fff}
#tmh .tmh-cl.off .tmh-cn b{color:#999}
#tmh .tmh-cs{font-size:11px;color:#999;margin-top:2px}
#tmh .tmh-lst{margin:10px -10px -10px;border-radius:0 0 5px 5px;overflow:hidden}
#tmh .tmh-cnt+.tmh-lst{margin-top:0}
#tmh .tmh-sect{background:#222;color:#fff;font-weight:bold;line-height:14px;padding:7px 10px;border-top:1px solid #111}
#tmh .tmh-grp{display:flex;align-items:center;gap:8px;width:100%;box-sizing:border-box;margin:0;border:0;border-bottom:1px solid #222;font:inherit;font-weight:bold;line-height:14px;text-align:left;cursor:pointer}
#tmh .tmh-grp.y{background:#2f2f2f;color:#fff;padding:9px 12px}
#tmh .tmh-grp.m{background:#2b2b2b;color:#bbb;padding:8px 12px 8px 28px}
#tmh .tmh-grp::before{content:'';flex:none;width:5px;height:5px;border:solid #bbb;border-width:0 2px 2px 0;transform:rotate(-45deg)}
#tmh .tmh-grp[aria-expanded=true]::before{transform:rotate(45deg)}
#tmh .tmh-in .tmh-chs{display:grid;grid-template-columns:repeat(auto-fit,minmax(88px,1fr));gap:1px;margin:-10px -10px 10px;background:#222;border-bottom:1px solid #222}
#tmh .tmh-ch{display:flex;align-items:center;gap:6px;min-width:0;padding:6px 8px;border:0;border-bottom:2px solid transparent;background:#2b2b2b;color:#ddd;font:inherit;line-height:14px;text-align:left;cursor:pointer}
#tmh .tmh-ch:disabled{color:#888;cursor:default}
#tmh .tmh-ch svg{flex:none;color:#777}
#tmh .tmh-ch.d svg{color:#8dc63f}
#tmh .tmh-ch.n svg{color:#e8862a}
#tmh .tmh-cht{min-width:0}
#tmh .tmh-cht b{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#tmh .tmh-cht small{display:block;font-size:11px;color:#999}
#tmh .tmh-chh{display:block;margin:12px 0 4px;color:#fff;scroll-margin-top:60px}
#tmh .tmh-chh.hit{animation:tmh-hit 1.5s ease-out}
@keyframes tmh-hit{0%,40%{color:#e8c547}}
#tmh .tmh-cl,#tmh .tmh-ci,#tmh .tmh-cn,#tmh .tmh-seg rect{transition:background-color .2s ease,box-shadow .2s ease,transform .2s ease,filter .2s ease,fill .2s ease}
@media (hover:hover){
#tmh .tmh-ch:not(:disabled):hover,#tmh .tmh-grp:hover{background:#3a3a3a}
#tmh .tmh-cl:hover{background-color:rgba(255,255,255,.08);box-shadow:inset 3px 0 0 #e8c547}
#tmh .tmh-cl:hover .tmh-ci{transform:scale(1.15);box-shadow:0 0 0 1px #000,0 0 10px rgba(232,197,71,.45)}
#tmh .tmh-cl:hover .tmh-cn{transform:translateX(4px)}
#tmh .tmh-cl:hover .tmh-seg rect.d{fill:#a5dc55}
#tmh .tmh-cl.off:hover .tmh-ci{filter:brightness(1)}
}
/* Torn's dropdown, for a page that does not load its style. :where has no weight, thus Torn's own rules win. */
:where(#tmh .tmh-dd){position:relative;font-size:12px;color:#ddd}
:where(#tmh .tmh-dd .toggler){height:34px;padding:0 10px;background:#1e1e1e;border:1px solid #444;border-radius:5px;color:inherit;white-space:nowrap;cursor:pointer}
:where(#tmh .tmh-dd .dropdownList){display:none;position:absolute;top:100%;left:0;z-index:105;background:#222;border:1px solid #444}
:where(#tmh .tmh-dd.dropdown-opened .dropdownList){display:block}
:where(#tmh .tmh-dd ul){list-style:none;margin:0;padding:0;max-height:240px;overflow-y:auto}
:where(#tmh .tmh-dd .item){display:flex;align-items:center;height:32px;padding:0 10px;cursor:pointer}
:where(#tmh .tmh-dd .item.selected){background:#444}
:where(#tmh .tmh-dd .checkbox-button){display:flex;position:relative;margin-left:8px}
:where(#tmh .tmh-dd .checkbox-button__control){width:12px;height:12px;border:2px solid #888}
:where(#tmh .tmh-dd .checkbox-button__input:checked+.checkbox-button__control){background:#fff}
@media (prefers-reduced-motion:reduce){#tmh .tmh-chh.hit{animation:none}#tmh .tmh-cl *{transition:none;transform:none!important}}
@media (max-width:600px){#tmh .tmh-cl{grid-template-columns:32px 1fr minmax(40px,auto)}#tmh .tmh-cl .tmh-seg{grid-column:2/4;grid-row:2}#tmh .tmh-fbar{flex-wrap:wrap}#tmh .tmh-fbar input{flex-basis:100%}#tmh .tmh-dds{flex:1;justify-content:space-between}#tmh .tmh-dd{width:auto;flex:0 1 auto;min-width:0}#tmh .tmh-top{flex-direction:column;align-items:center}}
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
${inputRow('tmh-key', 16, '16 letters and digits', 'key', 'Save')}
${msg ? `<div class="bad" style="margin-top:4px">${esc(msg)}</div>` : ''}${removed ? '<div class="ok" style="margin-top:4px">Key removed.</div>' : ''}
<div class="mut" style="margin-top:6px">The key stays in your script manager. The server reads only your profile and does not keep the key.</div></div>`;
  }

  function ownerBox() {
    return `<div class="sec"><div class="lab">Owner setup (only you see this)</div>
<div class="mut">Hints open when the game reads your cash events. Put a <b>Limited</b> key here one time.
<a href="https://www.torn.com/preferences.php#tab=api" target="_blank" rel="noopener">Make a Limited key</a>.</div>
${inputRow('tmh-owner', 16, 'Limited key', 'owner', 'Save')}</div>`;
  }

  // Leaderboard in the look of Torn's "Racing Leaderboards": a title bar, then Position | Player | Finished.
  // Places 1-5, then "...", the player's own place, "...", and the last place. Finish time in TCT only.
  // Developer mode: 10 sample players join the board, so that the developer sees a full board. Only on screen.
  const MOCK = ['Shadowfax', 'NightOwl', 'RustyNail', 'CopperFox', 'SilentBob', 'IronLily', 'GreyHood', 'LuckyStrike', 'NeonRaven', 'QuietStorm'];
  function mockBoard(c, b) {
    if (!(state && state.dev && store.get('tmh.dev', false))) return b;
    const t0 = c.start || Date.now() - 86400e3;
    const mock = MOCK.map((name, i) => ({ id: -(i + 1), name, at: t0 + (i + 1) * 3 * 3600e3 + i * 7 * 60e3, mock: true }));
    return [...b, ...mock].sort((x, y) => x.at - y.at);
  }
  // Only a player who solved the case sees it: other players could ask the names on it for the answers.
  // The server sends it only then (and to developers, who see it with Developer mode on).
  function boardBox(c) {
    const box = (inner) => `<div class="tmh-lbw"><div class="tmh-lbh">Leaderboard</div>${inner}</div>`;
    if (!c.doneAt && !(state.dev && store.get('tmh.dev', false))) return box(`<div class="tmh-lbm">${c.status === 'closed' ? 'Only players who solved this case see the leaderboard.' : 'You see the leaderboard after you solve this case.'}</div>`);
    const b = mockBoard(c, c.board || []);
    const me = state && state.player ? String(state.player.id) : '';
    const medal = ['#e8b923', '#c0c0c0', '#cd7f32'].map((c) => `<span class="tmh-ico" style="color:${c}">${ICON.medal}</span>`); // gold, silver, bronze
    const mine = b.findIndex((x) => String(x.id) === me);
    const show = [...new Set([0, 1, 2, 3, 4, mine, b.length - 1])].filter((i) => i >= 0 && i < b.length).sort((x, y) => x - y);
    const row = (x, i) =>
      `<tr${String(x.id) === me ? ' class="me"' : ''}><td>#${i + 1}${medal[i] ? ' ' + medal[i] : ''}</td><td>${x.mock ? `<b>${esc(x.name)}</b> <span class="mut">(sample, only developers see this row)</span>` : profileLink(x.id, x.name || x.id)}${x.dev ? ' <span class="mut">(developer test, only you see this row)</span>' : ''}</td><td>${tct(x.at)}</td></tr>`;
    let rows = '';
    show.forEach((i, k) => {
      if (k && i > show[k - 1] + 1) rows += '<tr class="gap"><td>...</td><td></td><td></td></tr>';
      rows += row(b[i], i);
    });
    if (!b.length) rows = `<tr class="gap"><td colspan="3">${c.status === 'replay' ? 'Nobody solved this case before it closed.' : 'Nobody solved the case yet.'}</td></tr>`;
    return box(`<table class="tmh-lb"><thead><tr><th>Position</th><th>Player</th><th>Finished</th></tr></thead><tbody>${rows}</tbody></table>`);
  }

  // Developer tools: the server sends this list only for the owner's key and checks each action again.
  function devBox() {
    const btns = state.dev.map((d) => `<button class="go" data-act="dev" data-v="${esc(d.act)}"${busy ? ' disabled' : ''}>${esc(d.label)}</button>`).join('');
    // Testers: the server sends this list only to the owner. A tester gets the developer tools, but not this list.
    const devs = state.devs
      ? `<div class="mut" style="margin-top:8px">Testers (only you see this list): ${state.devs.length ? state.devs.map((d) => `${profileLink(d.id, (d.name || 'Player') + ' [' + d.id + ']')} <a href="#" data-act="deldev" data-v="${d.id}" title="Remove this tester" class="tmh-ico">${ICON.close}</a>`).join(' · ') : 'none'}</div>` +
        inputRow('tmh-devid', 12, 'Player ID', 'adddev', 'Add tester')
      : '';
    // Daily clue check: the server reads the Torn data again. Only the owner gets the problems list.
    const clues = state.clueErrors && state.clueErrors.length ? `<div class="mut" style="margin-top:6px">Clue check problems (only you see this): ${state.clueErrors.map(esc).join(' · ')}</div>` : '';
    const rated = (state.ratings || [])
      .map((x) => `<details class="tmh-rd" data-v="${esc(x.id)}"${rdOpen.has(x.id) ? ' open' : ''}><summary><b>${esc(x.title)}</b> ${avgStar(x)} (${x.n} ${x.n === 1 ? 'rating' : 'ratings'})</summary>${x.list.map((v) => `<div class="tmh-rv">${profileLink(v.player, (v.name || 'Player') + ' [' + v.player + ']')} · ${avgStar({ avg: v.stars })} · ${esc(day(v.at))}${v.text ? `<div>${esc(v.text)}</div>` : ''}</div>`).join('')}</details>`)
      .join('');
    const ratings = state.ratings ? blackBox('Ratings and feedback', rated || '<div class="mut">No ratings yet.</div>', 'Only developers see this') : '';
    return `<div class="sec"><div class="lab">Developer</div><div class="devrow">${btns}</div>${devs}${clues}${devMsg ? `<div class="mut" style="margin-top:4px">${devMsg}</div>` : ''}</div>${ratings}`;
  }
  function devSwitch() {
    let sw = document.getElementById('tmh-devsw');
    const pg = document.getElementById('tmh-page');
    const host = pg ? pg.querySelector('.content-title') : document.querySelector('#tmh .h span');
    if (!state || !state.dev || !host) {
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

  // The Home link, at the right of the page title. Hidden on the Home page.
  function homeLink() {
    const old = document.getElementById('tmh-home');
    const host = document.querySelector('#tmh-page .content-title');
    if (!state || home || !host) {
      if (old) old.remove();
      return;
    }
    if (old) {
      if (host.firstChild !== old) host.insertBefore(old, host.firstChild); // always at the right end, after Developer mode
      return;
    }
    const a = document.createElement('a');
    a.id = 'tmh-home';
    a.href = HASH;
    a.textContent = 'Home';
    a.addEventListener('click', (e) => {
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.button) return;
      e.preventDefault();
      home = true;
      render();
      scrollTo(0, 0);
    });
    host.insertBefore(a, host.firstChild);
  }

  // ---- Game page: "Story first", the same layout on PC, phone and Torn PDA.
  // The look mixes three Torn pages: Missions (story panel, rewards row),
  // Crimes (picture tiles), Education (blue message, segment bars).
  const who = () => profileLink(OWNER, 'KamiRen');
  // Case pictures come from the server (GET /pic?id=<case id>) one time, then from the script storage.
  // They show only the mood of the case intro, never a clue or an answer object.
  const PIC_STORE = 'tmh.pics';
  const PIC_DAYS = 7; // after 7 days the script asks the server again (the old picture stays on screen)
  const pictures = store.get(PIC_STORE, null) || {};
  const picAsked = {};
  function picture(id) {
    if (!id) return '';
    const have = pictures[id];
    if (!picAsked[id] && (!have || Date.now() - have.at > PIC_DAYS * 86400e3)) {
      picAsked[id] = true;
      http('GET', '/pic?id=' + encodeURIComponent(id)).then((r) => {
        if (!r.src) return;
        pictures[id] = { src: r.src, at: Date.now() };
        store.set(PIC_STORE, pictures);
        render();
      });
    }
    return have ? have.src : '';
  }
  // All cases in one list: demo, past cases, this week, the next case.
  function caseItems() {
    const a = [];
    // Developer mode: all cases are open to play (past cases without a purchase, cases that open later).
    const dev = !!(state.dev && store.get('tmh.dev', false) && state.future);
    if (state.demo) a.push({ id: 'demo', title: state.demo.title, sub: 'Free', x: state.demo });
    (state.past || []).forEach((p) => a.push({ id: p.id, no: p.no, title: p.title, sub: p.unlocked ? (p.unlockedAt ? 'Purchased, ' + shortDate(p.unlockedAt) : 'Purchased') : `Past · ${credits(state.unlockXanax || 3)}`, lock: !p.unlocked, open: dev, refund: dev && p.unlocked, x: p }));
    if (state.live) a.push({ id: '', title: state.live.title, sub: state.live.status === 'open' ? 'Closes ' + day(state.live.closes) : 'Closed', x: state.live });
    if (dev) state.future.forEach((f) => a.push({ id: f.id, no: f.no, title: f.title, sub: 'Opens ' + shortDate(f.start) + ' · developer access', fut: true, x: f }));
    else if (state.next) a.push({ id: null, pic: state.next.id, title: state.next.title, sub: 'Opens ' + shortDate(state.next.start), lock: true, soon: state.next.start });
    return a;
  }
  // One drawing for the full bar: the browser rounds separate boxes one by one on a scaled screen, and then the bubbles are not in the middle.
  // The line of each bubble makes the edge and the gaps. Edge (3 px) and bubble (10 px) are full screen pixels at each zoom, thus the edge is the same above and below.
  const segs = (done, n) => {
    const z = window.devicePixelRatio || 1;
    const px = (v) => Math.max(1, Math.round(v * z)) / z;
    const e = px(3);
    const h = px(10) + e;
    const box = `height="${h}" rx="${h / 2}"`;
    const all = Array.from({ length: n }, (_, i) => `<rect${i < done ? ' class="d"' : ''} x="${(i * 100) / n}%" width="${100 / n}%" ${box}/>`).join('');
    return `<svg aria-hidden="true" style="width:calc(100% - ${e}px);height:${h + e}px;stroke-width:${e}px"><g transform="translate(${e / 2} ${e / 2})"><rect class="t" width="100%" ${box}/>${all}</g></svg>`;
  };
  // The case picture. A click opens it larger.
  function caseImg(c) {
    const src = picture(c.id);
    if (!src) return '';
    return `<span class="tmh-pic" data-act="zoom" data-v="${esc(c.id)}" title="Larger picture" style="background-image:url(${src})"></span>`;
  }
  // The larger picture: a click outside the picture window (or Esc) closes it.
  const zoomBox = () => (zoom && picture(zoom) ? `<div class="tmh-zoom" data-act="unzoom"><div class="tmh-zw" data-act="noop"><img src="${picture(zoom)}" alt=""></div></div>` : '');
  const pars = (c) => (c.tale || []).filter(Boolean);
  const par = (t) => `<span class="tmh-par">${linked(t)}</span>`;
  // The full story up to now: the start, then the parts of each chapter under its title, then the end.
  function storyBox(c) {
    const tale = pars(c);
    if (!tale.length) return '';
    let h = par(tale[0]);
    let at = 1;
    (c.shape || []).forEach((per, i) => {
      const n = Math.min(per, c.step - firstStep(c, i + 1));
      const ch = (c.chapters || [])[i];
      if (n <= 0 || !ch) return;
      h += `<b class="tmh-chh" data-ch="${i + 1}">Chapter ${i + 1}: ${esc(ch.title)}</b>` + tale.slice(at, at + n).map(par).join('');
      at += n;
    });
    return `<div class="tmh-story">${h}${tale.slice(at).map(par).join('')}</div>`;
  }
  function stepHead(c) {
    const cur = c.current;
    return `Chapter ${cur.chapter}${cur.title ? ': ' + esc(cur.title) : ''} · <b>${esc(cur.sub || '')}</b>`;
  }
  // The clue, the suspect cards, the answer box (or the suspect buttons), and the result of the last answer.
  function stepBox(c, head = true) {
    if (c.status === 'closed') return `<div class="tmh-lab2">Case closed: the solution</div><ol>${c.solution.map((s) => `<li>${esc(s.label)}: <b>${esc(s.answer)}</b></li>`).join('')}</ol>`;
    if (c.doneAt) return `<div class="ok">Case solved${c.place ? '. Place ' + c.place : ''}.</div>` + rateBox(c);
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
  // The average rating: a star and the number, for example "★ 5.0".
  const avgStar = (r) => `<span class="tmh-avg"${r.n ? ` title="${r.n} ${r.n === 1 ? 'rating' : 'ratings'}"` : ''}>${ICON.star}${Number(r.avg).toFixed(1)}</span>`;
  // Rating: after the case is solved, the player can give 1-5 stars and feedback, and change them for 15 minutes.
  function rateBox(c) {
    const mine = c.rating || null;
    const msg = rateMsg || '';
    if (mine && mine.until && Date.now() >= mine.until) {
      const got = [1, 2, 3, 4, 5].map((n) => `<span class="tmh-star${n <= mine.stars ? ' on' : ''}" style="cursor:default">${ICON.star}</span>`).join('');
      return `<div style="margin-top:10px"><div class="tmh-lab2">Your rating</div><div class="tmh-stars">${got}</div>${mine.text ? `<div class="note" style="margin-top:6px">${esc(mine.text)}</div>` : ''}${msg ? `<div style="margin-top:6px">${msg}</div>` : ''}</div>`;
    }
    const sel = rateStars || (mine ? mine.stars : 0);
    const stars = [1, 2, 3, 4, 5].map((n) => `<button class="tmh-star${n <= sel ? ' on' : ''}" data-act="star" data-v="${n}" title="${n} of 5"${busy ? ' disabled' : ''}>${ICON.star}</button>`).join('');
    const text = rateText || (mine && !rateStars ? mine.text : '');
    const till = mine && mine.until ? `<div class="mut" style="margin-top:6px">You can change your rating until ${day(mine.until)}.</div>` : '';
    return `<div style="margin-top:10px"><div class="tmh-lab2">${mine ? 'Your rating' : 'Rate this case'}</div><div class="tmh-stars">${stars}</div><textarea id="tmh-fb" maxlength="500" placeholder="Feedback (optional)">${esc(text)}</textarea><div class="tmh-copy"><button class="go" data-act="rate" data-v="${sel}"${!sel || busy ? ' disabled' : ''}>${mine ? 'Change rating' : 'Send rating'}</button>${msg}</div>${till}</div>`;
  }
  const playing = (c) => !c.doneAt && c.status !== 'closed';
  // The case state: long text over the story, short text in the title bar (the long text wraps on a phone).
  function caseState(c, short) {
    if (c.status === 'open' && !c.doneAt) return `Time left: <b class="tmh-cd" data-t="${c.closes}">${clock(c.closes)}</b>`;
    if (c.status === 'demo') return short ? 'Demo case' : 'Demo case: free hints, no leaderboard.';
    if (c.status === 'replay') return short ? 'Replay' : 'Replay: not on the leaderboard.';
    if (c.status === 'open') return short ? 'Solved' : 'Case closes: ' + day(c.closes) + '.';
    return short ? 'Closed' : 'Case closed.';
  }
  function hintState(c) {
    const got = {};
    (c.hints || []).forEach((x) => (got[x.tier] = x.text));
    return { got, next: c.nextHint ? c.nextHint.tier : 0, bal: (state && state.balance) || 0, free: !!c.demo };
  }
  // The one place that tells how to buy credits (hints and past cases are paid with credits).
  const COPY_TEXT = 'mystery hunt minigame';
  const creditLine = () => `<div class="mut tmh-cred"><div>Purchase credits with Xanax. 1 Xanax = 1 credit.</div><div>Xanax sent to ${who()} with the message <b>"${COPY_TEXT}"</b> counts as a credit purchase. Xanax sent without the message counts as a donation and is greatly appreciated.</div><div class="tmh-copy"><button class="go" data-act="copy">Copy message</button>${copyMsg ? `<span class="ok">${copyMsg}</span>` : ''}</div></div>`;
  // What each hint gives. Hints 1 and 2 can be a place, a number or an idea, thus the labels stay general.
  const HINT_WHAT = ['A first clue', 'A stronger clue', 'The answer'];
  const credits = (n) => n + (n === 1 ? ' credit' : ' credits');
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
      return `<div class="tmh-hl${t in h.got || t === h.next ? '' : ' off'}"><span class="tmh-hi">${ico}</span><div class="tmh-hd"><div><b>Hint ${t}:</b> ${HINT_WHAT[t - 1]}</div><div class="mut">Costs: <span class="tmh-price">${h.free ? 'Free' : credits(t)}</span></div></div><span class="tmh-hend">${end}</span></div>`;
    }).join('');
    const bal = `<div class="tmh-hls"><div class="tmh-hl"><b>Balance</b><span class="tmh-price">${credits(h.bal)}</span><span class="tmh-hend"><button class="go" data-act="hist">${histOpen ? 'Hide history' : 'Transaction history'}</button></span></div></div>`;
    return blackBox('Hints', bal + (histOpen ? histList() : '') + creditLine() + `<div class="tmh-hls tmh-hrows">${rows}</div>`);
  }
  // The credit history, newest first, as the rows of the Torn event log (time in TCT, as Torn shows it).
  function histList() {
    const list = state.history || [];
    if (!list.length) return '<div class="tmh-hist mut">No transactions yet.</div>';
    return `<div class="tmh-hist">${list.map((x) => `<div class="tmh-ev"><p>${esc(x.text)}</p><time title="${esc(when(x.at))}">${tct(x.at, true)}</time></div>`).join('')}</div>`;
  }
  // The Cases list in sections: this week, next week, past weeks (years, then months, collapsed at first) and the demo case.
  // Later weeks shows only in Developer mode.
  const SECTIONS = { week: 'This week', next: 'Next week', later: 'Later weeks', past: 'Past weeks', demo: 'Demo' };
  const filtered = () => !!(caseF.size || caseQ.trim());
  // A sort by date keeps the years and months. A different sort (name, rating, progress) shows its weeks in one list.
  const byMonth = () => !!SORTS[sortBy()].months;
  // An open month shows all its cases. "Show" limits only the lists that can be long: a filter, a search or a sort that is not by date.
  const limited = () => filtered() || !byMonth();
  // Years and months start collapsed. With a filter or a search they start open, because a collapsed month hides the results.
  const groupKey = (k) => (filtered() ? [...caseF].sort().join() + '/' + caseQ.trim().toLowerCase() : '') + '|' + k;
  const groupOpen = (k) => caseG.has(groupKey(k)) !== filtered();
  function monthRows(sec, list, row) {
    const years = new Map(); // in the sequence of the sort
    list.forEach((it) => {
      const d = new Date(startOf(it)); // the month of the start day in TCT
      const y = d.getUTCFullYear();
      const m = d.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
      if (!years.has(y)) years.set(y, new Map());
      const months = years.get(y);
      if (!months.has(m)) months.set(m, []);
      months.get(m).push(it);
    });
    const group = (cls, name, inner) => {
      const k = sec + ' ' + name;
      const on = groupOpen(k);
      return `<button type="button" class="tmh-grp ${cls}" data-act="cgroup" data-v="${k}" aria-expanded="${on}">${name}</button>${on ? inner() : ''}`;
    };
    return [...years].map(([y, months]) => group('y', y, () => [...months].map(([m, its]) => group('m', m, () => its.map(row).join(''))).join(''))).join('');
  }
  // The rows look as the Missions list rows: icon, title, state, a 10-segment bar, steps solved.
  function caseRows(items, onScreen) {
    const row = (it) => {
      const x = it.x || {};
      const cur = it.id === onScreen;
      const go = !cur && (!it.lock || it.open) && it.id !== null; // open = developer: a locked row plays without a purchase
      const picId = x.id || it.pic;
      const avg = (state.stars || {})[picId];
      const src = picture(picId);
      const icon = src ? ` data-act="zoom" data-v="${esc(picId)}" style="background-image:url(${src})"` : '';
      const mark = src ? (it.lock ? `<i>${ICON.lock}</i>` : '') : it.lock ? ICON.lock : ICON.now;
      return `<div class="tmh-cl${cur ? ' cur' : ''}${it.lock ? ' off' : ''}"${go ? ` data-act="play" data-v="${esc(it.id)}"` : ''}><span class="tmh-ci"${icon}>${mark}</span><div class="tmh-cn"><b>${esc(it.title)}</b><div class="tmh-cs">${esc(it.sub)}${it.refund ? ` · <a href="#" data-act="refund" data-v="${esc(it.id)}" style="white-space:nowrap" title="Developer: give the ${credits(state.unlockXanax || 3)} back, lock the case and erase your progress in it">Refund and lock</a>` : ''}</div>${avg ? `<div class="tmh-cs">${avgStar(avg)}</div>` : ''}</div><div class="tmh-seg">${segs(x.step || 0, x.total || 10)}</div>${it.lock && it.id ? `<span class="tmh-cc"><button class="go" data-act="unlock" data-v="${esc(it.id)}"${busy || (state.balance || 0) < (state.unlockXanax || 3) ? ' disabled' : ''}>Buy</button></span>` : `<span class="tmh-cc">${x.step || 0}/${x.total || 10}</span>`}</div>`;
    };
    const all = items.filter(matches);
    const next = items.filter((it) => caseKind(it) === 'later').sort((a, b) => startOf(a) - startOf(b))[0];
    const secOf = (it) => (it === next ? 'next' : caseKind(it));
    let shown = 0;
    const list = Object.entries(SECTIONS).map(([sec, name]) => {
      const weeks = sec === 'past' || sec === 'later';
      const max = weeks && limited() ? rowsMax() : Infinity;
      // Fewer rows and fewer pictures to load. The case on screen shows if it agrees with the filters.
      const rows = all.filter((it) => secOf(it) === sec).sort(SORTS.week.by).sort(SORTS[sortBy()].by).filter((it, i) => i < max || it.id === onScreen);
      if (!rows.length) return '';
      shown += rows.length;
      return `<div class="tmh-sect" role="heading" aria-level="3">${name}</div>${weeks && byMonth() ? monthRows(sec, rows, row) : rows.map(row).join('')}`;
    }).join('');
    const clear = filtered() ? ' · <a href="#" data-act="fclear">Clear filters</a>' : '';
    const count = filtered() || shown < all.length ? `<div class="tmh-cnt">${all.length ? `${shown} of ${all.length} ${all.length === 1 ? 'case' : 'cases'}` : 'No cases found'}${clear}</div>` : '';
    return `${count}<div class="tmh-lst">${list}</div>`;
  }
  // The bar above the list: search, Filter (more than one at a time), Sort and Show. The menus are Torn's own dropdowns.
  const caseKind = (it) => (it.id === 'demo' ? 'demo' : it.fut || it.id === null ? 'later' : it.id === '' ? 'week' : 'past');
  const starsOf = (it) => ((state.stars || {})[(it.x || {}).id || it.pic] || {}).avg || 0;
  const startOf = (it) => (it.x || {}).start || it.soon || 0;
  const part = (it) => (it.x && it.x.doneAt ? 1 : it.x ? (it.x.step || 0) / (it.x.total || 10) : 0);
  const FILTERS = [
    ['Progress', {
      new: ['Not started', (it) => !part(it)],
      now: ['In progress', (it) => part(it) > 0 && !it.x.doneAt],
      done: ['Finished', (it) => !!(it.x && it.x.doneAt)],
    }],
    ['Date', {
      week: ['This week', (it) => caseKind(it) === 'week'],
      past: ['Past', (it) => caseKind(it) === 'past'],
      later: ['Opens later', (it) => caseKind(it) === 'later'],
      demo: ['Demo', (it) => caseKind(it) === 'demo'],
    }],
    ['Past cases', {
      own: ['Purchased', (it) => caseKind(it) === 'past' && !it.lock],
      buy: ['Not purchased', (it) => caseKind(it) === 'past' && !!it.lock],
    }],
    ['Rating', {
      top: ['4 stars or more', (it) => starsOf(it) >= 4],
      none: ['No rating', (it) => !starsOf(it)],
    }],
  ];
  const SORTS = {
    week: { label: 'This week first', months: true, by: (a, b) => (caseKind(a) === 'later' ? startOf(a) - startOf(b) : startOf(b) - startOf(a)) }, // the sort of one section
    new: { label: 'Newest first', months: true, by: (a, b) => startOf(b) - startOf(a) },
    old: { label: 'Oldest first', months: true, by: (a, b) => startOf(a) - startOf(b) },
    az: { label: 'A to Z', by: (a, b) => a.title.localeCompare(b.title) },
    za: { label: 'Z to A', by: (a, b) => b.title.localeCompare(a.title) },
    stars: { label: 'Best rating', by: (a, b) => starsOf(b) - starsOf(a) },
    part: { label: 'Most progress', by: (a, b) => part(b) - part(a) },
  };
  const ROWS = { 6: '6 cases', 12: '12 cases', 24: '24 cases', all: 'All cases' };
  const sortBy = () => (SORTS[store.get('tmh.sort', '')] ? store.get('tmh.sort', '') : 'week');
  const rowsBy = () => (ROWS[store.get('tmh.rows', '')] ? String(store.get('tmh.rows', '')) : '6');
  const rowsMax = () => (rowsBy() === 'all' ? Infinity : +rowsBy());
  // Two filters of one group: one of them is sufficient. Filters of different groups: all must agree.
  const matches = (it) =>
    it.title.toLowerCase().includes(caseQ.trim().toLowerCase()) &&
    FILTERS.every(([, opts]) => {
      const on = Object.keys(opts).filter((k) => caseF.has(k));
      return !on.length || on.some((k) => opts[k][1](it));
    });
  function caseMenus(items) {
    const item = (act, k, label, on, extra) => `<${extra ? 'div' : 'li'} tabindex="0" role="option" aria-selected="${on}" class="item${on ? ' selected' : ''}" data-act="${act}" data-v="${k}">${label}${extra || ''}</${extra ? 'div' : 'li'}>`;
    const menu = (id, label, list, multi, cls) =>
      `<div class="react-dropdown-default tmh-dd${cls || ''}${caseMenu === id ? ' dropdown-opened' : ''}"><button type="button" class="toggler multiselect down" aria-haspopup="listbox" aria-expanded="${caseMenu === id}" data-act="cmenu" data-v="${id}">${label}</button><div class="dropdownList down">${caseMenu === id ? `<ul role="listbox"${multi ? ' aria-multiselectable="true"' : ''} class="scrollarea scroll-area dropdown-content scrollbar-bright down${multi ? ' multiselect' : ''}">${list()}</ul>` : ''}</div></div>`;
    const box = (on) => `<span class="checkbox-button"><input class="checkbox-button__input" type="checkbox" tabindex="-1" aria-hidden="true"${on ? ' checked' : ''}><span class="checkbox-button__control"></span></span>`;
    const group = ([name, opts]) => `<div class="grp">${name}</div>` + Object.entries(opts).map(([k, [label, test]]) => item('cfilter', k, label, caseF.has(k), `<span class="n">${items.filter(test).length}</span>${box(caseF.has(k))}`)).join('');
    // Two columns: all filters show at the same time, with no scroll.
    const filters = () => [[0, 2], [1, 3]].map((col) => `<li class="col" role="presentation">${col.map((g) => group(FILTERS[g])).join('')}</li>`).join('');
    const sorts = () => Object.entries(SORTS).map(([k, o]) => item('csort', k, o.label, k === sortBy())).join('');
    const sizes = () => Object.entries(ROWS).map(([k, label]) => item('crows', k, label, k === rowsBy())).join('');
    return menu('filter', 'Filter' + (caseF.size ? ` (${caseF.size})` : ''), filters, true) + menu('sort', 'Sort: ' + SORTS[sortBy()].label, sorts) + (limited() ? menu('rows', 'Show ' + rowsBy(), sizes, false, ' end') : '');
  }
  function caseList(items, onScreen, withCredits) {
    const msg = caseMsg ? `<div style="margin-top:8px">${caseMsg}</div>` : '';
    return `<div class="tmh-fbar"><input id="tmh-q" placeholder="Search cases" aria-label="Search cases" autocomplete="off" maxlength="40" value="${esc(caseQ)}"><div class="tmh-dds">${caseMenus(items)}</div></div><div class="tmh-cwrap">${caseRows(items, onScreen)}</div>${msg}${withCredits ? `<div style="margin-top:18px">${creditLine()}</div>` : ''}`;
  }
  // A new filter or search text changes only the list and its menus: the search box keeps its text and cursor.
  function drawCases() {
    const p = document.getElementById('tmh');
    const wrap = p && p.querySelector('.tmh-cwrap');
    if (!wrap) return;
    const items = caseItems();
    const dds = p.querySelector('.tmh-dds');
    const had = document.activeElement;
    const at = had && (dds.contains(had) || wrap.contains(had)) ? had.dataset : null;
    const back = at && `[data-act="${at.act}"][data-v="${at.v}"]`;
    const y = caseScroll();
    dds.innerHTML = caseMenus(items);
    wrap.innerHTML = caseRows(items, state.case ? replay : undefined);
    if (p.classList.contains('pg')) tornLook(p);
    caseScroll(y);
    const el = back && p.querySelector(back);
    if (el) el.focus({ preventScroll: true });
  }
  function closeMenu() {
    caseMenu = '';
    drawCases();
  }
  // The position in the open menu, kept when the menu is built again.
  function caseScroll(y) {
    const ul = document.querySelector('#tmh .tmh-dd ul');
    if (ul && y) ul.scrollTop = y;
    return ul ? ul.scrollTop : 0;
  }
  // Line icons: Dazzle Line Icons by Dazzle UI (CC BY 4.0), from SVG Repo (svgrepo.com).
  const svgI = (d) => `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
  const ICON = {
    done: svgI('M4 12.6111L8.92308 17.5L20 6.5'),
    star: svgI('M12 3L14.78 8.63L21 9.54L16.5 13.93L17.56 20.12L12 17.2L6.44 20.12L7.5 13.93L3 9.54L9.22 8.63L12 3Z'),
    now: svgI('M15.7955 15.8111L21 21M18 10.5C18 14.6421 14.6421 18 10.5 18C6.35786 18 3 14.6421 3 10.5C3 6.35786 6.35786 3 10.5 3C14.6421 3 18 6.35786 18 10.5Z'),
    medal: svgI('M15.9201 12.8959L19.2583 8.89003C19.533 8.5604 19.6704 8.39557 19.7681 8.21065C19.8548 8.0466 19.9183 7.87128 19.9567 7.68973C20 7.48508 20 7.27053 20 6.84144V6.2C20 5.07989 20 4.51984 19.782 4.09202C19.5903 3.71569 19.2843 3.40973 18.908 3.21799C18.4802 3 17.9201 3 16.8 3H7.2C6.0799 3 5.51984 3 5.09202 3.21799C4.71569 3.40973 4.40973 3.71569 4.21799 4.09202C4 4.51984 4 5.07989 4 6.2V6.84144C4 7.27053 4 7.48508 4.04328 7.68973C4.08168 7.87128 4.14515 8.0466 4.23188 8.21065C4.32964 8.39557 4.467 8.5604 4.74169 8.89003L8.07995 12.8959M13.4009 11.1989L19.3668 3.53988M10.5991 11.1989L4.6394 3.53414M6.55673 6H17.4505M17 16C17 18.7614 14.7614 21 12 21C9.23858 21 7 18.7614 7 16C7 13.2386 9.23858 11 12 11C14.7614 11 17 13.2386 17 16Z'),
    close: svgI('M6 6L18 18M18 6L6 18'),
    lock: svgI('M7 10.0288C7.47142 10 8.05259 10 8.8 10H15.2C15.9474 10 16.5286 10 17 10.0288M7 10.0288C6.41168 10.0647 5.99429 10.1455 5.63803 10.327C5.07354 10.6146 4.6146 11.0735 4.32698 11.638C4 12.2798 4 13.1198 4 14.8V16.2C4 17.8802 4 18.7202 4.32698 19.362C4.6146 19.9265 5.07354 20.3854 5.63803 20.673C6.27976 21 7.11984 21 8.8 21H15.2C16.8802 21 17.7202 21 18.362 20.673C18.9265 20.3854 19.3854 19.9265 19.673 19.362C20 18.7202 20 17.8802 20 16.2V14.8C20 13.1198 20 12.2798 19.673 11.638C19.3854 11.0735 18.9265 10.6146 18.362 10.327C18.0057 10.1455 17.5883 10.0647 17 10.0288M7 10.0288V8C7 5.23858 9.23858 3 12 3C14.7614 3 17 5.23858 17 8V10.0288'),
  };
  // Chapters: one row of small tabs at the top of the case card. A click goes to that chapter in the story.
  const firstStep = (c, k) => (c.shape || []).slice(0, k - 1).reduce((a, b) => a + b, 0);
  function chapterTabs(c) {
    const shape = c.shape || []; // the number of steps in each chapter, from the server
    const curCh = c.doneAt ? shape.length + 1 : c.current ? c.current.chapter : 1;
    const tabs = shape.map((per, i) => {
      const k = i + 1;
      const ch = (c.chapters || [])[i];
      const name = ch ? esc(ch.title) : 'Chapter ' + k;
      const solved = Math.max(0, Math.min(per, c.step - firstStep(c, k)));
      const cls = k < curCh ? ' d' : k === curCh ? ' n' : '';
      return `<button type="button" class="tmh-ch${cls}" data-act="ch" data-v="${k}"${ch ? ` title="Chapter ${k}: ${name}"` : ' disabled'}>${k < curCh ? ICON.done : k === curCh ? ICON.now : ICON.lock}<span class="tmh-cht"><b>${name}</b><small>${ch ? `${solved}/${per} steps` : 'Locked'}</small></span></button>`;
    });
    return `<div class="tmh-chs">${tabs.join('')}</div>`;
  }
  const infoMsg = (html) => `<div class="info-msg-cont border-round m-top10 blue tmh-msg"><div class="info-msg border-round"><div class="delimiter"><div class="msg right-round"><p>${html}</p></div></div></div></div>`;

  // The case panel (chapters, picture, story, step), hints, leaderboard, the other cases.
  function pcView(c) {
    const items = caseItems();
    const info = (c.status === 'open' && !c.doneAt) || c.status === 'demo' ? '' : `<div class="mut" style="margin-bottom:6px">${caseState(c)}</div>`;
    let h = blackBox(esc(c.title), `${chapterTabs(c)}<div class="tmh-top">${caseImg(c)}<div class="tmh-main">${info}${storyBox(c)}<hr class="tmh-hr">${stepBox(c)}</div></div>`, caseState(c, true));
    const hints = playing(c) && c.current && !c.current.locked;
    if (hints) h += hintRow(c);
    if (!c.demo) h += boardBox(c);
    if (items.length) h += blackBox('Cases', caseList(items, replay, !hints));
    return h;
  }
  // The cases that the player started, did not solve, and can open.
  const openCases = () => caseItems().filter((it) => it.id !== null && (!it.lock || it.open) && part(it) > 0 && !it.x.doneAt);
  // The Home page: the welcome text, what to do and the key facts. It shows one time after the first key, until the player starts a case.
  function homeView() {
    const live = state.live && state.live.status === 'open' ? state.live : null;
    const on = openCases();
    const go = [];
    if (on.length) go.push(['resume', '', 'Continue an open case']);
    if (live && !live.doneAt && !on.some((it) => it.id === '')) go.push(['play', '', 'Start: ' + live.title]);
    if (state.demo && !on.some((it) => it.id === 'demo')) go.push(['play', 'demo', 'Try the demo case']);
    const p = state.prices || [1, 2, 3];
    const facts = [
      ['Demo case', 'Free and always open. Its hints are free too.'],
      ['New case', 'Each Monday at 00:00 TCT. A case stays open for 6 days.'],
      ['Chapters', 'They open day by day, at 00:00 TCT. An open chapter stays open until the case closes.'],
      ['Answers', 'As many as you want. After 5 answers in 1 minute, wait 1 minute.'],
      ['Hints', `3 for each question. They cost ${p[0]}, ${p[1]} and ${p[2]} credits. 1 Xanax = 1 credit.`],
      ['Past cases', 'Cases that you did not solve in time are locked. You can unlock them with credits.'],
    ];
    const hello = `<div class="tmh-home"><div class="tmh-top">${caseImg({ id: 'demo' })}<div class="tmh-main"><b class="tmh-hi1">Hello, ${esc(state.player ? state.player.name : 'detective')}.</b>
<span class="tmh-par">This is a journey through the dark streets of Torn City. A guard sleeps until noon, and the safe stands open. A parcel leaves the depot and does not arrive. The police have no time for one more case.</span>
<span class="tmh-par">Thus, the case is yours. From today, you are the detective. Each case is a story, and you are in it. The stories use your name, property, faction and job.</span>
<span class="tmh-par">The clues are on the Torn pages that you open each day. Follow them, and close the case before it closes on you.</span></div></div><hr class="tmh-hr">
<div class="tmh-lab2">What you do</div><ol><li>Read the story and the question.</li><li>Find the answer on a Torn page, for example a shop or an item.</li><li>Type the answer. If it is correct, the story continues.</li><li>Solve all chapters before the case closes. Then you see the leaderboard, with your finish time.</li></ol>
<div class="tmh-go">${go.map(([what, id, label]) => `<button class="go" data-act="${what}" data-v="${esc(id)}">${esc(label)}</button>`).join('')}</div></div>`;
    return blackBox('Welcome', hello) + blackBox('Key facts', facts.map(([k, v]) => `<div class="tmh-kf"><b>${k}</b><span>${v}</span></div>`).join(''));
  }
  function gameView() {
    const c = state.case;
    if (!c) return infoMsg(state.next ? `No open case. Next case: <b>${esc(state.next.title)}</b>, ${day(state.next.start)}.` : 'No open case.') + blackBox('Cases', caseList(caseItems(), undefined, true));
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
      // A refresh rebuilds the panel: keep the folds as the player left them.
      p.addEventListener('toggle', (e) => {
        if (e.target.classList && e.target.classList.contains('tmh-rd')) rdOpen[e.target.open ? 'add' : 'delete'](e.target.dataset.v);
      }, true);
      p.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && e.target.id === 'tmh-ans') act('answer');
        if (e.key === 'Enter' && e.target.id === 'tmh-devid') act('adddev');
        if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.tmh-dd .item')) {
          e.preventDefault();
          e.target.click();
        }
      });
      p.addEventListener('input', (e) => {
        if (e.target.id !== 'tmh-q') return;
        caseQ = e.target.value;
        drawCases();
      });
    }
    mount(p);
    const typed = document.getElementById('tmh-ans');
    const keep = typed ? typed.value : '';
    // A refresh rebuilds the panel: keep the answer box focused, with its text and cursor.
    const had = typed && document.activeElement === typed;
    const sel = had ? [typed.selectionStart, typed.selectionEnd] : null;
    const qBox = document.getElementById('tmh-q');
    const qSel = qBox && document.activeElement === qBox ? [qBox.selectionStart, qBox.selectionEnd] : null;
    const menuY = caseScroll();
    const grp = document.activeElement && document.activeElement.matches('#tmh .tmh-grp') ? document.activeElement.dataset.v : '';
    const idBox = document.getElementById('tmh-devid');
    const idKeep = idBox ? idBox.value : '';
    const idHad = idBox && document.activeElement === idBox;
    const fb = document.getElementById('tmh-fb');
    if (fb) rateText = fb.value;
    const fbHad = fb && document.activeElement === fb;
    let b = '';
    if (!store.get(KEY, '')) b = keyBox(err);
    else if (!state) b = err ? `<div class="bad">${esc(err)}</div><div class="sec mut" style="margin-top:6px"><a href="#" data-act="newkey">Change key</a> · <a href="#" data-act="delkey">Remove key</a></div>` : '<div class="mut">Loading...</div>';
    else {
      if (state.dev && store.get('tmh.dev', false)) b += devBox();
      if (state.owner && !state.ownerReady) b += ownerBox();
      b += home ? homeView() : gameView();
      if (err) b += `<div class="bad">${esc(err)}</div>`;
      b += `<div class="mut">Key saved. <a href="#" data-act="newkey">Change key</a> · <a href="#" data-act="delkey">Remove key</a> · v${esc(VER)}</div>`;
    }
    p.innerHTML = `<div class="h"><span class="tmh-ico">${ICON.now}</span> <span>Mystery Hunt${state && state.player ? ' · ' + esc(state.player.name) : ''}</span><button class="x" data-act="close" title="Close">${ICON.close}</button></div><div class="b">${b}</div>${zoomBox()}`;
    if (p.classList.contains('pg')) tornLook(p);
    devSwitch();
    homeLink();
    caseScroll(menuY);
    const g2 = grp && p.querySelector(`.tmh-grp[data-v="${grp}"]`);
    if (g2) g2.focus({ preventScroll: true });
    const q2 = document.getElementById('tmh-q');
    if (q2 && qSel) {
      q2.focus({ preventScroll: true });
      q2.setSelectionRange(qSel[0], qSel[1]);
    }
    const d = document.getElementById('tmh-devid');
    if (d && idKeep && !devClear) d.value = idKeep;
    devClear = false;
    if (d && idHad) d.focus({ preventScroll: true });
    const f2 = document.getElementById('tmh-fb');
    if (f2 && fbHad) f2.focus({ preventScroll: true });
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
    // The first request asks with no case: the answer tells which case the player opened last.
    const want = picked ? replay || 'live' : '';
    show(await http('GET', '/state' + (want ? '?case=' + encodeURIComponent(want) : '')));
  }
  function show(r) {
    if (r.error) {
      err = r.error;
      if (/does not accept|Put your Torn API key/.test(r.error)) state = null;
    } else {
      state = r;
      err = '';
      if (!picked) {
        // The first answer has no case: open the last case of the player (on any device), else this week, else the demo.
        picked = true;
        // The first key of a player who did not play before: the Home page shows until the player starts a case.
        if (keyNew && !r.resume) store.set('tmh.home', (home = true));
        keyNew = false;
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
    if (!state && all && all[replay || 'live']) state = all[replay || 'live'];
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
    if (what === 'cmenu' || what === 'cfilter' || what === 'csort' || what === 'crows') {
      if (what === 'cmenu') caseMenu = caseMenu === val ? '' : val;
      else if (what === 'cfilter') caseF[caseF.has(val) ? 'delete' : 'add'](val); // the menu stays open for the next filter
      else {
        store.set(what === 'csort' ? 'tmh.sort' : 'tmh.rows', val);
        caseMenu = '';
      }
      return drawCases();
    }
    if (what === 'cgroup') {
      const k = groupKey(val);
      caseG[caseG.has(k) ? 'delete' : 'add'](k);
      return drawCases();
    }
    if (what === 'fclear') {
      caseF.clear();
      caseQ = '';
      const box = document.getElementById('tmh-q');
      if (box) box.value = '';
      return drawCases();
    }
    if (what === 'star') {
      const fb = document.getElementById('tmh-fb');
      if (fb) rateText = fb.value;
      rateStars = Number(val) || 0;
      rateMsg = '';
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
    if (what === 'ch') {
      // A chapter with no story yet: go to its question.
      const t = document.querySelector(`#tmh .tmh-chh[data-ch="${val}"]`) || document.querySelector('#tmh .tmh-main .tmh-hr');
      if (!t) return;
      const calm = matchMedia('(prefers-reduced-motion:reduce)').matches;
      t.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'start' });
      t.classList.remove('hit');
      void t.offsetWidth; // start the color again on a second click
      t.classList.add('hit');
      return;
    }
    if (what === 'resume') {
      // One open case: open it. More than one: go to the Cases list, which shows only the cases in progress.
      const on = openCases();
      if (on.length < 2) return act('play', on.length ? on[0].id : '');
      home = false;
      store.set('tmh.home', false);
      caseQ = '';
      caseF.clear();
      caseF.add('now');
      render();
      const bar = document.querySelector('#tmh .tmh-fbar');
      if (bar) bar.closest('.tmh-box').scrollIntoView({ block: 'center' });
      return;
    }
    if (what === 'play' || what === 'live') {
      picked = true;
      home = false;
      store.set('tmh.home', false);
      replay = what === 'play' ? val || '' : '';
      store.set('tmh.replay', replay);
      flash = '';
      rateStars = 0;
      rateText = '';
      rateMsg = '';
      state = null;
      cached();
      render();
      scrollTo(0, 0);
      return refresh();
    }
    if (what === 'newkey' || what === 'delkey') {
      removed = what === 'delkey';
      store.set(KEY, '');
      store.set(CACHE, null);
      state = null;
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
      keyNew = true;
      picked = false; // the server tells which case this player opened last
      return refresh();
    }
    busy = true;
    let r = null; // the server answers each action with the new state: no second request
    try {
      if (what === 'owner') {
        const v = (document.getElementById('tmh-owner').value || '').trim();
        r = await http('POST', '/owner', { key: v });
        err = r.error || '';
      } else if (what === 'dev' || what === 'adddev' || what === 'deldev') {
        const body = what === 'dev' ? { act: val, case: replay } : { act: what, player: what === 'adddev' ? (document.getElementById('tmh-devid').value || '').trim() : val };
        devMsg = '<span class="mut">Working...</span>';
        render(); // the buttons grey out at once, so the press shows before the server answers
        const r = await http('POST', '/dev', body);
        if (what === 'adddev' && !r.error) devClear = true;
        devMsg = r.error ? bad(r.error) : good(r.done || 'Done.');
        busy = false;
        if (r.state && !r.state.error) return show(r.state); // the server sends the new state with the answer
        return refresh();
      } else if (what === 'unlock') {
        render();
        r = await http('POST', '/unlock', { case: val });
        caseMsg = r.error ? bad(r.error) : '';
        if (!r.error) {
          busy = false;
          return act('play', val); // open the bought case at once
        }
      } else if (what === 'refund') {
        render();
        if (replay === val) {
          replay = ''; // the case on screen locks again: go to the case of this week
          store.set('tmh.replay', '');
        }
        r = await http('POST', '/dev', { act: 'refund', refund: val, case: replay });
        caseMsg = r.error ? bad(r.error) : good(r.done || 'Done.');
      } else if (what === 'buy') {
        const c = state && state.case;
        const tier = c && c.nextHint ? c.nextHint.tier : 0;
        if (!tier) return;
        flash = `<span class="mut">Opening hint ${tier}...</span>`;
        render(); // the Buy button greys out at once: a second press cannot buy a second hint
        r = await http('POST', '/hint', { case: replay, tier });
        flash = r.error ? bad(r.error) : good(`Hint ${r.tier} is open.`);
      } else if (what === 'answer' || what === 'pick') {
        ansFocus = what === 'answer'; // after Send or Enter, the cursor goes back into the answer box
        const v = what === 'pick' ? val : (document.getElementById('tmh-ans').value || '').trim();
        if (!v) return;
        render(); // Send greys out at once
        r = await http('POST', '/answer', { answer: v, case: replay });
        if (r.error) flash = bad(r.error);
        else if (r.wait) flash = '';
        else if (r.correct) {
          flash = good('Correct.');
          const a = document.getElementById('tmh-ans');
          if (a) a.value = '';
        } else flash = bad(`Not correct: "${v}".`);
      } else if (what === 'rate') {
        const box = document.getElementById('tmh-fb');
        rateMsg = '<span class="mut">Sending...</span>';
        render();
        r = await http('POST', '/rate', { case: replay, stars: Number(val), text: box ? box.value : rateText });
        rateMsg = r.error ? bad(r.error) : good(r.done || 'Thank you.');
        if (!r.error) {
          rateText = '';
          rateStars = 0;
        }
      }
    } finally {
      busy = false;
    }
    if (r && r.state && !r.state.error) return show(r.state);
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
      if (state && state.case && ((state.case.waitUntil && state.case.waitUntil > Date.now() - 1000) || (state.case.current && state.case.current.locked))) render();
    }, 1000);
  }

  function toggle(on) {
    open = on;
    flash = '';
    if (on) {
      replay = store.get('tmh.replay', '');
      picked = false;
      home = store.get('tmh.home', false);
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
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && zoom) act('unzoom');
      else if (e.key === 'Escape' && caseMenu) closeMenu();
    });
    // A click outside the open menu closes it.
    document.addEventListener('click', (e) => {
      if (caseMenu && !e.composedPath().some((n) => n.classList && n.classList.contains('tmh-dd'))) closeMenu();
    });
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
