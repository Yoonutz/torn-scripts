// ==UserScript==
// @name         Torn Event reminder
// @namespace    kamiren.torn-event-reminder
// @version      1.0.22
// @description  Colors Torn's header clock red, orange and green as calendar events and your faction's ranked war approach and go live
// @author       KamiRen [2805199]
// @license      MIT
// @match        https://www.torn.com/*
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  const DAY = 86400;
  const HOUR = 3600;
  const TICK_MS = 5000;
  const API_REFRESH_S = 6 * HOUR;
  const WAR_REFRESH_S = 30 * 60;
  const WAR_ID = 'w:ranked';
  // Torn API errors that mean the key itself is wrong, paused or blocked:
  // stop calling until the key changes.
  const KEY_DEAD = [2, 10, 13, 18];

  const K_SETTINGS = 'ter.settings';
  const K_EVENTS = 'ter.events';
  const K_APIKEY = 'ter.apikey';      // v1.0.0 kept it in plain text, migrated on load
  const K_APIKEY_ENC = 'ter.apikey.enc';
  const KEY_PAGE = 'https://www.torn.com/preferences.php#tab=api?step=addNewKey&title=Event%20Reminder&user=calendar&torn=calendar&faction=wars';

  const DEFAULTS = {
    redHours: 24,        // red from this many hours before the start
    orangeHours: 3,      // orange from this many hours before the start
    greenHours: 0,       // green from this many hours before the start, 0 = from the start; always green while live
    showDot: true,       // small colored dot on the clock, visible even if the icon cannot be tinted
    newEventsOn: true,   // events seen for the first time start checked
    startTime: null,     // your personal event start time, 'HH:MM' TCT
    startSource: '',     // 'api' | 'calendar' | 'manual'
    lastFetch: 0,
    lastError: '',
    lastWar: 0,          // last faction/wars check
    warError: '',        // why the war check failed, '' when fine
    keyBad: false,       // the key failed with a KEY_DEAD error; no calls until it changes
  };

  // Torn PDA rewrites this literal at install time. Untouched, it stays the
  // placeholder, which is how we know we are not running inside PDA.
  const PDA_KEY_PLACEHOLDER = '###' + 'PDA-APIKEY' + '###';
  const PDA_KEY = '###PDA-APIKEY###';

  // ------------------------------------------------------------- storage
  function load(key, fallback) {
    try {
      const v = JSON.parse(localStorage.getItem(key));
      return v == null ? fallback : v;
    } catch (e) { return fallback; }
  }
  function store(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* storage full or blocked */ }
  }

  let S = Object.assign({}, DEFAULTS, load(K_SETTINGS, {}));
  let EV = load(K_EVENTS, {});
  const saveSettings = () => store(K_SETTINGS, S);
  const saveEvents = () => store(K_EVENTS, EV);

  // ------------------------------------------------------------- time helpers
  // TCT is UTC, so every time in this script is plain UTC epoch seconds.
  const now = () => Math.floor(Date.now() / 1000);

  function startOffset() {
    const m = /^(\d{1,2}):(\d{2})/.exec(S.startTime || '');
    return m ? (+m[1] * HOUR + +m[2] * 60) % DAY : 0;
  }

  function fmtTct(sec) {
    const d = new Date(sec * 1000);
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())} - ${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${String(d.getUTCFullYear()).slice(2)}`;
  }
  function fmtLeft(sec) {
    sec = Math.max(0, sec);
    const d = Math.floor(sec / DAY);
    const h = Math.floor((sec % DAY) / HOUR);
    const m = Math.floor((sec % HOUR) / 60);
    if (d) return `${d}d ${h}h`;
    if (h) return `${h}h ${m}m`;
    return `${m}m`;
  }

  // ------------------------------------------------------------- event times
  // The API gives events with a personal start time at 00:00 TCT, and their
  // end as the last second of the final day. The calendar page shows them
  // shifted by your start time and ending at your start time on the final
  // day (Trick or Treat: 25/10 00:00 -> 01/11 23:59:59 in the API,
  // 11:00 25/10 -> 11:00 01/11 on the page for an 11:00 start).
  function apiTimes(ev) {
    const off = ev.fixed ? 0 : startOffset();
    const start = ev.rawStart + off;
    // A finished yearly event gets its next start while its end stays at the
    // last run, so the length is unknown: assume one day.
    let len = ev.rawEnd > ev.rawStart ? ev.rawEnd + 1 - ev.rawStart : DAY;
    if (!ev.fixed && len > DAY) len -= DAY;
    return { start, end: start + len };
  }

  // What the calendar page showed wins over the API estimate.
  function times(ev) {
    if (ev.kind === 'war') {
      // A ranked war has no fixed end: it stays live until the API gives one.
      const end = ev.warEnd || Math.max(now() + HOUR, ev.warStart + HOUR);
      return { start: ev.warStart || 0, end };
    }
    if (ev.kind === 'custom') return { start: ev.userStart || 0, end: ev.userEnd || (ev.userStart || 0) + DAY };
    if (ev.pageStart) return { start: ev.pageStart, end: ev.pageEnd || ev.pageStart + DAY };
    if (ev.rawStart) return apiTimes(ev);
    return { start: 0, end: 0 };
  }

  const RANK = { red: 1, orange: 2, green: 3 };
  // Torn's own palette, with its dark-mode values as fallbacks.
  const COLOR = {
    red: 'var(--default-red-color, #e54c19)',
    orange: 'var(--default-orange-color, #f08c00)',
    green: 'var(--default-green-color, #82c91e)',
  };

  function stateOf(ev, t) {
    const { start, end } = times(ev);
    if (!start) return null;
    if (t >= start && t < end) return 'green';
    if (t < start) {
      const left = start - t;
      if (left <= S.greenHours * HOUR) return 'green';
      if (left <= S.orangeHours * HOUR) return 'orange';
      if (left <= S.redHours * HOUR) return 'red';
    }
    return null;
  }

  // ------------------------------------------------------------- API key
  // Stored AES-GCM encrypted. The AES key itself is a non-extractable
  // CryptoKey kept in IndexedDB, so the key never sits in localStorage as
  // plain text where any script or extension scanning it could read it.
  const IS_PDA = PDA_KEY && PDA_KEY !== PDA_KEY_PLACEHOLDER;
  const KEY_RX = /^[A-Za-z0-9]{16}$/;
  let keyCache = '';

  function apiKey() {
    return IS_PDA ? PDA_KEY : keyCache;
  }

  function idb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('ter-vault', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('k');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function vaultKey() {
    const db = await idb();
    const get = (k) => new Promise((res, rej) => {
      const r = db.transaction('k').objectStore('k').get(k);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    let key = await get('aes');
    if (!key) {
      key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      await new Promise((res, rej) => {
        const tx = db.transaction('k', 'readwrite');
        tx.objectStore('k').put(key, 'aes');
        tx.oncomplete = res;
        tx.onerror = () => rej(tx.error);
      });
    }
    return key;
  }

  const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

  async function saveKey(plain) {
    keyCache = plain || '';
    S.keyBad = false;
    S.lastWar = 0;
    saveSettings();
    localStorage.removeItem(K_APIKEY);
    if (!plain) { localStorage.removeItem(K_APIKEY_ENC); return; }
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await vaultKey(), new TextEncoder().encode(plain));
    localStorage.setItem(K_APIKEY_ENC, b64(iv) + '.' + b64(ct));
  }

  async function loadKey() {
    if (IS_PDA) return;
    try {
      const old = (localStorage.getItem(K_APIKEY) || '').trim();
      if (old) { await saveKey(old); return; }
      const enc = localStorage.getItem(K_APIKEY_ENC);
      if (!enc) return;
      const [iv, ct] = enc.split('.');
      const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await vaultKey(), unb64(ct));
      keyCache = new TextDecoder().decode(pt);
    } catch (e) {
      keyCache = ''; // vault cleared or blocked: ask for the key again
    }
  }

  // Keys other scripts left in localStorage: plain 16-character values, or
  // 16-character strings inside JSON values.
  function scanForKeys() {
    const found = new Map();
    const walk = (v, where) => {
      if (typeof v === 'string') { if (KEY_RX.test(v.trim()) && !found.has(v.trim())) found.set(v.trim(), where); }
      else if (v && typeof v === 'object') Object.values(v).forEach((x) => walk(x, where));
    };
    for (let i = 0; i < localStorage.length; i++) {
      const name = localStorage.key(i);
      if (!name || name.startsWith('ter.')) continue;
      const raw = localStorage.getItem(name) || '';
      if (raw.length > 20000) continue;
      walk(raw, name);
      if (/^[[{]/.test(raw.trim())) { try { walk(JSON.parse(raw), name); } catch (e) { /* not JSON */ } }
    }
    return [...found].map(([key, where]) => ({ key, where }));
  }

  // ------------------------------------------------------------- Torn API
  async function tornApi(path, withKey) {
    const key = withKey || apiKey();
    if (!key) throw new Error('No API key');
    const url = `https://api.torn.com/v2/${path}`;
    const headers = { Authorization: `ApiKey ${key}` };
    let text;
    if (typeof window.PDA_httpGet === 'function') {
      const r = await window.PDA_httpGet(url, headers);
      text = (r && (r.responseText || r.text || r.body)) || (typeof r === 'string' ? r : '');
    } else {
      const res = await fetch(url, { headers });
      text = await res.text();
    }
    let data;
    try { data = JSON.parse(text); } catch (e) { throw new Error('Bad API response'); }
    if (data.error) {
      const err = new Error(`Torn API error ${data.error.code}: ${data.error.error}`);
      err.code = data.error.code;
      // PDA's key cannot be changed here, so never lock it out.
      if (KEY_DEAD.includes(err.code) && !withKey && !IS_PDA) { S.keyBad = true; saveSettings(); }
      throw err;
    }
    return data;
  }

  function mergeApiEvent(kind, e) {
    const id = (kind === 'competition' ? 'c:' : 'e:') + e.title;
    const ev = EV[id] || { id, title: e.title, kind, enabled: S.newEventsOn };
    const moved = ev.rawStart && ev.rawStart !== e.start;
    Object.assign(ev, { title: e.title, kind, desc: e.description || '', fixed: !!e.fixed_start_time, rawStart: e.start, rawEnd: e.end, api: true });
    // A new run of the event makes last run's page times and edits stale.
    if (moved) {
      const t = now();
      if (ev.pageEnd && ev.pageEnd < t) { delete ev.pageStart; delete ev.pageEnd; }
    }
    EV[id] = ev;
  }

  let fetching = null;
  function refreshFromApi(force) {
    if (fetching) return fetching;
    if (!apiKey() || S.keyBad || document.hidden || quiet()) return Promise.resolve(false);
    refreshWar(force);
    if (!force && now() - S.lastFetch < API_REFRESH_S) return Promise.resolve(false);
    fetching = (async () => {
      try {
        const cal = await tornApi('torn/calendar');
        (cal?.calendar?.events || []).forEach((e) => mergeApiEvent('event', e));
        (cal?.calendar?.competitions || []).forEach((e) => mergeApiEvent('competition', e));
        if (S.startSource !== 'manual') {
          const mine = await tornApi('user/calendar');
          const m = /(\d{1,2}):(\d{2})/.exec(mine?.calendar?.start_time || '');
          if (m) { S.startTime = `${m[1].padStart(2, '0')}:${m[2]}`; S.startSource = 'api'; }
        }
        S.lastFetch = now();
        S.lastError = '';
        return true;
      } catch (err) {
        S.lastError = String(err.message || err);
        return false;
      } finally {
        saveSettings();
        saveEvents();
        fetching = null;
        update();
        renderUI();
      }
    })();
    return fetching;
  }

  // ------------------------------------------------------------- ranked war
  // faction/wars gives the next or current ranked war as
  // { war_id, start, end, target, winner, factions: [{ id, name, score }] }.
  let warFetching = null;
  function refreshWar(force) {
    if (warFetching || !apiKey() || S.keyBad || document.hidden || quiet()) return warFetching;
    if (!force && now() - S.lastWar < WAR_REFRESH_S) return null;
    warFetching = (async () => {
      try {
        // Our own faction id, to name the other side. Optional: without it both names show.
        if (!S.factionId) {
          try { const f = await tornApi('user/faction'); S.factionId = f?.faction?.id || 0; } catch (e) { /* not needed */ }
        }
        const data = await tornApi('faction/wars');
        mergeWar(data?.wars?.ranked);
        S.warError = '';
      } catch (err) {
        S.warError = err.code === 16 ? 'Your key cannot read faction wars.' : String(err.message || err);
      } finally {
        S.lastWar = now();
        saveSettings();
        saveEvents();
        warFetching = null;
        update();
        renderUI();
      }
    })();
    return warFetching;
  }

  function mergeWar(rw) {
    const war = Array.isArray(rw) ? rw[0] : rw;
    if (!war || !war.start || (war.end && war.end < now())) { delete EV[WAR_ID]; return; }
    const facs = Array.isArray(war.factions) ? war.factions : Object.values(war.factions || {});
    // Our faction is the one the user's own faction id matches; without it, name both.
    const mine = S.factionId && facs.find((f) => +f.id === +S.factionId);
    const other = mine ? facs.find((f) => f !== mine) : null;
    const title = other ? `Ranked war vs ${other.name}` : `Ranked war: ${facs.map((f) => f.name).join(' vs ')}`;
    const old = EV[WAR_ID];
    const ev = old && old.warId === war.war_id ? old : { id: WAR_ID, kind: 'war', enabled: true };
    Object.assign(ev, { title, warId: war.war_id, warStart: war.start, warEnd: war.end || 0, desc: `Target ${war.target || '?'}` });
    EV[WAR_ID] = ev;
  }

  // ------------------------------------------------------------- calendar page
  // "11:00:00 - 25/10/26 until 11:00:00 - 01/11/26"
  const RANGE_RX = /(\d{1,2}):(\d{2})(?::(\d{2}))?\s*-\s*(\d{1,2})\/(\d{1,2})\/(\d{2,4})\s*until\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*-\s*(\d{1,2})\/(\d{1,2})\/(\d{2,4})/i;

  function rxTime(m, i) {
    const y = +m[i + 5] < 100 ? 2000 + +m[i + 5] : +m[i + 5];
    return Math.floor(Date.UTC(y, +m[i + 4] - 1, +m[i + 3], +m[i], +m[i + 1], +(m[i + 2] || 0)) / 1000);
  }

  function titleFor(el) {
    const known = Object.values(EV).map((e) => e.title).sort((a, b) => b.length - a.length);
    let node = el;
    for (let i = 0; i < 5 && node && node !== document.body; i++, node = node.parentElement) {
      const text = node.textContent || '';
      if ((text.match(new RegExp(RANGE_RX.source, 'gi')) || []).length > 1) break; // reached the list
      const hit = known.find((t) => text.toLowerCase().includes(t.toLowerCase()));
      if (hit) return hit;
    }
    const prev = el.previousElementSibling;
    const t = prev && (prev.textContent || '').trim().split('\n')[0].trim();
    return t && t.length <= 60 ? t : null;
  }

  function scrapeCalendar() {
    if (quiet()) return;
    let changed = false;
    document.querySelectorAll('body *').forEach((el) => {
      if (el.closest('.ter-ui')) return;
      const text = el.textContent || '';
      if (text.length > 200 || !RANGE_RX.test(text)) return;
      if ([...el.children].some((c) => RANGE_RX.test(c.textContent || ''))) return; // only the deepest match
      const m = RANGE_RX.exec(text);
      const start = rxTime(m, 1);
      const end = rxTime(m, 7);
      const title = titleFor(el);
      if (!title || !start) return;
      let ev = Object.values(EV).find((e) => e.title.toLowerCase() === title.toLowerCase());
      if (!ev) {
        const id = 'e:' + title;
        ev = EV[id] = { id, title, kind: 'event', enabled: S.newEventsOn };
      }
      if (ev.pageStart !== start || ev.pageEnd !== end) {
        ev.pageStart = start;
        ev.pageEnd = end;
        changed = true;
      }
      // The page shows your own start time, so learn it from any event
      // that follows it.
      if (S.startSource !== 'manual' && ev.rawStart && !ev.fixed) {
        const off = start - ev.rawStart;
        if (off >= 0 && off < DAY) {
          const p = (n) => String(n).padStart(2, '0');
          const st = `${p(Math.floor(off / HOUR))}:${p(Math.floor((off % HOUR) / 60))}`;
          if (st !== S.startTime) { S.startTime = st; S.startSource = 'calendar'; changed = true; }
        }
      }
    });
    if (changed) {
      saveEvents();
      saveSettings();
      update();
      renderUI();
    }
  }

  function watchCalendar() {
    if (!/\/calendar\.php/i.test(location.pathname)) return;
    let timer = null;
    const run = () => { clearTimeout(timer); timer = setTimeout(scrapeCalendar, 400); };
    new MutationObserver(run).observe(document.body, { childList: true, subtree: true });
    run();
  }

  // ------------------------------------------------------------- clock icon
  // Torn's header: a clock icon whose dropdown is
  // <div class="tc-clock-tooltip"><p><span class="server-date-time">...</span></p></div>.
  const TOOLTIP = '.tc-clock-tooltip';
  const CANDIDATES = [
    '[class*="clock" i]',
    '[id*="clock" i]',
    '#server-time',
    '[aria-label*="clock" i]',
    '[title*="clock" i]',
  ];

  function shown(el) {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.top + window.scrollY < 260;
  }

  function hasIcon(el) {
    if (el.tagName.toLowerCase() === 'svg' || el.tagName === 'I') return true;
    return [...el.querySelectorAll('svg, i')].some((s) => !s.closest(TOOLTIP));
  }

  function findClock() {
    for (const sel of CANDIDATES) {
      for (const el of document.querySelectorAll(sel)) {
        if (el.closest(TOOLTIP) || el.closest('.ter-ui, #ter-float') || el.classList.contains('ter-dot')) continue;
        if (el.querySelector(TOOLTIP) && !hasIcon(el)) continue;
        if (shown(el) && hasIcon(el)) return el;
      }
    }
    return null;
  }

  let host = null;
  let icon = null;

  // The element that gets tinted: the clock's own svg or icon, never the dropdown.
  function iconOf(el) {
    if (el.tagName.toLowerCase() === 'svg' || el.tagName === 'I') return el;
    return [...el.querySelectorAll('svg, i')].find((s) => !s.closest(TOOLTIP)) || el;
  }

  function clearHost() {
    if (icon) icon.classList.remove('ter-tint', 'ter-red', 'ter-orange', 'ter-green');
    icon = null;
    if (!host) return;
    host.classList.remove('ter-host', 'ter-red', 'ter-orange', 'ter-green');
    host.querySelectorAll(':scope > .ter-dot').forEach((d) => d.remove());
    host = null;
  }

  function paint(color, tip) {
    const el = findClock();
    if (el !== host) {
      clearHost();
      if (el) {
        host = el;
      }
    }
    const float = document.getElementById('ter-float');
    if (!host) {
      // No clock found: a small floating dot instead while something is due,
      // which also opens the list.
      if (!color) { if (float) float.remove(); return; }
      let f = float;
      if (!f) {
        f = document.createElement('div');
        f.id = 'ter-float';
        f.innerHTML = '<div class="ter-float-dot"></div>';
        f.querySelector('.ter-float-dot').addEventListener('click', () => {
          const box = f.querySelector('.ter-ui');
          if (box) box.remove(); else f.append(makeUI());
        });
        document.body.append(f);
      }
      const d = f.querySelector('.ter-float-dot');
      d.style.background = COLOR[color];
      d.title = tip || 'Torn Event reminder';
      return;
    }
    if (float) float.remove();
    const ic = iconOf(host);
    if (ic !== icon) {
      if (icon) icon.classList.remove('ter-tint', 'ter-red', 'ter-orange', 'ter-green');
      icon = ic;
    }
    host.classList.add('ter-host');
    icon.classList.add('ter-tint');
    ['red', 'orange', 'green'].forEach((c) => {
      host.classList.toggle('ter-' + c, c === color);
      icon.classList.toggle('ter-' + c, c === color);
    });
    let dot = host.querySelector(':scope > .ter-dot');
    if (color && S.showDot) {
      if (!dot) {
        dot = document.createElement('span');
        dot.className = 'ter-dot';
        host.append(dot);
      }
    } else if (dot) dot.remove();
  }

  // ------------------------------------------------------------- Command Center
  // When the author's private Command Center runs its own copy (the "events" plug-in),
  // this script removes what it drew and stops, so the clock never shows two lists.
  let off = false;
  function quiet() {
    if (off) return true;
    if ((' ' + (document.documentElement.getAttribute('data-occ-plugins') || '') + ' ').indexOf(' events ') === -1) return false;
    off = true;
    clearHost();
    document.querySelectorAll('.ter-ui, .ter-status, #ter-float, #ter-style').forEach((n) => n.remove());
    return true;
  }

  // ------------------------------------------------------------- main loop
  function update() {
    if (document.hidden || quiet()) return;
    const t = now();
    let best = null;
    const lines = [];
    status = [];
    Object.values(EV)
      .filter((ev) => ev.enabled)
      .map((ev) => ({ ev, st: stateOf(ev, t), ...times(ev) }))
      .filter((x) => x.st)
      .sort((a, b) => RANK[b.st] - RANK[a.st] || a.start - b.start)
      .forEach((x) => {
        if (!best || RANK[x.st] > RANK[best]) best = x.st;
        const text = t >= x.start
          ? (x.ev.kind === 'war' && !x.ev.warEnd ? `${x.ev.title} live` : `${x.ev.title} live, ${fmtLeft(x.end - t)} left`)
          : `${x.ev.title} in ${fmtLeft(x.start - t)}`;
        lines.push(text);
        status.push({ st: x.st, text });
      });
    paint(best, lines.join('\n'));
    mountUI();
  }

  // ------------------------------------------------------------- clock dropdown row
  // A new row under the time in Torn's clock dropdown: this month's events,
  // a checkbox each. Event times are Torn's, only the reminder windows are editable.
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const ui = { tab: 'month', gear: false, key: null }; // key: null | { step: 'found', list } | { step: 'new' }

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function fmtDay(sec) {
    const d = new Date(sec * 1000);
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
  }
  function fmtLen(sec) {
    const d = Math.round(sec / HOUR) / 24;
    return d >= 1 ? `${Math.round(d * 10) / 10}d` : `${Math.round(sec / HOUR)}h`;
  }

  // The view button cycles through these.
  const VIEWS = { next: 'Next event', month: "This month's events", year: "This year's events" };
  const VIEW_ORDER = ['next', 'month', 'year'];

  function listRows() {
    const t = now();
    const d = new Date(t * 1000);
    const from = ui.tab === 'year' ? Date.UTC(d.getUTCFullYear(), 0, 1) / 1000 : Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000;
    const to = ui.tab === 'year' ? Date.UTC(d.getUTCFullYear() + 1, 0, 1) / 1000 : Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / 1000;
    const rows = Object.values(EV)
      .map((ev) => ({ ev, ...times(ev) }))
      .filter((x) => x.start)
      .sort((a, b) => a.start - b.start);
    if (ui.tab === 'next') {
      // Whatever is live now, plus the next event to start.
      const live = rows.filter((x) => x.start <= t && x.end > t);
      const next = rows.find((x) => x.start > t);
      return live.concat(next ? [next] : []).map((x) => Object.assign(x, { carried: false }));
    }
    return rows
      .map((x) => Object.assign(x, { carried: x.start < from && x.end > t }))
      .filter((x) => (x.start >= from && x.start < to) || x.carried);
  }

  function shortDate(sec) {
    const d = new Date(sec * 1000);
    return `${d.getUTCDate()}/${d.getUTCMonth() + 1}`;
  }

  function rowHtml({ ev, start, end, carried }) {
    const t = now();
    const st = ev.enabled ? stateOf(ev, t) : null;
    const past = end <= t;
    const when = t >= start && t < end ? (ev.kind === 'war' && !ev.warEnd ? 'live' : `live, ${fmtLeft(end - t)} left`)
      : t < start ? `starts in ${fmtLeft(start - t)}` : 'ended';
    const from = carried ? `<span class="ter-tag">from ${MONTHS[new Date(start * 1000).getUTCMonth()]}</span>` : '';
    const days = shortDate(start) === shortDate(end - 1) ? shortDate(start) : `${shortDate(start)}-${shortDate(end)}`;
    const tip = `${ev.desc ? ev.desc + '\n' : ''}${fmtTct(start)} until ${fmtTct(end)} TCT\n${when}`;
    return `
      <label class="ter-ev${ev.enabled && !past ? '' : ' ter-off'}${past ? ' ter-past' : ''}" data-id="${esc(ev.id)}" title="${esc(tip)}">
        <input type="checkbox" data-f="enabled" ${ev.enabled && !past ? 'checked' : ''}${past ? ' disabled' : ''}>
        <span class="ter-sw${st ? ' ter-' + st + '-bg' : ''}"></span>
        <span class="ter-name">${esc(ev.title)}</span>${from}
        <span class="ter-when">${days}</span>
        ${ev.kind === 'custom' ? `<a href="#" class="ter-ico" data-act="c-edit" data-id="${esc(ev.id)}" title="Edit">✎</a><a href="#" class="ter-ico" data-act="c-del" data-id="${esc(ev.id)}" title="Delete">✕</a>` : ''}
      </label>`;
  }

  function keyHtml() {
    const msg = ui.keyMsg ? `<div class="${ui.keyErr ? 'ter-err' : 'ter-muted'}">${esc(ui.keyMsg)}</div>` : '';
    if (ui.key && ui.key.step === 'found') {
      return `<div class="ter-key">
        <div>Found ${ui.key.list.length > 1 ? 'these API keys' : 'an API key'} saved by another script. Use it?</div>
        ${ui.key.list.map((k, i) => `<div class="ter-row"><code>••••${esc(k.key.slice(-4))}</code><span class="ter-muted">${esc(k.where)}</span><button data-act="key-use" data-i="${i}">Use</button></div>`).join('')}
        <div class="ter-row"><button data-act="key-new">Use another</button><button data-act="key-cancel">Cancel</button></div>
        ${msg}</div>`;
    }
    if (ui.key && ui.key.step === 'new') {
      return `<div class="ter-key">
        <div>1. <a href="${KEY_PAGE}" target="_blank" rel="noopener">Open Torn's key page</a>, it is filled in for you, press <b>Create</b>.</div>
        <div>2. Copy the new key and paste it here:</div>
        <div class="ter-row"><input type="password" data-k="newkey" placeholder="16-character key" autocomplete="off" spellcheck="false"><button data-act="key-save">Save</button><button data-act="key-cancel">Cancel</button></div>
        ${msg}</div>`;
    }
    return apiKey()
      ? `<div class="ter-row">API key <code>••••${esc(apiKey().slice(-4))}</code><a href="#" data-act="key-change">change</a><a href="#" data-act="key-remove">remove</a></div>${msg}`
      : `<div class="ter-row"><button data-act="key-set">Set API key</button></div>${msg}`;
  }

  async function tryKey(key) {
    ui.keyMsg = 'Checking…';
    ui.keyErr = false;
    renderUI();
    try {
      await tornApi('user/calendar', key);
      await saveKey(key);
      ui.key = null;
      ui.keyMsg = 'Saved, encrypted.';
      S.lastFetch = 0;
      refreshFromApi(true);
    } catch (e) {
      ui.keyMsg = `That key did not work: ${e.message || e}`;
      ui.keyErr = true;
    }
    renderUI();
  }

  function gearHtml() {
    const isPda = PDA_KEY && PDA_KEY !== PDA_KEY_PLACEHOLDER;
    const src = { api: 'auto, API', calendar: 'auto, calendar page', manual: 'yours' }[S.startSource] || 'unknown';
    const status = S.keyBad ? '<span class="ter-err">Key rejected by Torn, set a new one.</span>'
      : S.lastError ? `<span class="ter-err">${esc(S.lastError)}</span>`
      : S.lastFetch ? `updated ${fmtDay(S.lastFetch)}` : 'not fetched';
    // The gear opens only the API key part (always open while no key is set);
    // the reminder settings below are always shown.
    const keyOpen = ui.gear || ui.key || (!isPda && !apiKey());
    return `
      <div class="ter-gear">
        ${keyOpen ? `
        ${isPda ? '' : keyHtml()}
        ${ui.key ? '' : `<div class="ter-muted">${status} · <a href="#" data-act="refresh">refresh</a>${isPda ? ' · PDA key' : ''}</div>`}
        ${ui.key || !S.warError ? '' : `<div class="ter-err">${esc(S.warError)}${isPda ? '' : ` <a href="${KEY_PAGE}" target="_blank" rel="noopener">New key</a>`}</div>`}
        <hr class="ter-hr">` : ''}
        <label>Your start <input type="text" class="ter-num ter-time" data-k="startTime" data-kind="time" inputmode="numeric" maxlength="5" placeholder="HH:MM" value="${esc(S.startTime || '')}"><span class="ter-muted">${esc(src)}${S.startSource === 'manual' ? ' · <a href="#" data-act="autostart">auto</a>' : ''}</span></label>
        <label><span class="ter-sw ter-red-bg"></span>Red <input type="text" class="ter-num" data-k="redHours" data-kind="hours" inputmode="decimal" value="${S.redHours}"> h before</label>
        <label><span class="ter-sw ter-orange-bg"></span>Orange <input type="text" class="ter-num" data-k="orangeHours" data-kind="hours" inputmode="decimal" value="${S.orangeHours}"> h before</label>
        <label><span class="ter-sw ter-green-bg"></span>Green <input type="text" class="ter-num" data-k="greenHours" data-kind="hours" inputmode="decimal" value="${S.greenHours}"> h before, 0 = at start</label>
        <label><input type="checkbox" data-k="showDot" ${S.showDot ? 'checked' : ''}> Dot on clock</label>
        <hr class="ter-hr">
      </div>`;
  }

  // ------------------------------------------------------------- own reminders
  // Name, then either one whole day or a start and end date with times (DD/MM/YY, TCT).
  // Plain themed text fields, no browser date or time pickers.
  function pad2(n) { return String(n).padStart(2, '0'); }
  function dateText(sec) { const d = new Date(sec * 1000); return `${pad2(d.getUTCDate())}/${pad2(d.getUTCMonth() + 1)}/${String(d.getUTCFullYear()).slice(2)}`; }
  function timeText(sec) { const d = new Date(sec * 1000); return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`; }

  function parseDate(v) {
    const m = /^(\d{1,2})[\/.\-](\d{1,2})(?:[\/.\-](\d{2}|\d{4}))?$/.exec(String(v || '').trim());
    if (!m) return null;
    const y = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : new Date().getUTCFullYear();
    const t = Date.UTC(y, +m[2] - 1, +m[1]) / 1000;
    const d = new Date(t * 1000);
    return d.getUTCDate() === +m[1] && d.getUTCMonth() === +m[2] - 1 ? t : null;
  }
  function parseTime(v) {
    const m = /^(\d{1,2})(?:[:.h](\d{2}))?$/.exec(String(v || '').trim());
    if (!m || +m[1] > 23 || +(m[2] || 0) > 59) return null;
    return +m[1] * HOUR + +(m[2] || 0) * 60;
  }

  function newForm(ev) {
    if (ev) {
      const allDay = ev.userStart % DAY === 0 && ev.userEnd - ev.userStart === DAY;
      return { id: ev.id, name: ev.title, allDay, from: dateText(ev.userStart), to: dateText(allDay ? ev.userEnd - DAY : ev.userEnd), fromT: timeText(ev.userStart), toT: timeText(ev.userEnd), err: '' };
    }
    const today = dateText(now());
    return { id: null, name: '', allDay: true, from: today, to: today, fromT: '', toT: '', err: '' };
  }

  const ICON_CAL = '<svg viewBox="0 0 16 16" width="13" height="13"><path fill="currentColor" d="M4 0h2v2h4V0h2v2h2.5c.8 0 1.5.7 1.5 1.5v11c0 .8-.7 1.5-1.5 1.5h-13C.7 16 0 15.3 0 14.5v-11C0 2.7.7 2 1.5 2H4V0Zm-2 6v8h12V6H2Zm2 2h2v2H4V8Zm3 0h2v2H7V8Zm3 0h2v2h-2V8Zm-6 3h2v2H4v-2Zm3 0h2v2H7v-2Z"/></svg>';
  const ICON_CLOCK = '<svg viewBox="0 0 16 16" width="13" height="13"><path fill="currentColor" d="M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0Zm0 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2Zm-1 2h2v3.6l2.7 2.7-1.4 1.4L7 8.4V4Z"/></svg>';
  const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

  // Themed pickers, drawn under the row of the field they belong to.
  function datePickerHtml(c) {
    const p = ui.pick;
    const sel = parseDate(ui.form[c]);
    const today = Math.floor(now() / DAY) * DAY;
    const first = Date.UTC(p.y, p.m, 1) / 1000;
    const lead = (new Date(first * 1000).getUTCDay() + 6) % 7; // Monday first
    const days = new Date(Date.UTC(p.y, p.m + 1, 0)).getUTCDate();
    let cells = '';
    for (let i = 0; i < lead; i++) cells += '<span></span>';
    for (let d = 1; d <= days; d++) {
      const t = first + (d - 1) * DAY;
      cells += `<a href="#" data-act="p-day" data-v="${t}" class="${t === sel ? 'sel' : ''}${t === today ? ' today' : ''}">${d}</a>`;
    }
    return `
      <div class="ter-pick">
        <div class="ter-pick-head"><a href="#" data-act="p-prev">‹</a><b>${MONTHS[p.m]} ${p.y}</b><a href="#" data-act="p-next">›</a></div>
        <div class="ter-cal">${WEEKDAYS.map((w) => `<i>${w}</i>`).join('')}${cells}</div>
      </div>`;
  }

  function timePickerHtml(c) {
    const cur = parseTime(ui.form[c]);
    const h = ui.pick.h != null ? ui.pick.h : cur != null ? Math.floor(cur / HOUR) : null;
    const mins = cur != null && ui.pick.h == null ? Math.floor((cur % HOUR) / 60) : null;
    let hours = '';
    for (let i = 0; i < 24; i++) hours += `<a href="#" data-act="p-hour" data-v="${i}" class="${i === h ? 'sel' : ''}">${pad2(i)}</a>`;
    let minutes = '';
    for (let i = 0; i < 60; i += 5) minutes += `<a href="#" data-act="p-min" data-v="${i}" class="${i === mins ? 'sel' : ''}">:${pad2(i)}</a>`;
    return `
      <div class="ter-pick">
        <div class="ter-muted">Hour</div><div class="ter-grid6">${hours}</div>
        <div class="ter-muted">Minute</div><div class="ter-grid6">${minutes}</div>
      </div>`;
  }

  function formHtml() {
    const f = ui.form;
    if (!f) return '<div class="ter-foot"><a href="#" data-act="c-add">+ Add custom event</a></div>';
    const open = (c) => ui.pick && ui.pick.c === c;
    const field = (c, ph, cls = '') => `<input type="text" class="${cls}" data-c="${c}" value="${esc(f[c])}" placeholder="${ph}" autocomplete="off" spellcheck="false">`;
    const date = (c) => `<span class="ter-fld">${field(c, 'DD/MM/YY', 'ter-date')}<a href="#" class="ter-fico${open(c) ? ' on' : ''}" data-act="p-open" data-c="${c}" title="Pick a date">${ICON_CAL}</a></span>`;
    const time = (c) => `<span class="ter-fld">${field(c, 'HH:MM', 'ter-tm')}<a href="#" class="ter-fico${open(c) ? ' on' : ''}" data-act="p-open" data-c="${c}" title="Pick a time">${ICON_CLOCK}</a></span>`;
    const picker = (cs) => {
      const c = cs.find(open);
      if (!c) return '';
      return /T$/.test(c) ? timePickerHtml(c) : datePickerHtml(c);
    };
    return `
      <div class="ter-form">
        <div class="ter-ftitle">${f.id ? 'Edit custom event' : 'Add custom event'}</div>
        ${field('name', 'Event name', 'ter-cname')}
        <div class="ter-seg">
          <button data-act="c-allday" class="${f.allDay ? 'on' : ''}">All day</button><button data-act="c-custom" class="${f.allDay ? '' : 'on'}">Custom time</button>
        </div>
        ${f.allDay
          ? `<div class="ter-row"><span class="ter-lbl">Day</span>${date('from')}</div>${picker(['from'])}`
          : `<div class="ter-row"><span class="ter-lbl">From</span>${date('from')}${time('fromT')}</div>${picker(['from', 'fromT'])}
        <div class="ter-row"><span class="ter-lbl">To</span>${date('to')}${time('toT')}</div>${picker(['to', 'toT'])}`}
        <div class="ter-muted">Times in TCT.</div>
        ${f.err ? `<div class="ter-err">${esc(f.err)}</div>` : ''}
        <div class="ter-row ter-right-row"><button data-act="c-cancel">Cancel</button><button data-act="c-save">${f.id ? 'Save' : 'Add'}</button></div>
      </div>`;
  }


  function saveForm() {
    const f = ui.form;
    const name = f.name.trim();
    const d1 = parseDate(f.from);
    const d2 = f.allDay ? d1 : parseDate(f.to || f.from);
    if (!name) return (f.err = 'Give it a name.');
    if (d1 == null || d2 == null) return (f.err = 'Dates as DD/MM/YY, for example 31/10/26.');
    let start;
    let end;
    if (f.allDay) {
      start = d1;
      end = d1 + DAY;
    } else {
      const t1 = parseTime(f.fromT);
      const t2 = parseTime(f.toT);
      if (t1 == null || t2 == null) return (f.err = 'Times as HH:MM, for example 18:30.');
      start = d1 + t1;
      end = d2 + t2;
    }
    if (end <= start) return (f.err = 'The end has to be after the start.');
    const id = f.id || 'u:' + now() + Math.random().toString(36).slice(2, 6);
    EV[id] = Object.assign(EV[id] || { enabled: true }, { id, title: name, kind: 'custom', userStart: start, userEnd: end });
    ui.form = null;
    saveEvents();
    update();
    return null;
  }

  function uiHtml() {
    const rows = listRows();
    return `
      <div class="ter-top">
        <span class="ter-tabs">
          <a href="#" data-act="view" class="on" title="Switch view">${VIEWS[ui.tab]} ▾</a>
        </span>
        <a href="#" data-act="gear" class="ter-cog${ui.gear ? ' on' : ''}" title="API key">⚙</a>
      </div>
      ${gearHtml()}
      <div class="ter-list">
        ${rows.length ? rows.map(rowHtml).join('') : `<div class="ter-muted">${Object.keys(EV).length ? 'Nothing to show.' : 'No events yet. Add an API key (⚙) or open the <a href="/calendar.php">calendar</a> once.'}</div>`}
      </div>
      ${formHtml()}`;
  }

  function makeUI() {
    const box = document.createElement('div');
    box.className = 'ter-ui';
    box.innerHTML = uiHtml();
    // Keep Torn from closing the dropdown while the row is used.
    ['click', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'pointerdown', 'pointerup', 'keydown'].forEach((type) =>
      box.addEventListener(type, (e) => {
        if (type === 'click') onUiClick(e);
        if (type === 'keydown' && e.key === 'Enter' && e.target.matches('[data-c]')) box.querySelector('[data-act="c-save"]')?.click();
        else if (type === 'keydown' && e.key === 'Enter' && e.target.matches('[data-k="newkey"]')) box.querySelector('[data-act="key-save"]')?.click();
        else if (type === 'keydown' && e.key === 'Enter' && e.target.matches('input')) e.target.blur();
        e.stopPropagation();
      }));
    box.addEventListener('change', (e) => { onUiChange(e); e.stopPropagation(); });
    return box;
  }

  // Torn's time stays the first row; due events go in the row under it.
  let status = [];
  function mountUI() {
    if (quiet()) return;
    const html = status.map((x) => `<div><span class="ter-sw ter-${x.st}-bg"></span>${esc(x.text)}</div>`).join('');
    document.querySelectorAll(TOOLTIP).forEach((tip) => {
      let row = tip.querySelector(':scope > .ter-status');
      if (!row) {
        row = document.createElement('div');
        row.className = 'ter-status';
        const time = tip.querySelector(':scope > p') || tip.firstElementChild;
        if (time) time.after(row); else tip.prepend(row);
      }
      if (row.innerHTML !== html) row.innerHTML = html;
      row.style.display = html ? '' : 'none';
      if (!tip.querySelector(':scope > .ter-ui')) tip.append(makeUI());
      fitTip(tip);
      requestAnimationFrame(() => fitTip(tip));
    });
  }

  // Torn places the clock dropdown for one short line. With the panel in it, it can run past the
  // right edge on a phone and make the page wider. Slide it back inside the screen.
  function fitTip(tip) {
    const r = tip.getBoundingClientRect();
    if (!r.width) return;
    const vw = document.documentElement.clientWidth;
    const pad = 4;
    const cur = parseFloat(tip.dataset.terDx) || 0;
    const left = r.left - cur;
    const right = r.right - cur;
    let dx = 0;
    if (right > vw - pad) dx = vw - pad - right;
    if (left + dx < pad) dx = pad - left;
    dx = Math.round(dx);
    if (dx === cur) return;
    tip.style.translate = dx ? `${dx}px 0` : '';
    tip.dataset.terDx = String(dx);
  }

  function renderUI() {
    if (document.hidden || quiet()) return;
    document.querySelectorAll('.ter-ui').forEach((box) => {
      // Never redraw under the user's fingers while a field is focused.
      if (box.contains(document.activeElement) && document.activeElement.matches('input:not([type=checkbox])')) return;
      const scroll = box.querySelector('.ter-list')?.scrollTop || 0;
      box.innerHTML = uiHtml();
      const list = box.querySelector('.ter-list');
      if (list) list.scrollTop = scroll;
    });
  }

  function onUiChange(e) {
    const el = e.target;
    if (el.dataset.c && ui.form) { ui.form[el.dataset.c] = el.value; return; } // kept until Add/Save
    const k = el.dataset.k;
    if (k) {
      if (k === 'newkey') return; // saved by the Save button
      if (el.type === 'checkbox') S[k] = el.checked;
      else if (el.dataset.kind === 'hours') S[k] = Math.max(0, parseFloat(String(el.value).replace(',', '.')) || 0);
      else if (el.dataset.kind === 'time') {
        const m = /^(\d{1,2})[:.h]?(\d{2})?$/.exec(el.value.trim());
        if (el.value.trim() && (!m || +m[1] > 23 || +(m[2] || 0) > 59)) { renderUI(); return; } // invalid: put the old value back
        S[k] = m ? `${m[1].padStart(2, '0')}:${m[2] || '00'}` : '';
      }
      else S[k] = el.value.trim();
      if (k === 'startTime') S.startSource = S.startTime ? 'manual' : '';
      saveSettings();
      el.blur();
      update();
      renderUI();
      return;
    }
    const row = el.closest('.ter-ev');
    const ev = row && EV[row.dataset.id];
    if (!ev) return;
    const f = el.dataset.f;
    if (f === 'enabled') ev.enabled = el.checked;
    saveEvents();
    el.blur();
    update();
    renderUI();
  }

  function onUiClick(e) {
    const el = e.target.closest('[data-act]');
    if (!el || el.matches('input')) return;
    e.preventDefault();
    const act = el.dataset.act;
    if (act === 'view') ui.tab = VIEW_ORDER[(VIEW_ORDER.indexOf(ui.tab) + 1) % VIEW_ORDER.length];
    else if (act === 'gear') { ui.gear = !ui.gear; if (!ui.gear) { ui.key = null; ui.keyMsg = ''; } }
    else if (act === 'refresh') refreshFromApi(true);
    else if (act === 'key-set' || act === 'key-change') {
      ui.keyMsg = '';
      const list = scanForKeys().filter((k) => k.key !== apiKey());
      ui.key = list.length ? { step: 'found', list } : { step: 'new' };
    } else if (act === 'key-use') { tryKey(ui.key.list[+el.dataset.i].key); return; }
    else if (act === 'key-new') { ui.key = { step: 'new' }; ui.keyMsg = ''; }
    else if (act === 'key-cancel') { ui.key = null; ui.keyMsg = ''; }
    else if (act === 'key-save') {
      const input = el.closest('.ter-key').querySelector('[data-k="newkey"]');
      const v = (input && input.value || '').trim();
      if (!KEY_RX.test(v)) { ui.keyMsg = 'A Torn key is 16 letters and numbers.'; ui.keyErr = true; }
      else { tryKey(v); return; }
    } else if (act === 'key-remove') { saveKey(''); ui.keyMsg = 'Key removed.'; ui.keyErr = false; }
    else if (act === 'autostart') { S.startSource = ''; saveSettings(); refreshFromApi(true); }
    else if (act === 'c-add') { ui.form = newForm(); ui.pick = null; }
    else if (act === 'c-edit') { ui.form = newForm(EV[el.dataset.id]); ui.pick = null; }
    else if (act === 'c-del') { delete EV[el.dataset.id]; if (ui.form && ui.form.id === el.dataset.id) ui.form = null; saveEvents(); update(); }
    else if (act === 'c-cancel') { ui.form = null; ui.pick = null; }
    else if (act === 'c-allday' || act === 'c-custom' || act === 'c-save' || act.startsWith('p-')) {
      // Typed values that have not fired a change event yet.
      el.closest('.ter-form').querySelectorAll('input[data-c]').forEach((i) => { ui.form[i.dataset.c] = i.value; });
      if (act === 'c-save') { ui.pick = null; saveForm(); }
      else if (act === 'c-allday' || act === 'c-custom') { ui.pick = null; ui.form.allDay = act === 'c-allday'; }
      else if (act === 'p-open') {
        const c = el.dataset.c;
        if (ui.pick && ui.pick.c === c) ui.pick = null;
        else {
          const d = new Date((parseDate(ui.form[c]) ?? now()) * 1000);
          ui.pick = { c, y: d.getUTCFullYear(), m: d.getUTCMonth(), h: null };
        }
      } else if (act === 'p-prev' || act === 'p-next') {
        const m = ui.pick.m + (act === 'p-next' ? 1 : -1);
        ui.pick.y += Math.floor(m / 12);
        ui.pick.m = (m + 12) % 12;
      } else if (act === 'p-day') {
        ui.form[ui.pick.c] = dateText(+el.dataset.v);
        // Keep the end on or after a newly picked start.
        if (ui.pick.c === 'from' && !((parseDate(ui.form.to) ?? 0) >= +el.dataset.v)) ui.form.to = ui.form.from;
        ui.pick = null;
      } else if (act === 'p-hour') {
        ui.pick.h = +el.dataset.v;
        const cur = parseTime(ui.form[ui.pick.c]);
        ui.form[ui.pick.c] = `${pad2(ui.pick.h)}:${pad2(cur != null ? Math.floor((cur % HOUR) / 60) : 0)}`;
      } else if (act === 'p-min') {
        const cur = parseTime(ui.form[ui.pick.c]);
        const h = ui.pick.h != null ? ui.pick.h : cur != null ? Math.floor(cur / HOUR) : 0;
        ui.form[ui.pick.c] = `${pad2(h)}:${pad2(+el.dataset.v)}`;
        ui.pick = null;
      }
    }
    else return;
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    renderUI();
  }

  // ------------------------------------------------------------- styles
  function addStyles() {
    const css = `
      .ter-host { position: relative; }
      .ter-red { --ter: ${COLOR.red}; }
      .ter-orange { --ter: ${COLOR.orange}; }
      .ter-green { --ter: ${COLOR.green}; }
      .ter-tint.ter-red, .ter-tint.ter-orange, .ter-tint.ter-green {
        color: var(--ter) !important;
        filter: drop-shadow(0 0 3px var(--ter));
      }
      .ter-tint.ter-red *:not([fill="none"]), .ter-tint.ter-orange *:not([fill="none"]), .ter-tint.ter-green *:not([fill="none"]),
      svg.ter-tint.ter-red:not([fill="none"]), svg.ter-tint.ter-orange:not([fill="none"]), svg.ter-tint.ter-green:not([fill="none"]) { fill: var(--ter) !important; }
      .ter-tint.ter-red [stroke]:not([stroke="none"]), .ter-tint.ter-orange [stroke]:not([stroke="none"]), .ter-tint.ter-green [stroke]:not([stroke="none"]) { stroke: var(--ter) !important; }
      .ter-tint.ter-red stop, .ter-tint.ter-orange stop, .ter-tint.ter-green stop { stop-color: var(--ter) !important; }
      .ter-dot {
        position: absolute; top: -2px; right: -2px; width: 7px; height: 7px; border-radius: 50%;
        background: var(--ter); box-shadow: 0 0 0 1px rgba(0,0,0,.6); pointer-events: none; z-index: 5;
      }
      /* No floating dot on pages without Torn's own layout (scheduled maintenance). */
      html:not(:has(#mainContainer,#header-root,#sidebarroot,#chatRoot)) #ter-float { display: none !important; }
      #ter-float { position: fixed; right: 10px; bottom: 10px; z-index: 2147483646; display: flex; flex-direction: column-reverse; align-items: flex-end; gap: 6px; }
      #ter-float .ter-float-dot { width: 14px; height: 14px; border-radius: 50%; cursor: pointer; box-shadow: 0 0 6px rgba(0,0,0,.7); }
      #ter-float .ter-ui { background: var(--default-bg-panel-color, #333); border-radius: 6px; padding: 6px 8px; box-shadow: 0 2px 12px rgba(0,0,0,.6); }

      /* Torn sizes the clock tooltip for one line of text: let it grow around the new rows and sit on top. */
      ${TOOLTIP}:has(.ter-ui) {
        height: auto !important; max-height: none !important; min-height: 0 !important;
        width: auto !important; max-width: none !important; overflow: visible !important;
        z-index: 2147483000 !important;
      }
      ${TOOLTIP} .ter-ui, ${TOOLTIP} .ter-status { position: relative; z-index: 1; }
      .ter-status { white-space: nowrap; margin-top: 3px; font-size: 11px; line-height: 1.4; text-align: left; color: var(--default-color, #ddd); }
      .ter-status .ter-sw { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 4px; vertical-align: middle; }
      .ter-status .ter-red-bg { background: ${COLOR.red}; }
      .ter-status .ter-orange-bg { background: ${COLOR.orange}; }
      .ter-status .ter-green-bg { background: ${COLOR.green}; }
      .ter-ui {
        margin-top: 6px; padding-top: 6px;
        border-top: 1px solid var(--divider-dark-color, #222); box-shadow: inset 0 1px 0 var(--divider-light-color, #474747);
        width: 250px; max-width: calc(100vw - 32px); text-align: left; color: var(--default-color, #ddd); cursor: default;
        font-size: 11px; line-height: 1.4; white-space: normal; filter: none !important;
      }
      .ter-ui a { color: var(--default-blue-color, #74c0fc); text-decoration: none; cursor: pointer; }
      .ter-ui a:hover { color: var(--default-blue-hover-color, #a5d8ff); }
      .ter-ui .ter-top { display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px; }
      .ter-ui .ter-tabs a { color: var(--default-content-title-color, #999); margin-right: 8px; }
      .ter-ui .ter-tabs a.on { color: var(--tabs-color, #fff); text-shadow: var(--tabs-text-shadow, 0 0 2px #000); font-weight: bold; }
      .ter-ui .ter-cog { color: var(--default-content-title-color, #999); font-size: 13px; }
      .ter-ui .ter-cog.on, .ter-ui .ter-cog:hover { color: var(--default-white-color, #fff); }
      .ter-ui .ter-list { max-height: 260px; overflow-y: auto; display: flex; flex-direction: column; gap: 1px; }
      /* Torn's header dropdown scrollbar colors */
      .ter-ui .ter-list {
        scrollbar-width: thin;
        scrollbar-color: var(--appheader-dropdown-list-scrollbar-thumb-color, #666) var(--appheader-dropdown-list-scrollbar-track-color, #222);
      }
      .ter-ui .ter-list::-webkit-scrollbar { width: 6px; }
      .ter-ui .ter-list::-webkit-scrollbar-track { background: var(--appheader-dropdown-list-scrollbar-track-color, #222); border-radius: 3px; }
      .ter-ui .ter-list::-webkit-scrollbar-thumb { background: var(--appheader-dropdown-list-scrollbar-thumb-color, #666); border-radius: 3px; }
      .ter-ui .ter-ev {
        display: flex; align-items: center; gap: 5px; cursor: pointer; padding: 3px 5px;
        background: var(--default-bg-panel-color, #333); border-bottom: 1px solid var(--panel-border-bottom-color, #3b3b3b);
      }
      .ter-ui .ter-ev:hover { background: var(--default-bg-panel-active-color, #444); }
      .ter-ui .ter-off { opacity: .5; }
      .ter-ui .ter-past { cursor: default; }
      .ter-ui .ter-past input[type=checkbox] { cursor: default; }
      .ter-ui .ter-past .ter-name, .ter-ui .ter-past .ter-when { text-decoration: line-through; }
      /* Torn-style checkbox instead of the browser's */
      .ter-ui input[type=checkbox] {
        -webkit-appearance: none; appearance: none; position: relative; margin: 0; flex: none;
        width: 12px; height: 12px; border-radius: 2px; cursor: pointer;
        border: 1px solid var(--checkbox-border-color, #aaa); background: var(--input-background-color, #000);
      }
      .ter-ui input[type=checkbox]:hover { border-color: var(--checkbox-hover-border-color, #fff); }
      .ter-ui input[type=checkbox]:checked::after {
        content: ''; position: absolute; left: 3px; top: 0; width: 3px; height: 7px;
        border: solid var(--checkbox-color, #ddd); border-width: 0 2px 2px 0; transform: rotate(45deg);
      }
      .ter-ui input[type=checkbox]:checked:hover::after { border-color: var(--checkbox-hover-color, #fff); }
      .ter-ui input[type=checkbox]:disabled { border-color: var(--checkbox-disabled-border-color, #555); cursor: default; }
      .ter-ui .ter-name { font-weight: bold; color: var(--default-color, #ddd); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .ter-ui .ter-when { margin-left: auto; padding-left: 6px; color: var(--default-content-title-color, #999); white-space: nowrap; }
      .ter-ui input[type=text], .ter-ui input[type=password] {
        color: var(--input-color, #fff); background: var(--input-background-color, linear-gradient(0deg, #111 0%, #000 100%));
        border: 1px solid var(--input-border-color, #444); border-radius: 5px; padding: 2px 5px;
        font-size: 11px; box-sizing: border-box; min-width: 0; height: 22px; outline: none;
      }
      .ter-ui input[type=text]:hover, .ter-ui input[type=password]:hover:hover {
        border-color: var(--input-hover-border-color, #666); box-shadow: var(--input-hover-box-shadow, 0 0 2px #ffffff40);
      }
      .ter-ui input[type=text]:focus, .ter-ui input[type=password]:focus:focus {
        border-color: var(--input-focus-border-color, #1864ab80); box-shadow: var(--input-focus-box-shadow, 0 0 2px #1c7ed6a6);
      }
      .ter-ui .ter-gear input[type=text].ter-num { flex: none; width: 44px; text-align: center; }
      .ter-ui .ter-gear input[type=text].ter-time { width: 52px; }
      .ter-ui input::-ms-reveal, .ter-ui input::-ms-clear { display: none; }
      .ter-ui input:-webkit-autofill { -webkit-text-fill-color: var(--input-color, #fff); box-shadow: 0 0 0 30px #000 inset; }
      .ter-ui input::placeholder { color: var(--input-disabled-color, #666); }
      .ter-ui button {
        color: var(--btn-color, #eee); text-shadow: var(--btn-text-shadow, 0 0 5px #000);
        background: var(--btn-background, linear-gradient(180deg, #111 0%, #555 25%, #333 60%, #333 78%, #111 100%));
        border: var(--btn-border, 1px solid #111); border-radius: 5px; padding: 0 10px; height: 22px;
        font-size: 11px; font-weight: bold; text-transform: uppercase; cursor: pointer;
      }
      .ter-ui button:hover {
        color: var(--btn-hover-color, #fff); text-shadow: var(--btn-hover-text-shadow, 0 0 5px #ffffff40);
        background: var(--btn-hover-background, linear-gradient(180deg, #333 0%, #777 25%, #333 59%, #666 78%, #333 100%));
      }
      .ter-ui button:active {
        color: var(--btn-active-color, #ddd); background: var(--btn-active-background, linear-gradient(180deg, #000 0%, #333 100%));
        box-shadow: var(--btn-active-box-shadow, inset 0 -1px 0 #ffffff12);
      }
      .ter-ui .ter-gear { display: flex; flex-direction: column; gap: 5px; padding: 6px; margin-bottom: 4px; background: var(--default-bg-panel-color, #333); }
      .ter-ui .ter-gear label { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
      .ter-ui .ter-gear input[type=password], .ter-ui .ter-gear input[type=text] { flex: 1; }
      .ter-ui .ter-tag { font-size: 10px; color: var(--default-full-text-color, #ccc); background: var(--default-bg-gray-color, rgba(221,221,221,.15)); border-radius: 3px; padding: 0 4px; white-space: nowrap; }
      .ter-ui .ter-sw { display: inline-block; flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--default-gray-e4-color, #444); }
      .ter-ui .ter-red-bg { background: ${COLOR.red}; }
      .ter-ui .ter-orange-bg { background: ${COLOR.orange}; }
      .ter-ui .ter-green-bg { background: ${COLOR.green}; }
      .ter-ui .ter-muted { color: var(--default-content-title-color, #999); }
      .ter-ui .ter-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
      .ter-ui .ter-key { display: flex; flex-direction: column; gap: 5px; }
      .ter-ui .ter-key input[type=password] { flex: 1; }
      .ter-ui code { color: var(--default-color, #ddd); }
      .ter-ui .ter-hr { border: 0; height: 0; width: 100%; margin: 2px 0; border-top: 1px solid var(--divider-dark-color, #222); border-bottom: 1px solid var(--divider-light-color, #474747); }
      .ter-ui .ter-foot { margin-top: 5px; }
      .ter-ui .ter-ico { color: var(--default-content-title-color, #999); padding: 0 1px; }
      .ter-ui .ter-ico:hover { color: var(--default-white-color, #fff); }
      .ter-ui .ter-form { display: flex; flex-direction: column; gap: 5px; margin-top: 5px; padding: 6px; background: var(--default-bg-panel-color, #333); }
      .ter-ui .ter-form input.ter-cname { width: 100%; }
      .ter-ui .ter-form input.ter-date { width: 74px; text-align: center; }
      .ter-ui .ter-form input.ter-tm { width: 52px; text-align: center; }
      .ter-ui .ter-lbl { width: 32px; color: var(--default-content-title-color, #999); }
      .ter-ui .ter-right-row { justify-content: flex-end; }
      .ter-ui .ter-seg { display: flex; }
      .ter-ui .ter-seg button { flex: 1; border-radius: 0; }
      .ter-ui .ter-seg button:first-child { border-radius: 5px 0 0 5px; }
      .ter-ui .ter-seg button:last-child { border-radius: 0 5px 5px 0; }
      .ter-ui .ter-seg button.on {
        color: var(--btn-active-color, #ddd); background: var(--btn-active-background, linear-gradient(180deg, #000 0%, #333 100%));
        box-shadow: var(--btn-active-box-shadow, inset 0 -1px 0 #ffffff12);
      }
      .ter-ui .ter-ftitle { font-weight: bold; color: var(--default-color, #ddd); }
      .ter-ui .ter-fld { position: relative; display: inline-flex; align-items: center; }
      .ter-ui .ter-fld input { padding-right: 20px !important; }
      .ter-ui .ter-fico { position: absolute; right: 5px; top: 50%; transform: translateY(-50%); display: flex; color: var(--default-content-title-color, #999); }
      .ter-ui .ter-fico:hover, .ter-ui .ter-fico.on { color: var(--default-white-color, #fff); }
      .ter-ui .ter-form input.ter-date { width: 86px; }
      .ter-ui .ter-form input.ter-tm { width: 64px; }
      .ter-ui .ter-pick { background: var(--default-bg-panel-active-color, #444); border: 1px solid var(--divider-dark-color, #222); border-radius: 5px; padding: 5px; display: flex; flex-direction: column; gap: 3px; }
      .ter-ui .ter-pick-head { display: flex; justify-content: space-between; align-items: center; }
      .ter-ui .ter-pick-head a { padding: 0 6px; font-size: 14px; color: var(--default-color, #ddd); }
      .ter-ui .ter-cal, .ter-ui .ter-grid6 { display: grid; gap: 2px; text-align: center; }
      .ter-ui .ter-cal { grid-template-columns: repeat(7, 1fr); }
      .ter-ui .ter-grid6 { grid-template-columns: repeat(6, 1fr); }
      .ter-ui .ter-cal i { font-style: normal; color: var(--default-content-title-color, #999); font-size: 10px; }
      .ter-ui .ter-cal a, .ter-ui .ter-grid6 a { color: var(--default-color, #ddd); border-radius: 3px; padding: 2px 0; }
      .ter-ui .ter-cal a:hover, .ter-ui .ter-grid6 a:hover { background: var(--default-bg-panel-color, #333); color: var(--default-white-color, #fff); }
      .ter-ui .ter-cal a.today { box-shadow: inset 0 0 0 1px var(--default-content-title-color, #999); }
      .ter-ui .ter-cal a.sel, .ter-ui .ter-grid6 a.sel { background: var(--default-blue-dark-color, #00a9f9); color: #fff; }
      .ter-ui .ter-err { color: var(--default-red-color, #e54c19); }
    `;
    const style = document.createElement('style');
    style.id = 'ter-style';
    style.textContent = css;
    document.head.append(style);
  }

  // ------------------------------------------------------------- start
  function init() {
    addStyles();
    // Keep tabs in sync when settings change elsewhere.
    window.addEventListener('storage', (e) => {
      if (e.key === K_SETTINGS) S = Object.assign({}, DEFAULTS, load(K_SETTINGS, {}));
      if (e.key === K_EVENTS) EV = load(K_EVENTS, {});
      if (e.key === K_APIKEY_ENC) loadKey().then(() => { update(); renderUI(); });
      if (e.key === K_SETTINGS || e.key === K_EVENTS) { update(); renderUI(); }
    });
    // The dropdown is drawn by Torn when the clock opens, so add the row as soon as it appears.
    let queued = false;
    new MutationObserver(() => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => { queued = false; mountUI(); });
    }).observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', () => document.querySelectorAll(TOOLTIP).forEach((t) => t.querySelector(':scope > .ter-ui') && fitTip(t)));
    watchCalendar();
    update();
    setInterval(update, TICK_MS);
    setInterval(renderUI, 60 * 1000);
    // First API call after 5 s: the Command Center (if installed) marks the page by then.
    loadKey().then(() => setTimeout(() => { refreshFromApi(false); refreshWar(false); }, 5000));
    setInterval(() => { refreshFromApi(false); refreshWar(false); }, 5 * 60 * 1000);
    // Timers skip hidden tabs; catch up when the tab is shown again.
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      update();
      renderUI();
      refreshFromApi(false);
      refreshWar(false);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
