// Paid trains: how many paid trains each employee has left. Replaces the Company Training Companion
// and its Google Sheet. Everything Torn knows comes from the Torn API:
//   company/news cat=training  trains given (the news links carry the XID, so renames don't matter)
//   user/events                "You were sent $X from <employee>": payments
//   company/employees          names and ids
// The only state Torn does not keep is the ledger: confirmed payments, price per train, start
// balances and who is trained for free (pro bono). It lives on the private runner (/data/paid), one document per
// player, so phone and PC show the same numbers; Tampermonkey storage keeps a copy.
// No timed calls: it syncs when the company page or the tab opens, when a Torn tab comes back, and
// a few seconds after a Train click on the company page (it only listens to that click).
import { RUNNER } from '../../occ-kit/core/ai.js';

const KEY_LEDGER = 'occ.paid.ledger';
const KEY_NEWS = 'occ.paid.news';
const KEY_EV = 'occ.paid.ev';
const KEY_EMPS = 'occ.paid.emps';
const KEY_LOCK = 'occ.paid.lock';
const KEY_LAST = 'occ.paid.last';
const OLD_SNAPSHOT = 'tcw_paid_trains_snapshot_v1'; // the old Companion's cached sheet numbers
const PRICE = 500000;
const SYNC_GAP = 60000;
const EV_GAP = 5 * 60000;
const EMP_GAP = 6 * 3600000;
const LOCK_MS = 30000;
const PAGES = 40;
const AFTER_TRAIN = [4000, 15000, 40000];
const QUICK_MS = 50000; // a Train click counts at once; the news must confirm it within this time
const WDAY = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

let kit = null;
let doc = null; // { rev, value } as the runner last sent it
let news = null;
let ev = null;
let emps = null;
let errs = {};
let busy = false;
let tabView = null;
let open = {}; // employee rows expanded in the tab
let sure = {}; // Reset buttons waiting for the second tap
let histOpen = {}; // employee cards with History unfolded (closed by default)
let allPays = {}; // employee rows showing every payment, not just the last 3
let steps = {}; // trains picked for item payments in the inbox
let pricing = false; // price editor open in the tab

// ---------- pure parts (tested in occ-kit/tests) ----------

const nowSec = () => Math.floor(Date.now() / 1000);

export function newLedger(now) {
  return { v: 1, price: PRICE, since: now, auto: true, emp: {}, pays: [], skip: [], hold: [] };
}

// "Consultant <a href = http://www.torn.com/profiles.php?XID=2239897>Hookah12</a> has been trained by the director"
export function parseTraining(n) {
  const m = /XID=(\d+)[^>]*>\s*([^<]+?)\s*<\/a>\s*has been trained by the director/i.exec(String((n && n.text) || ''));
  return m ? [String(n.id), n.timestamp, m[1], m[2]] : null;
}

// 'You were sent $100,000,000 from <a href="...XID=2239897">Hookah12</a> with the message: Train me boss'
export function parsePayment(e) {
  const m = /^You were sent (.+?) from <a [^>]*?XID=(\d+)[^>]*>\s*([^<]+?)\s*<\/a>(?:\s+with the message:\s*([\s\S]*?))?\.?\s*$/.exec(String((e && e.event) || ''));
  if (!m) return null;
  const p = { id: String(e.id), ts: e.timestamp, emp: m[2], name: m[3], msg: (m[4] || '').trim() };
  if (/^\$[\d,]+$/.test(m[1])) p.money = Number(m[1].replace(/\D/g, ''));
  else p.items = m[1].replace(/<[^>]*>/g, '');
  return p;
}

// Adds a page of feed entries (each with id at [0] or .id, timestamp at [1] or .ts). Returns how many were new.
export function addPage(cache, entries) {
  const seen = new Set(cache.list.map(idOf));
  let fresh = 0;
  entries.forEach((x) => {
    if (!x || seen.has(idOf(x))) return;
    seen.add(idOf(x));
    cache.list.push(x);
    fresh++;
  });
  cache.list.sort((a, b) => tsOf(a) - tsOf(b));
  return fresh;
}

function idOf(x) {
  return Array.isArray(x) ? x[0] : x.id;
}

function tsOf(x) {
  return Array.isArray(x) ? x[1] : x.ts;
}

// Oldest moment any balance counts from: trains and payments before it are not needed.
export function needFrom(ledger) {
  let m = ledger.since;
  Object.keys(ledger.emp).forEach((id) => {
    const s = ledger.emp[id].start;
    if (typeof s === 'number' && s < m) m = s;
  });
  return m;
}

// left = start balance + paid trains since start - trains given since start. Someone trained for
// free (pro bono, ledger flag `daily` from the old sheet's -1 marker) has no balance at all: left 0,
// never owing, never counted in the totals.
export function balances(ledger, trainings, staff) {
  const out = {};
  const ids = new Set(Object.keys(ledger.emp).concat((staff || []).map((s) => s.id)));
  const names = {};
  (staff || []).forEach((s) => (names[s.id] = s.name));
  ids.forEach((id) => {
    const e = ledger.emp[id] || {};
    const start = typeof e.start === 'number' ? e.start : ledger.since;
    const pays = ledger.pays.filter((p) => p.emp === id && p.ts >= start);
    const paid = pays.reduce((a, p) => a + (p.trains || 0), 0);
    const used = trainings.filter((t) => t[2] === id && t[1] >= start).length;
    out[id] = {
      id,
      name: names[id] || e.name || '#' + id,
      staff: id in names,
      daily: !!e.daily,
      carry: e.carry || 0,
      start,
      paid,
      used,
      left: e.daily ? 0 : (e.carry || 0) + paid - used,
      last: pays.length ? pays[pays.length - 1] : null,
    };
  });
  return out;
}

// Reset: the employee starts again from zero now (start = now, no carry), so trains and payments
// before it no longer count. The numbers they had are kept in emp.resets for the history, with the
// old start and carry so Undo can bring them back. The Free flag stays as it was.
export function resetEmp(ledger, x, now) {
  const e = (ledger.emp[x.id] = ledger.emp[x.id] || { carry: 0, start: x.start });
  e.name = x.name;
  e.resets = e.resets || [];
  e.resets.push({ ts: now, start: x.start, carry: x.carry || 0, paid: (x.carry || 0) + x.paid, used: x.used, left: x.left });
  e.start = now;
  e.carry = 0;
  return ledger;
}

export function undoReset(ledger, id, ts) {
  const e = ledger.emp[id];
  const i = e && e.resets ? e.resets.findIndex((r) => r.ts === ts) : -1;
  if (i === -1) return ledger;
  const r = e.resets[i];
  e.start = r.start;
  e.carry = r.carry;
  e.resets.splice(i, 1);
  return ledger;
}

// Payments from staff (or anyone in the ledger) since tracking began that are not decided yet.
export function inbox(ledger, payments, staff) {
  const who = new Set(Object.keys(ledger.emp).concat((staff || []).map((s) => s.id)));
  const done = new Set(ledger.pays.map((p) => p.id).concat(ledger.skip));
  return payments.filter((p) => p.ts >= ledger.since && who.has(p.emp) && !done.has(p.id));
}

// Trains given to one employee on each of the last n UTC days (Torn days), oldest first. Days before
// tracking began for them are left out, so a short history is not padded with zeros.
export function perDay(trainings, id, start, now, n) {
  const today = Math.floor(now / 86400);
  const first = Math.max(today - n + 1, Math.floor(start / 86400));
  const out = [];
  for (let d = first; d <= today; d++) out.push({ d: d * 86400, n: 0 });
  trainings.forEach((t) => {
    if (t[2] !== id || t[1] < start) return;
    const i = Math.floor(t[1] / 86400) - first;
    if (i >= 0 && i < out.length) out[i].n++;
  });
  return out;
}

// What you type to record a payment by hand: "60m", "$60,000,000" (money, trains at the price) or
// "100t" / "100 trains" (trains straight). null when it does not read as either.
export function parsePay(text, price) {
  const t = /^\s*(\d+)\s*t(rains?)?\s*$/i.exec(String(text || ''));
  if (t) return Number(t[1]) > 0 ? { money: 0, trains: Number(t[1]) } : null;
  const m = parsePrice(text);
  const trains = m && price ? Math.floor(m / price) : 0;
  return trains > 0 ? { money: m, trains } : null;
}

// hold: payments you took back with Undo, never added on their own again.
// "600k", "$600,000", "0.6m" -> 600000. 0 when it is not a usable price.
export function parsePrice(text) {
  const m = /^\$?\s*([\d.,]+)\s*([km]?)$/i.exec(String(text || '').trim());
  if (!m) return 0;
  const unit = { k: 1e3, m: 1e6 }[m[2].toLowerCase()] || 1;
  const n = Math.round(Number(unit === 1 ? m[1].replace(/[.,]/g, '') : m[1].replace(/,/g, '')) * unit);
  return Number.isFinite(n) && n >= 1000 && n <= 1e9 ? n : 0;
}

export function autoTrains(ledger, p) {
  return ledger.auto !== false && (ledger.hold || []).indexOf(p.id) === -1 && typeof p.money === 'number' && /train/i.test(p.msg || '') ? Math.floor(p.money / (ledger.price || PRICE)) : 0;
}

// Old Companion snapshot { paidTrainsLeftByEmployee: { name: value }, updatedAtIso } -> start balances.
// -1 was its "trained for free" marker.
export function fromSnapshot(snap, staff) {
  const map = (snap && snap.paidTrainsLeftByEmployee) || {};
  const at = Math.floor(Date.parse((snap && snap.updatedAtIso) || '') / 1000);
  if (!at) return null;
  const rows = [];
  (staff || []).forEach((s) => {
    if (!Object.prototype.hasOwnProperty.call(map, s.name)) return;
    const n = parseInt(String(map[s.name]), 10);
    rows.push({ id: s.id, name: s.name, carry: n === -1 || !Number.isFinite(n) ? 0 : n, daily: n === -1 });
  });
  return { at, rows };
}

// ---------- runner + Torn ----------

async function runner(method, body) {
  const r = await kit.http({
    url: RUNNER + '/data/paid',
    method,
    headers: { Authorization: 'ApiKey ' + kit.tornKey(), 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    timeout: 20000,
  });
  return { status: r.status, json: kit.parseJson(r.text) };
}

function keepDoc(d) {
  doc = { rev: d.rev, value: d.value };
  kit.vault.set(KEY_LEDGER, doc);
}

async function loadLedger() {
  const r = await runner('GET');
  if (r.status !== 200) throw new Error(r.status === 403 ? 'The runner is private to its owner' : r.json.error || 'Runner HTTP ' + r.status);
  keepDoc(r.json);
}

// fn gets a copy of the ledger and returns the new one. A change made on another device in the
// meantime is fetched and fn runs again on top of it.
async function save(fn) {
  let base = doc || { rev: 0, value: null };
  for (let i = 0; i < 3; i++) {
    const value = fn(JSON.parse(JSON.stringify(base.value || newLedger(nowSec()))));
    const r = await runner('POST', { rev: base.rev, value });
    if (r.status === 200) {
      keepDoc(r.json);
      return;
    }
    if (r.status !== 409) throw new Error(r.json.error || 'Runner HTTP ' + r.status);
    base = { rev: r.json.rev, value: r.json.value };
  }
  throw new Error('Changed on another device at the same time, try again');
}

async function syncEmps(force) {
  if (!force && emps && Date.now() - emps.ts < EMP_GAP) return;
  const j = await kit.torn('company/employees');
  const raw = Array.isArray(j.employees) ? j.employees : Object.keys(j.employees || {}).map((id) => Object.assign({ id }, j.employees[id]));
  emps = { ts: Date.now(), list: raw.map((e) => ({ id: String(e.id), name: String(e.name || '') })) };
  kit.vault.set(KEY_EMPS, emps);
}

// Pages forward from the newest entry kept. Torn's from= is inclusive, so the same second comes back
// and addPage drops what it already has.
async function feed(cache, path, parse) {
  for (let i = 0; i < PAGES; i++) {
    const j = await kit.torn(path + '&sort=ASC&limit=100&from=' + cache.top);
    const raw = (j.news || j.events || []).filter((x) => x && typeof x.timestamp === 'number');
    if (!raw.length) break;
    const fresh = addPage(cache, raw.map(parse).filter(Boolean));
    const top = Math.max.apply(null, raw.map((x) => x.timestamp));
    if (top <= cache.top && !fresh) break;
    cache.top = Math.max(cache.top, top);
    if (raw.length < 100) break;
  }
}

async function syncNews() {
  const need = needFrom(doc.value);
  if (!news || news.from > need) news = { from: need, top: need, list: [] };
  await feed(news, 'company/news?cat=training&striptags=false', parseTraining);
  news.list = news.list.filter((t) => t[1] >= need);
  news.from = need;
  kit.vault.set(KEY_NEWS, news);
}

async function syncEvents() {
  const need = doc.value.since;
  if (!ev || ev.from > need) ev = { from: need, top: need, list: [] };
  await feed(ev, 'user/events?striptags=false', parsePayment);
  ev.list = ev.list.filter((p) => p.ts >= need);
  ev.from = need;
  ev.ts = Date.now();
  kit.vault.set(KEY_EV, ev);
  const auto = inbox(doc.value, ev.list, emps && emps.list).filter((p) => autoTrains(doc.value, p) > 0);
  if (auto.length)
    await save((l) => {
      const have = new Set(l.pays.map((p) => p.id));
      auto.forEach((p) => {
        if (!have.has(p.id)) l.pays.push({ id: p.id, emp: p.emp, ts: p.ts, money: p.money, trains: autoTrains(l, p), auto: true });
      });
      l.pays.sort((a, b) => a.ts - b.ts);
      return l;
    });
}

function tornErr(e, what) {
  if (e instanceof kit.TornApiError && (e.code === 6 || e.code === 7)) return what + ': needs a company director key';
  if (e instanceof kit.TornApiError && e.code === 16) return what + ': key access too low (needs Limited)';
  return what + ': ' + ((e && e.message) || e);
}

// One round: ledger, staff, trains, then payments when asked. Each part's error is kept for the UI.
async function sync(force, withEvents) {
  if (busy || !kit.tornKey()) return;
  const now = Date.now();
  if (!force && now - kit.store.get(KEY_LAST, 0) < SYNC_GAP && !(withEvents && (!ev || now - ev.ts > EV_GAP))) return;
  if (!force && now - kit.store.get(KEY_LOCK, 0) < LOCK_MS) return;
  kit.store.set(KEY_LOCK, now);
  busy = true;
  paintAll();
  errs = {};
  try {
    try {
      await loadLedger();
      if (!doc.value) await save((l) => l);
    } catch (e) {
      errs.ledger = 'Ledger: ' + e.message;
    }
    try {
      await syncEmps(force);
    } catch (e) {
      errs.emps = tornErr(e, 'Employees');
    }
    if (doc && doc.value) {
      try {
        await syncNews();
      } catch (e) {
        errs.news = tornErr(e, 'Training news');
      }
      if (withEvents && !errs.ledger) {
        try {
          await syncEvents();
        } catch (e) {
          errs.ev = tornErr(e, 'Payments');
        }
      }
    }
    kit.store.set(KEY_LAST, Date.now());
  } finally {
    busy = false;
    kit.store.del(KEY_LOCK);
    paintAll();
  }
}

// Balance taps (+1, -10...) show at once and are saved together a moment after the last tap, so a
// burst of taps is one write to the runner, not one each. No Torn API call either way.
let pending = {};
let pendTimer = 0;
const PEND_MS = 1200;

function withPending(l) {
  Object.keys(pending).forEach((id) => {
    const e = (l.emp[id] = l.emp[id] || { carry: 0, start: l.since });
    e.carry = (e.carry || 0) + pending[id];
  });
  return l;
}

function bump(id, name, start, d, btn) {
  pending[id] = (pending[id] || 0) + d;
  paintAll();
  clearTimeout(pendTimer);
  pendTimer = setTimeout(() => {
    const p = pending;
    pending = {};
    save((l) => {
      Object.keys(p).forEach((k) => {
        const e = (l.emp[k] = l.emp[k] || { carry: 0, start });
        if (k === id) e.name = name;
        e.carry = (e.carry || 0) + p[k];
      });
      return l;
    })
      .catch((e) => kit.toast.show(btn && btn.isConnected ? btn : document.querySelector('#occ-root .occ-pd-price'), 'Not saved: ' + e.message, true))
      .then(paintAll);
  }, PEND_MS);
}

// Train clicks on the company page count straight away (emp -> { n, base, at }): base is the trains
// given Torn's news showed at the first click. Once the news shows them, or after QUICK_MS without
// (a cancelled or failed train), the guess is dropped.
let quick = {};

export function addQuick(b, q, now) {
  Object.keys(q).forEach((id) => {
    const x = b[id];
    const extra = x ? q[id].base + q[id].n - x.used : 0;
    if (!x || extra <= 0 || now - q[id].at > QUICK_MS) return delete q[id];
    x.used += extra;
    if (!x.daily) x.left -= extra;
  });
  return b;
}

function view() {
  if (!doc || !doc.value) return null;
  const l = Object.keys(pending).length ? withPending(JSON.parse(JSON.stringify(doc.value))) : doc.value;
  return addQuick(balances(l, (news && news.list) || [], emps && emps.list), quick, Date.now());
}

// Company trains still in the bank at a Train click: the last known count (Trains pill, ms ts) less
// the trains given since it was read. Those are the news entries after it or, while the news lags,
// the clicks after it, whichever is more. null when no count is known, so the click counts as before.
let clicks = []; // ms times of recent Train clicks
export function bankLeft(bank, list, times, now) {
  if (!bank || typeof bank.n !== 'number' || typeof bank.ts !== 'number') return null;
  const inNews = list.filter((t) => t[1] * 1000 > bank.ts).length;
  const clicked = times.filter((t) => t > bank.ts && now - t <= QUICK_MS).length;
  return bank.n - Math.max(inNews, clicked);
}

function trainClicked(id) {
  const real = doc && doc.value && balances(doc.value, (news && news.list) || [], emps && emps.list)[id];
  if (!real) return;
  // No trains in the bank: Torn turns the train down, so the counter stays put.
  const now = Date.now();
  clicks = clicks.filter((t) => now - t <= QUICK_MS);
  const left = bankLeft(kit.store.get('occ.trains', null), (news && news.list) || [], clicks, now);
  if (left !== null && left <= 0) return;
  clicks.push(now);
  const q = quick[id];
  quick[id] = { n: (q ? q.n : 0) + 1, base: q ? q.base : real.used, at: Date.now() };
  paintAll();
  setTimeout(paintAll, QUICK_MS + 500);
}

// ---------- company page column ----------

function onCompany() {
  return /companies\.php/.test(location.pathname);
}

function cellText(b) {
  if (!b) return '-';
  if (b.daily) return 'Free';
  return String(b.left);
}

function cellTip(b) {
  if (!b) return 'Paid trains: not synced yet';
  if (b.daily) return b.name + ': trained for free (pro bono)';
  return b.name + ': ' + b.left + ' paid trains left (' + (b.carry ? 'start ' + b.carry + ', ' : '') + b.paid + ' paid, ' + b.used + ' given since ' + day(b.start) + ')';
}

function paintPage() {
  if (!onCompany() || !document.querySelector('.d .manage-company')) return;
  const header = document.querySelector('ul.employee-list-title.bold');
  const rows = document.querySelectorAll('ul.employee-list li[data-user]');
  if (!rows.length) return;
  // Phones (Torn PDA) keep the .d class but hide the column titles and squeeze the list: no column
  // there, and never widen the page, or the whole page shrinks to fit 1018px on a narrow screen.
  // A small Paid badge goes after each name instead.
  const tr = header && header.querySelector('li.train');
  if (!tr || !tr.offsetWidth || innerWidth < 1018) return paintPhone(rows);
  // The old Companion's own column (.paid-trains) is hidden by the CSS below while this one is on.
  document.documentElement.classList.add('occ-paid-on');
  if (!header.querySelector('li.occ-paid')) {
    const train = header.querySelector('li.train');
    if (train) {
      const li = kit.el('li', 'occ-paid', 'Paid<div class="t-delimiter"></div>');
      header.insertBefore(li, train);
    }
  }
  const b = view();
  rows.forEach((row) => {
    const body = row.querySelector('.acc-body');
    if (!body) return;
    let cell = body.querySelector('.occ-paid');
    if (!cell) {
      const train = body.querySelector('.train');
      if (!train) return;
      cell = kit.el('div', 'occ-paid', '<div class="r-delimiter white t-show"></div><div class="occ-paid-v"></div>');
      body.insertBefore(cell, train);
    }
    const x = b && b[row.getAttribute('data-user')];
    const v = cell.querySelector('.occ-paid-v');
    const t = cellText(x);
    if (v.textContent !== t) v.textContent = t;
    v.classList.toggle('neg', !!x && x.left < 0);
    v.classList.toggle('daily', !!x && x.daily);
    v.classList.toggle('stale', busy || !!errs.news);
    v.title = cellTip(x);
  });
  // Torn's content column is 784px; the column adds 42px. Same widths the old Companion used.
  const main = document.querySelector('#mainContainer');
  if (main && main.style.width !== '1018px') main.style.width = '1018px';
}

function paintPhone(rows) {
  const b = view();
  rows.forEach((row) => {
    let v = row.querySelector('.occ-paid-m');
    if (!v) {
      const link = Array.from(row.querySelectorAll('a[href*="XID="]')).find((a) => a.offsetWidth);
      if (!link) return;
      v = kit.el('span', 'occ-paid-m');
      link.before(v);
    }
    const x = b && b[row.getAttribute('data-user')];
    const t = cellText(x);
    if (v.textContent !== t) v.textContent = t;
    v.classList.toggle('neg', !!x && x.left < 0);
    v.classList.toggle('daily', !!x && x.daily);
    v.classList.toggle('stale', busy || !!errs.news);
    v.title = cellTip(x);
  });
}

function watchPage() {
  let queued = false;
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      const h = document.querySelector('ul.employee-list-title.bold');
      if (!document.querySelector('ul.employee-list li[data-user]')) return;
      // Phones never get li.occ-paid, so this repaints there on each change; paintPhone only writes
      // when a badge is missing or its value changed, so it settles.
      const missing = !h || !h.querySelector('li.occ-paid') || Array.from(document.querySelectorAll('ul.employee-list li[data-user] .acc-body')).some((b) => !b.querySelector('.occ-paid'));
      if (missing) paintPage();
    });
  }).observe(document.body, { childList: true, subtree: true });
  let timers = [];
  document.addEventListener(
    'click',
    (e) => {
      const a = e.target && e.target.closest ? e.target.closest('.employee-list .train a, button, a') : null;
      if (!a || a.closest('#occ-root') || !/\btrain/i.test(a.textContent || '')) return;
      const row = a.closest('ul.employee-list li[data-user]');
      if (row) trainClicked(row.getAttribute('data-user'));
      timers.forEach(clearTimeout);
      timers = AFTER_TRAIN.map((ms) => setTimeout(() => sync(true, false), ms));
    },
    true
  );
}

// ---------- tab ----------

function day(sec) {
  const d = new Date(sec * 1000);
  return d.getUTCDate() + ' ' + MON[d.getUTCMonth()];
}

function money(n) {
  return '$' + Math.round(n).toLocaleString('en-US');
}

// Fits a stat tile: $202.8M, $14.0B.
function short(n) {
  return n >= 1e9 ? '$' + (n / 1e9).toFixed(1) + 'B' : n >= 1e6 ? '$' + (n / 1e6).toFixed(1) + 'M' : money(n);
}

function ago(ms) {
  const m = Math.max(0, Math.round((Date.now() - ms) / 60000));
  return m < 1 ? 'just now' : m < 60 ? m + 'm ago' : Math.floor(m / 60) + 'h ago';
}

function small(label, fn, cls) {
  const b = kit.el('button', 'occ-pd-b' + (cls ? ' ' + cls : ''), label);
  b.type = 'button';
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    fn(b);
  });
  return b;
}

// Runs a ledger change from a button, shows a toast on failure, redraws everything.
async function act(btn, fn) {
  btn.disabled = true;
  try {
    await save(fn);
  } catch (e) {
    kit.toast.show(btn, e.message, true);
  }
  btn.disabled = false;
  paintAll();
}

function importCard(snap) {
  const imp = fromSnapshot(snap, emps && emps.list);
  if (!imp || !imp.rows.length) return null;
  const c = kit.ui.card('Import from the old Companion');
  const list = imp.rows
    .filter((r) => r.carry || r.daily)
    .map((r) => kit.esc(r.name) + ' ' + (r.daily ? 'free' : r.carry))
    .join(', ');
  c.appendChild(kit.el('div', 'occ-muted', 'Sheet numbers saved by the old script, from ' + day(imp.at) + '. ' + (list ? 'Non-zero: ' + list + '.' : 'All zero.') + ' Trains and payments after that time count on top.'));
  const bar = kit.el('div', 'occ-bar');
  // Tracking now starts at the sheet's time, so trains and payments since then are fetched again.
  const go = kit.ui.button('Import ' + imp.rows.length + ' balances', () =>
    act(go, (l) => {
      imp.rows.forEach((r) => {
        l.emp[r.id] = Object.assign(l.emp[r.id] || {}, { name: r.name, carry: r.carry, daily: r.daily, start: imp.at });
      });
      l.since = Math.min(l.since, imp.at);
      l.imported = nowSec();
      return l;
    }).then(() => sync(true, true))
  );
  bar.appendChild(go);
  bar.appendChild(kit.ui.button('Start from zero', () => act(go, (l) => Object.assign(l, { imported: nowSec() })), true));
  c.appendChild(bar);
  return c;
}

function inboxCard(list, l) {
  const c = kit.ui.card('New payments');
  c.appendChild(kit.el('div', 'occ-muted', 'Money or items your staff sent since tracking began. Count it as trains or skip it.'));
  list
    .slice()
    .reverse()
    .forEach((p) => {
      const r = kit.el('div', 'occ-pd-row');
      const what = p.money ? money(p.money) : kit.esc(p.items);
      r.appendChild(kit.el('div', 'occ-pd-txt', '<b>' + kit.esc(p.name) + '</b> ' + what + ' <span class="occ-muted">' + day(p.ts) + (p.msg ? ' · "' + kit.esc(p.msg) + '"' : '') + '</span>'));
      const ctl = kit.el('div', 'occ-pd-ctl');
      const fixed = p.money ? Math.floor(p.money / (l.price || PRICE)) : 0;
      if (!p.money) {
        if (!(p.id in steps)) steps[p.id] = 0;
        const n = kit.el('span', 'occ-pd-n', String(steps[p.id]));
        ctl.appendChild(small('−', () => ((steps[p.id] = Math.max(0, steps[p.id] - 1)), (n.textContent = steps[p.id]))));
        ctl.appendChild(n);
        ctl.appendChild(small('+', () => ((steps[p.id] = steps[p.id] + 1), (n.textContent = steps[p.id]))));
      }
      const add = small(p.money ? '+' + fixed + ' trains' : 'Add', () => {
        const t = p.money ? fixed : steps[p.id];
        if (!t) return kit.toast.show(add, 'Pick how many trains first', true);
        act(add, (x) => {
          if (!x.pays.some((y) => y.id === p.id)) x.pays.push({ id: p.id, emp: p.emp, ts: p.ts, money: p.money, items: p.items, trains: t });
          x.pays.sort((a, b) => a.ts - b.ts);
          return x;
        });
      }, 'go');
      ctl.appendChild(add);
      const skip = small('Not trains', () =>
        act(skip, (x) => {
          if (x.skip.indexOf(p.id) === -1) x.skip.push(p.id);
          return x;
        })
      );
      ctl.appendChild(skip);
      r.appendChild(ctl);
      c.appendChild(r);
    });
  return c;
}

function staffCard(b) {
  const c = kit.ui.card('Employees');
  const t = kit.el('div', 'occ-tbl');
  const table = kit.el('table');
  table.innerHTML = '<tr><th>Name</th><th title="Trains paid for">Paid</th><th title="Trains given">Used</th><th>Left</th><th>Last paid</th></tr>';
  const list = Object.values(b)
    .filter((x) => x.staff || x.left || x.daily)
    .sort((a, z) => Number(z.staff) - Number(a.staff) || a.left - z.left || a.name.localeCompare(z.name));
  // Every employee has a row, also the ones with no trains yet (all 0).
  list.forEach((x) => {
    const tr = kit.el('tr', 'occ-pd-emp' + (x.staff ? '' : ' gone'));
    const num = '<span class="' + (x.left < 0 ? 'occ-pd-neg' : x.left > 0 ? 'occ-pd-pos' : '') + '">' + x.left + '</span>';
    const left = x.daily ? '<span class="occ-pd-d" title="Trained for free (pro bono)">Free</span>' : num;
    tr.innerHTML = '<td><span class="occ-car">' + (open[x.id] ? '▼' : '▶') + '</span>' + kit.esc(x.name) + (x.staff ? '' : ' <span class="occ-muted">(left)</span>') + '</td><td>' + (x.daily ? '-' : x.carry + x.paid) + '</td><td>' + x.used + '</td><td>' + left + '</td><td>' + (x.last ? day(x.last.ts) : '-') + '</td>';
    tr.addEventListener('click', () => {
      open[x.id] = !open[x.id];
      paintAll();
    });
    table.appendChild(tr);
    if (open[x.id]) table.appendChild(detail(x, 5));
  });
  t.appendChild(table);
  c.appendChild(t);
  c.appendChild(kit.el('div', 'occ-muted', 'Left = Paid - Used. Tap a name for payments, Free, Reset or history.'));
  return c;
}

function detail(x, cols) {
  const tr = kit.el('tr', 'occ-pd-more');
  const td = kit.el('td');
  td.colSpan = cols;
  td.appendChild(kit.el('div', 'occ-muted', x.daily ? 'Trained for free: ' + x.used + ' trains since ' + day(x.start) + ', nothing owed.' : 'Since ' + day(x.start) + ': ' + (x.carry ? 'start ' + x.carry + ' + ' : '') + x.paid + ' paid - ' + x.used + ' used = ' + x.left + ' left'));
  if (!x.daily) td.appendChild(payField(x));
  const bar = kit.el('div', 'occ-pd-ctl');
  const edit = (fn) => (btn) =>
    act(btn, (l) => {
      const e = (l.emp[x.id] = l.emp[x.id] || { name: x.name, carry: 0, start: x.start });
      e.name = x.name;
      fn(e);
      return l;
    });
  bar.appendChild(small(x.daily ? 'Free: yes' : 'Free: no', edit((e) => (e.daily = !e.daily)), x.daily ? 'go' : ''));
  if (!x.daily) {
    bar.appendChild(kit.el('span', 'occ-muted', 'Fix'));
    [-1, 1].forEach((d) => bar.appendChild(small((d > 0 ? '+' : '−') + '1', (btn) => bump(x.id, x.name, x.start, d, btn))));
  }
  // Reset needs a second tap within 4 s, so one stray tap changes nothing.
  const rs = small(sure[x.id] ? 'Sure? Reset' : 'Reset to 0', (btn) => {
    if (!sure[x.id]) {
      sure[x.id] = setTimeout(() => {
        delete sure[x.id];
        paintAll();
      }, 4000);
      return paintAll();
    }
    clearTimeout(sure[x.id]);
    delete sure[x.id];
    act(btn, (l) => resetEmp(l, x, nowSec()));
  }, sure[x.id] ? 'warn' : '');
  rs.title = 'Paid, Used and Left start again from 0 now. The old numbers go to History.';
  bar.appendChild(rs);
  bar.appendChild(
    small('✕ Close', () => {
      open[x.id] = false;
      paintAll();
    }, 'shut')
  );
  td.appendChild(bar);
  const days = perDay((news && news.list) || [], x.id, x.start, nowSec(), 7);
  if (days.length) td.appendChild(kit.el('div', 'occ-pd-days', '<span class="occ-muted">Trains a day</span> ' + days.map((d) => '<span title="' + day(d.d) + '"><i>' + WDAY[new Date(d.d * 1000).getUTCDay()] + '</i>' + d.n + '</span>').join('')));
  // Payments and resets fold into one History line, closed by default, so the card stays short.
  const mine = doc.value.pays.filter((p) => p.emp === x.id);
  const e0 = doc.value.emp[x.id];
  const nRes = ((e0 && e0.resets) || []).length;
  const parts = [];
  if (mine.length) parts.push(mine.length + (mine.length === 1 ? ' payment' : ' payments'));
  if (nRes) parts.push(nRes + (nRes === 1 ? ' reset' : ' resets'));
  const hd = kit.el('div', 'occ-pd-hhd', '<span class="occ-car">' + (histOpen[x.id] ? '▼' : '▶') + '</span>History' + (parts.length ? ' <span class="occ-muted">· ' + parts.join(', ') + '</span>' : ' <span class="occ-muted">· empty</span>'));
  hd.addEventListener('click', (ev) => {
    ev.stopPropagation();
    histOpen[x.id] = !histOpen[x.id];
    paintAll();
  });
  td.appendChild(hd);
  if (!histOpen[x.id]) {
    tr.appendChild(td);
    return tr;
  }
  const pays = (allPays[x.id] ? mine : mine.slice(-3)).slice().reverse();
  if (mine.length > 3)
    td.appendChild(
      small(allPays[x.id] ? 'Last 3 payments' : 'All ' + mine.length + ' payments', () => {
        allPays[x.id] = !allPays[x.id];
        paintAll();
      })
    );
  pays.forEach((p) => {
    const r = kit.el('div', 'occ-pd-row');
    r.appendChild(kit.el('div', 'occ-pd-txt', day(p.ts) + ' · ' + (p.money ? money(p.money) : kit.esc(p.items || '')) + ' = ' + p.trains + ' trains' + (p.auto ? ' <span class="occ-muted">(auto)</span>' : '')));
    const u = small('Undo', () =>
      act(u, (l) => {
        l.pays = l.pays.filter((y) => y.id !== p.id);
        l.hold = l.hold || [];
        if (l.hold.indexOf(p.id) === -1) l.hold.push(p.id);
        return l;
      })
    );
    r.appendChild(u);
    td.appendChild(r);
  });
  td.appendChild(history(x));
  tr.appendChild(td);
  return tr;
}

// Resets of this employee, newest first: what Paid / Used / Left were before. Undo on the newest only,
// so the start dates always step back in order.
function history(x) {
  const box = kit.el('div', 'occ-pd-hist');
  const e = doc.value.emp[x.id];
  const list = ((e && e.resets) || []).slice().reverse();
  if (!list.length) box.appendChild(kit.el('div', 'occ-muted', 'No resets yet.'));
  list.forEach((h, i) => {
    const r = kit.el('div', 'occ-pd-row');
    r.appendChild(kit.el('div', 'occ-pd-txt', day(h.ts) + ' reset · ' + day(h.start) + ' to ' + day(h.ts) + ': ' + (x.daily ? '' : h.paid + ' paid, ') + h.used + ' used' + (x.daily ? '' : ', ' + h.left + ' left')));
    if (i === 0) {
      const u = small('Undo', () => act(u, (l) => undoReset(l, x.id, h.ts)));
      r.appendChild(u);
    }
    box.appendChild(r);
  });
  return box;
}

// Add payment: type what they paid ("60m") or the trains ("100t"). Saved as a payment dated now, so it
// counts in Paid and shows in the list below with Undo.
function payField(x) {
  const row = kit.el('div', 'occ-pd-ctl');
  row.appendChild(kit.el('span', 'occ-muted', 'Add payment'));
  const input = kit.el('input', 'occ-field occ-pd-in');
  input.type = 'text';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.placeholder = '60m or 100t';
  const hint = kit.el('span', 'occ-muted', '');
  const price = doc.value.price || PRICE;
  input.addEventListener('input', () => {
    const v = parsePay(input.value, price);
    hint.textContent = v ? '= ' + v.trains + ' trains' : '';
  });
  input.addEventListener('click', (e) => e.stopPropagation());
  row.appendChild(input);
  const go = small('Add', () => {
    const v = parsePay(input.value, price);
    if (!v) return kit.toast.show(go, 'Type money like 60m or trains like 100t', true);
    act(go, (l) => {
      const e = (l.emp[x.id] = l.emp[x.id] || { name: x.name, carry: 0, start: x.start });
      e.name = x.name;
      l.pays.push({ id: 'm' + Date.now(), emp: x.id, ts: nowSec(), money: v.money || undefined, items: v.money ? undefined : 'by hand', trains: v.trains, manual: true });
      l.pays.sort((a, b) => a.ts - b.ts);
      return l;
    }).then(() => kit.toast.show(go, 'Added ' + v.trains + ' trains'));
  }, 'go');
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') go.click();
  });
  row.appendChild(go);
  row.appendChild(hint);
  return row;
}

// Price per train: a themed text field (no native number spinner). Saved on the runner.
function priceField(box, l, done) {
  const row = kit.el('div', 'occ-pd-ctl');
  row.appendChild(kit.el('span', 'occ-muted', 'Price per train'));
  const input = kit.el('input', 'occ-field occ-pd-in');
  input.type = 'text';
  input.inputMode = 'decimal';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.value = String(l.price || PRICE);
  row.appendChild(input);
  const go = small('Save', () => {
    const n = parsePrice(input.value);
    if (!n) return kit.toast.show(go, 'Type a price like 600000, 600k or $600,000', true);
    act(go, (x) => {
      x.price = n;
      return x;
    }).then(() => {
      input.value = String(doc.value.price);
      kit.toast.show(go, 'Saved: ' + money(doc.value.price) + ' a train');
      if (done) done();
    });
  }, 'go');
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') go.click();
  });
  row.appendChild(go);
  if (done) row.appendChild(small('✕', done, 'shut'));
  box.appendChild(row);
  box.appendChild(kit.el('div', 'occ-muted', 'Payments already counted keep the trains they got. New payments use this price.'));
  return input;
}

function priceCard(l, done) {
  const c = kit.ui.card('Price per train');
  const input = priceField(c, l, done);
  setTimeout(() => input.focus(), 0);
  return c;
}

function render(v) {
  if (!v || !v.active) return;
  const wrap = kit.el('div');
  Object.keys(errs).forEach((k) => wrap.appendChild(kit.ui.errCard('Sync problem', errs[k])));
  if (!kit.tornKey()) {
    v.body(kit.ui.errCard('No Torn key', 'Paste your key in Setup.'));
    return;
  }
  const l = doc && doc.value;
  const b = view();
  if (!l || !b) {
    wrap.appendChild(kit.ui.card('', busy ? '<span class="occ-spin"></span>Loading...' : 'Nothing synced yet. Tap refresh.'));
    v.body(wrap);
    return;
  }
  const snap = kit.store.get(OLD_SNAPSHOT, null);
  const list = inbox(l, (ev && ev.list) || [], emps && emps.list);
  const vals = Object.values(b);
  const left = vals.reduce((a, x) => a + Math.max(0, x.left), 0);
  const owed = vals.reduce((a, x) => a + Math.max(0, -x.left), 0);
  v.stats([
    { k: 'Paid left', v: String(left), unit: ' trains' },
    { k: 'Owed', v: owed ? short(owed * (l.price || PRICE)) : '$0', unit: owed ? ' · ' + owed + ' trains' : '' },
    { k: 'To check', v: String(list.length), hot: list.length > 0 },
  ]);
  const at = kit.store.get(KEY_LAST, 0);
  // Company trains in the bank: the Trains pill keeps the count in the same store.
  const bank = kit.store.get('occ.trains', null);
  const bankTxt = bank && typeof bank.n === 'number' ? '<span title="Company trains in the bank (max 20)">Company ' + bank.n + '/20</span> · ' : '';
  v.meta(bankTxt + (busy ? 'Syncing… · ' : at ? 'Synced ' + ago(at) + ' · ' : '') + '<button type="button" class="occ-pd-price" title="Change the price per train">' + money(l.price || PRICE) + ' a train ✎</button>');
  const pb = document.querySelector('#occ-root .occ-pd-price');
  if (pb)
    pb.addEventListener('click', () => {
      pricing = !pricing;
      render(v);
    });
  if (pricing) wrap.appendChild(priceCard(l, () => ((pricing = false), render(v))));
  if (snap && !l.imported) {
    const c = importCard(snap);
    if (c) wrap.appendChild(c);
  }
  if (list.length) wrap.appendChild(inboxCard(list, l));
  wrap.appendChild(staffCard(b));
  v.body(wrap);
}

function paintAll() {
  paintPage();
  if (tabView) render(tabView);
}

async function mount(v, k, opt) {
  kit = k;
  tabView = v;
  render(v);
  v.busy(true);
  await sync(!!(opt && opt.force), true);
  v.busy(false);
  render(v);
}

function settings(c, k) {
  kit = k;
  c.appendChild(kit.el('h3', '', 'Paid trains'));
  const l = doc && doc.value;
  if (!l) {
    c.appendChild(kit.el('div', 'occ-muted', 'Open the Trains tab once to start tracking.'));
    return;
  }
  priceField(c, l);
  const row2 = kit.el('div', 'occ-pd-ctl');
  row2.appendChild(kit.el('span', 'occ-muted', 'Payments that mention "train"'));
  const auto = small(l.auto !== false ? 'Add on their own' : 'Ask me', (btn) =>
    act(btn, (x) => {
      x.auto = x.auto === false;
      return x;
    }).then(() => (auto.textContent = doc.value.auto !== false ? 'Add on their own' : 'Ask me'))
  );
  row2.appendChild(auto);
  c.appendChild(row2);
  c.appendChild(kit.el('div', 'occ-muted', 'Ledger saved on your private runner, so phone and PC match. Tracking since ' + day(l.since) + '.'));
}

function start(k) {
  kit = k;
  doc = kit.vault.get(KEY_LEDGER, null);
  news = kit.vault.get(KEY_NEWS, null);
  ev = kit.vault.get(KEY_EV, null);
  emps = kit.vault.get(KEY_EMPS, null);
  if (!onCompany()) return;
  watchPage();
  paintPage();
  if (!document.hidden) sync(false, false);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') sync(false, false);
  });
}

export default {
  id: 'paid',
  label: 'Trains',
  about: 'Trains tab: paid trains left per employee.',
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 20h16M6 20V9l6-5 6 5v11"/><path d="M10 20v-5h4v5"/></svg>',
  access: 'limited',
  start,
  mount,
  settings,
  css: `
    .d .manage-company .employees .employee-list-title>li.occ-paid{width:30px}
    .d .manage-company .employees .employee-list .occ-paid{width:30px;padding:0 5px;margin-top:-1px;position:relative;float:left;height:30px;line-height:33px;border-left:1px solid var(--default-panel-divider-inner-side-color);border-right:1px solid var(--default-panel-divider-outer-side-color)}
    .d .manage-company .employees .employee-list .occ-paid .occ-paid-v{width:100%;height:24px;display:flex;align-items:center;justify-content:center;margin-top:4px;padding:0;line-height:1;text-align:center;cursor:default;box-sizing:border-box;font-variant-numeric:tabular-nums}
    .d .manage-company .employees .employee-list .occ-paid .occ-paid-v.daily{color:var(--default-green-color,#82c91e);font-weight:bold}
    .d .manage-company .employees .employee-list .occ-paid .occ-paid-v.neg{color:var(--default-red-color,#E54C19);font-weight:bold}
    .d .manage-company .employees .employee-list .occ-paid .occ-paid-v.stale{opacity:.55}
    .occ-paid-on .d .manage-company .paid-trains{display:none!important}
    .occ-paid-m{display:inline-block;box-sizing:border-box;min-width:30px;margin-right:5px;padding:0 3px;text-align:center;border:1px solid var(--default-panel-divider-outer-side-color,#444);border-radius:3px;font:bold 11px/14px Arial,sans-serif;color:var(--default-color,#ccc);vertical-align:middle;font-variant-numeric:tabular-nums}
    .occ-paid-m.neg{color:var(--default-red-color,#E54C19)}.occ-paid-m.daily{color:var(--default-green-color,#82c91e)}.occ-paid-m.stale{opacity:.55}.occ-paid-on .occ-paid-m{display:none}
    .occ-paid-on .d .manage-company .company-tabs>li a{width:194.5px!important}
    .occ-paid-on .d .company-wrap .company-stats-list>li{width:273.33px!important}
    #occ-root .occ-pd-row{display:flex;align-items:center;gap:8px;padding:5px 0;border-top:1px solid var(--occ-div-dark);box-shadow:inset 0 1px 0 var(--occ-div-light);min-width:0;flex-wrap:wrap}
    #occ-root .occ-pd-txt{flex:1 1 160px;min-width:0;overflow-wrap:anywhere}
    #occ-root .occ-pd-days{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 8px;margin-top:4px}#occ-root .occ-pd-days>span:not(.occ-muted){font-weight:700}#occ-root .occ-pd-days i{font-style:normal;font-weight:400;color:var(--occ-muted,#999);margin-right:3px}
    #occ-root .occ-pd-ctl{display:flex;align-items:center;gap:4px;flex-wrap:wrap;margin-top:4px}
    #occ-root .occ-pd-row .occ-pd-ctl{margin-top:0}
    #occ-root .occ-pd-more .occ-pd-ctl{justify-content:flex-start}#occ-root .occ-pd-more .occ-pd-ctl>*{flex:none;width:auto}#occ-root .occ-pd-more .occ-pd-ctl>.shut{margin-left:auto}
    #occ-root .occ-pd-ctl>.occ-muted{margin-right:auto}
    #occ-root .occ-pd-b{height:22px;padding:0 8px;border-radius:4px;border:var(--occ-btn-border);background:var(--occ-btn-bg);color:var(--occ-btn-fg);text-shadow:var(--occ-btn-shadow);font:bold 11px/1 Arial,Helvetica,sans-serif;white-space:nowrap}
    #occ-root .occ-pd-b:hover{background:var(--occ-btn-hover-bg);color:var(--occ-btn-hover-fg)}
    #occ-root .occ-pd-b:active{background:var(--occ-btn-active-bg)}
    #occ-root .occ-pd-b:disabled{opacity:.5;cursor:default}
    #occ-root .occ-pd-b.go{color:var(--occ-good)}
    #occ-root .occ-pd-b.warn{color:var(--occ-bad)}
    #occ-root .occ-pd-hist{margin-top:2px}
    #occ-root .occ-pd-hhd{margin-top:6px;padding:4px 0;border-top:1px solid var(--occ-div-dark);cursor:pointer;font-weight:bold}
    #occ-root .occ-pd-hhd .occ-car{display:inline-block;width:12px;font-size:8px;color:var(--occ-muted)}
    #occ-root .occ-pd-hhd:hover{text-decoration:underline}
    #occ-root .occ-pd-in{display:inline-block;width:110px;height:24px;margin:0}
    #occ-root .occ-pd-b.shut{margin-left:auto}
    #occ-root .occ-pd-price{color:var(--occ-accent);font:inherit;text-decoration:underline dotted}
    #occ-root .occ-pd-price:hover{color:var(--occ-accent-hi)}
    #occ-root .occ-pd-emp .occ-car{display:inline-block;width:12px;font-size:8px;color:var(--occ-muted)}
    #occ-root .occ-pd-n{min-width:22px;text-align:center;font:bold 12px/1 Arial,Helvetica,sans-serif;font-variant-numeric:tabular-nums;color:var(--occ-hi)}
    #occ-root .occ-pd-emp{cursor:pointer}
    @media (max-width:600px){#occ-root .occ-pd-emp td,#occ-root .occ-tbl th{padding:3px 5px}#occ-root .occ-stat{padding:4px 8px}}
    #occ-root .occ-pd-emp:hover td:first-child{text-decoration:underline}
    #occ-root .occ-pd-emp.gone td{opacity:.6}
    #occ-root .occ-pd-more td{white-space:normal}
    #occ-root .occ-pd-neg{color:var(--occ-bad);font-weight:bold}
    #occ-root .occ-pd-pos{color:var(--occ-hi)}
    #occ-root .occ-pd-d{color:var(--occ-good);font-weight:bold}
  `,
};
