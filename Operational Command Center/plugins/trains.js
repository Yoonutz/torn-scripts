// Company trains pill: the count of trains in the company bank, next to the OCC icon.
// GET company/profile, field profile.trains (director key, Limited or higher). Max 20 is fixed.
// Torn adds the daily trains with the company update (18:04-18:10 TCT, UTC, no DST, later for some
// company types), so calls at 18:10, 18:20 and 18:40 TCT, a 12h safety net, a call after training on the company page, or on click.
// No timed call while the tab is hidden; it catches up when the tab is back.

const KEY_TRAINS = 'occ.trains';
const KEY_TRAINS_LOCK = 'occ.trains.lock';
const TRAINS_MAX = 20;
// Checks after the company update, as ms after UTC midnight. One call at 18:07 came before the Oil
// Rig report (18:09 TCT) and showed 0 until the next morning.
const TRAINS_GRANTS = [18 * 60 + 10, 18 * 60 + 20, 18 * 60 + 40].map((m) => m * 60000);
const TRAINS_SAFETY = 12 * 3600 * 1000;
const TRAINS_RETRY = 10 * 60000;
const TRAINS_AFTER_TRAIN = 4000;
// After the confirm click (the real train): soon, then once more after Torn's API cache (~30 s).
export const TRAINS_AFTER_CONFIRM = [3000, 35000, 65000];
const TRAINS_PAGE_WINS = 2 * 60000; // the company page count beats an API reply this long after it is read
const TRAINS_CONFIRM_WAIT = 60000; // a confirm click counts this long after a Train click
const TRAINS_COOLDOWN = 30000;
const TRAINS_LOCK_MS = 30000;
const TRAINS_STOP = [1, 2, 16, 18];

let kit = null;
let trains = null;
let trainsBusy = false;
let trainsTimer = 0;

// Torn City Time (UTC), so the shown times never move with local daylight saving.
function hhmm(ts) {
  const d = new Date(ts);
  return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0') + ' TCT';
}

function ago(ts) {
  const m = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (m < 1) return 'just now';
  if (m < 60) return m + 'm ago';
  return Math.floor(m / 60) + 'h ' + (m % 60) + 'm ago';
}

function keyTail(k) {
  return String(k).slice(-4);
}

// Latest check time at or before now.
export function lastGrant(now) {
  const day = 86400000;
  const d = Math.floor(now / day) * day;
  const past = TRAINS_GRANTS.map((g) => d + g).filter((g) => g <= now);
  return past.length ? past[past.length - 1] : d - day + TRAINS_GRANTS[TRAINS_GRANTS.length - 1];
}

// First check time after now.
export function nextGrant(now) {
  const day = 86400000;
  const d = Math.floor(now / day) * day;
  const next = TRAINS_GRANTS.map((g) => d + g).filter((g) => g > now);
  return next.length ? next[0] : d + day + TRAINS_GRANTS[0];
}

// A key that ever got a count is a director's key, so a later "not a director" reply was a hiccup.
function hadCount(c) {
  return !!c && typeof c.n === 'number';
}

// When the next automatic refresh is due (ms timestamp), or Infinity when it never is.
function nextAt(c, key) {
  if (!c || typeof c.tried !== 'number' || c.kh !== keyTail(key)) return 0;
  if (c.bad) return Infinity;
  if (c.none) return hadCount(c) ? 0 : c.tried + 86400000;
  const now = Date.now();
  if (c.tried < lastGrant(now)) return 0;
  let at = Math.min(nextGrant(now), c.tried + TRAINS_SAFETY);
  if (c.retry) at = Math.min(at, c.tried + TRAINS_RETRY);
  return at;
}

function schedule() {
  clearTimeout(trainsTimer);
  const key = kit.tornKey();
  if (!key) return;
  const at = nextAt(kit.store.get(KEY_TRAINS, null), key);
  if (at === Infinity) return;
  // Cap the wait so a sleeping laptop or throttled tab re-checks reasonably soon.
  const wait = Math.min(Math.max(5000, at - Date.now()), 3600000);
  trainsTimer = setTimeout(() => {
    // Hidden tab: no call now; the visibility handler catches up when the tab is back.
    if (document.hidden) return;
    refresh(false).then(schedule);
  }, wait);
}

function tipText() {
  const t = trains || {};
  if (t.nokey) return 'Company trains · ' + t.err;
  const parts = ['Company trains' + (typeof t.n === 'number' ? ' ' + t.n + ' / ' + TRAINS_MAX : '')];
  parts.push(typeof t.ts === 'number' ? 'refreshed ' + hhmm(t.ts) + ' (' + ago(t.ts) + ')' : 'not refreshed yet');
  if (t.err) parts.push(t.err);
  if (typeof t.n === 'number' && t.n >= TRAINS_MAX) parts.push('FULL: daily trains are being lost');
  const key = kit.tornKey();
  const at = key ? nextAt(t, key) : Infinity;
  if (at !== Infinity) parts.push('next ' + hhmm(Math.max(Date.now(), at)));
  parts.push('click to refresh');
  return parts.join(' · ');
}

// extra: a pill not in the page yet (the shell appends it after badge() returns), which
// querySelectorAll cannot see. Without it a rebuilt pill stayed empty until the next refresh.
function paint(extra) {
  const has = !!trains && typeof trains.n === 'number';
  const n = has ? trains.n : -1;
  const html = '<span class="n">' + (has ? n : '?') + '</span><span class="s">/</span><span class="m">' + TRAINS_MAX + '</span>';
  const tip = tipText();
  const pills = Array.from(document.querySelectorAll('.occ-trains'));
  if (extra && pills.indexOf(extra) === -1) pills.push(extra);
  pills.forEach((p) => {
    p.classList.toggle('full', n >= TRAINS_MAX);
    p.classList.toggle('hot', n > 0 && n < TRAINS_MAX);
    p.classList.toggle('stale', !has || !!(trains && trains.err));
    p.classList.toggle('busy', trainsBusy);
    p.classList.toggle('occ-none', !!(trains && trains.none) && !has);
    if (p.innerHTML !== html) p.innerHTML = html;
    if (p.getAttribute('data-tip') !== tip) p.setAttribute('data-tip', tip);
  });
  kit.tip.update(tip);
}

// Torn sometimes answers a director's key without the trains count (or with error 6/7), e.g. around
// the company update. Hiding the pill on that kept it empty for a whole day, so once a key has had a
// count, keep showing it and retry in 10 minutes instead.
function notDirector(rec) {
  if (hadCount(rec)) {
    rec.err = 'Torn sent no trains count, showing the last one';
    rec.retry = true;
  } else {
    rec.none = true;
  }
}

async function refresh(manual, pill, force) {
  const say = (t, bad) => {
    if (manual) kit.toast.show(pill || document.querySelector('.occ-trains'), t, bad);
  };
  if (trainsBusy) {
    say('Still refreshing. Give it a few seconds.');
    return;
  }
  const key = kit.tornKey();
  const cur = kit.store.get(KEY_TRAINS, null);
  if (!key) {
    trains = Object.assign({}, cur || {}, { nokey: true, err: 'Set your Torn key in Setup' });
    paint();
    say('No Torn key yet. Open the Command Center, tap Setup and paste your key.', true);
    return;
  }
  const kh = keyTail(key);
  const now = Date.now();
  const same = !!cur && cur.kh === kh;
  if (manual) {
    if (same && now - cur.tried < TRAINS_COOLDOWN) {
      const last = typeof cur.n === 'number' && !cur.err ? cur.n + ' / ' + TRAINS_MAX : cur.err || 'no value yet';
      say('Refreshed ' + Math.round((now - cur.tried) / 1000) + 's ago (' + last + '). You can refresh again in ' + Math.ceil((TRAINS_COOLDOWN - (now - cur.tried)) / 1000) + 's.', !!cur.err);
      return;
    }
  } else {
    if (!force && Date.now() < nextAt(cur, key)) {
      trains = cur;
      paint();
      return;
    }
    // Another Torn tab is already fetching: skip, the storage event will bring its result.
    if (now - kit.store.get(KEY_TRAINS_LOCK, 0) < TRAINS_LOCK_MS) return;
  }
  kit.store.set(KEY_TRAINS_LOCK, now);
  trainsBusy = true;
  paint();
  say('Refreshing…');
  const rec = { n: same ? cur.n : undefined, ts: same ? cur.ts : undefined, page: same ? cur.page : undefined, tried: now, kh: kh };
  let net = false;
  try {
    const j = await kit.torn('company/profile');
    if (j.profile && typeof j.profile.trains === 'number') {
      rec.n = pickCount(same ? cur : null, j.profile.trains, Date.now());
      rec.ts = Date.now();
    } else if (j.profile) {
      // Not a company director: hide the pill and only look again once a day.
      notDirector(rec);
    } else {
      rec.err = 'Unexpected reply from Torn';
    }
  } catch (e) {
    if (e instanceof kit.TornApiError) {
      if (e.code === 6 || e.code === 7) {
        // Not in a company (wrong ID / ID-entity relation): same as not a director.
        notDirector(rec);
      } else {
        rec.err = e.code === 16 ? 'Key access level too low (needs Limited or higher)' : e.message;
        if (TRAINS_STOP.indexOf(e.code) !== -1) rec.bad = true;
        if (e.code === 5) rec.retry = true;
      }
    } else if (/^Unexpected reply/.test(e.message)) {
      rec.err = e.message;
    } else {
      net = true;
      rec.retry = true;
      rec.err = 'Refresh failed: ' + (e && e.message ? e.message : 'error');
    }
  } finally {
    trainsBusy = false;
    kit.store.set(KEY_TRAINS, rec);
    kit.store.del(KEY_TRAINS_LOCK);
    trains = rec;
    paint();
    schedule();
  }
  if (rec.err) {
    say(rec.err + (net ? '. If Tampermonkey asked about api.torn.com, choose Always allow, then click again.' : ''), true);
  } else if (rec.none) {
    say('No company trains: this key is not a company director.');
  } else {
    say('Company trains: ' + rec.n + ' / ' + TRAINS_MAX + (rec.n >= TRAINS_MAX ? '. Full: daily trains are being lost.' : '.'));
  }
}

// Torn's own count on the company page: "Trains: <span class="trains">4</span> / 20".
export function pageCount(text) {
  const t = String(text == null ? '' : text).trim();
  return /^\d+$/.test(t) ? parseInt(t, 10) : null;
}

// The Torn API can answer with a cached count for a while after a train, so a count read from the
// company page shortly before stays.
export function pickCount(cur, apiN, now) {
  if (cur && typeof cur.n === 'number' && typeof cur.page === 'number' && now - cur.page < TRAINS_PAGE_WINS) return cur.n;
  return apiN;
}

// On the company page, copy Torn's own trains count into the pill when it changes (no API call).
function readPage() {
  if (!/companies\.php/.test(location.pathname)) return;
  const el = document.querySelector('.details-wrap span.trains');
  const n = el ? pageCount(el.textContent) : null;
  if (n === null) return;
  const cur = kit.store.get(KEY_TRAINS, null);
  if (cur && cur.n === n && !cur.err && !cur.none) return;
  const key = kit.tornKey();
  const rec = Object.assign({}, cur || {}, { n: n, ts: Date.now(), page: Date.now() });
  if (key) rec.kh = keyTail(key);
  delete rec.err;
  delete rec.retry;
  delete rec.none;
  delete rec.nokey;
  kit.store.set(KEY_TRAINS, rec);
  trains = rec;
  paint();
}

function makePill(k) {
  const p = k.el('span', 'occ-trains');
  p.setAttribute('role', 'button');
  p.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    kit.tip.hide();
    refresh(true, p);
  });
  p.addEventListener('mouseenter', () => kit.tip.show(p, tipText()));
  p.addEventListener('mouseleave', () => kit.tip.hide());
  return p;
}

function start(k) {
  kit = k;
  trains = kit.store.get(KEY_TRAINS, null);
  paint();
  if (!document.hidden) refresh(false).then(schedule);
  // Background tabs get their timers throttled: check again when the tab comes back.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refresh(false).then(schedule);
  });
  addEventListener('storage', (e) => {
    if (e.key !== KEY_TRAINS) return;
    trains = kit.store.get(KEY_TRAINS, null);
    paint();
    schedule();
  });
  // Torn redraws the company page after a train: follow its own Trains count.
  if (/companies\.php/.test(location.pathname)) {
    readPage();
    let queued = false;
    new MutationObserver(() => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        readPage();
      });
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  }
  // Training an employee spends trains. Torn asks to confirm after the Train click, and only the
  // confirm click trains, so refresh a few seconds after each of the two clicks, and once more after
  // the confirm. Only listens, never clicks.
  let armed = 0;
  let timers = [];
  const later = (list) => {
    timers.forEach(clearTimeout);
    timers = list.map((ms) => setTimeout(() => refresh(false, null, true).then(schedule), ms));
  };
  document.addEventListener(
    'click',
    (e) => {
      if (!/companies\.php/.test(location.pathname)) return;
      const b = e.target && e.target.closest ? e.target.closest('button,a,input[type="button"],input[type="submit"]') : null;
      if (!b || b.closest('#occ-root')) return;
      const kind = trainClick({ text: b.textContent || b.value || '', inConfirm: !!b.closest('.train-info'), inRow: !!b.closest('ul.employee-list li[data-user]') }, armed, Date.now());
      if (kind === 'train') {
        armed = Date.now() + TRAINS_CONFIRM_WAIT;
        later([TRAINS_AFTER_TRAIN]);
      } else if (kind === 'confirm') {
        armed = 0;
        later(TRAINS_AFTER_CONFIRM);
      }
    },
    true
  );
}

// What a click on the company page means for the trains count: 'train' (a Train button),
// 'confirm' (a click in the confirm box, or in the employee rows before armedUntil) or null.
export function trainClick(c, armedUntil, now) {
  if (c.inConfirm) return 'confirm';
  if (/\btrain/i.test(c.text)) return 'train';
  if (now < armedUntil && c.inRow) return 'confirm';
  return null;
}

export default {
  id: 'trains',
  label: 'Trains',
  about: 'Company trains count next to the OCC icon.',
  access: 'limited',
  start,
  // Shell asks for a fresh pill whenever it (re)builds a badge slot (page load, Torn redrawing the
  // name row, phone dock), so it is filled here before it goes in the page.
  badge(k) {
    const p = makePill(k);
    if (kit) paint(p);
    return p;
  },
  css: `
    .occ-trains{all:unset;box-sizing:border-box;position:relative;display:inline-flex!important;align-items:center;flex:none;height:13px;margin:0 0 0 3px;padding:0 3px;background:#1f1f1f;border:1px solid #3a3a3a;border-radius:3px;font:700 9px/1 Verdana,Arial,sans-serif;color:#8a8a8a;white-space:nowrap;vertical-align:middle;cursor:pointer;-webkit-tap-highlight-color:transparent;user-select:none}
    .occ-trains .n{color:#d6d6d6}
    .occ-trains .s{margin:0 2px;font-weight:400;color:#8a8a8a}
    .occ-trains .m{font-weight:400;color:#8a8a8a}
    .occ-trains .s,.occ-trains .m{display:none}
    .occ-dock .occ-trains .s,.occ-dock .occ-trains .m,.occ-badges.occ-float .occ-trains .s,.occ-badges.occ-float .occ-trains .m{display:inline}
    .occ-dock .occ-trains{margin:0 0 0 6px;height:16px;padding:0 6px;font-size:11px}
    .occ-badges.occ-float .occ-trains{margin:0}
    .occ-trains.hot{border-color:#6b5a26}
    .occ-trains.hot .n{color:#f2c14e}
    .occ-trains.full{border-color:#7a2f2b}
    .occ-trains.full .n{color:#e5534b}
    .occ-trains.stale{opacity:.55}
    .occ-trains.occ-none{display:none!important}
    .occ-trains.busy{animation:occ-tpulse 1s ease-in-out infinite}
    @keyframes occ-tpulse{50%{opacity:.35}}
  `,
};
