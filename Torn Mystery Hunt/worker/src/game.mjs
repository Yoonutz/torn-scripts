// Pure game rules for Torn Mystery Hunt: answers, case clock, rate limit, hint payments, story slots.
export const DAY = 86400000;
export const CHAPTERS_OPEN_DAYS = 5;
export const CASE_DAYS = 6; // closes 6 days after the start, on day 7 at the same hour
// Hints are paid in Xanax (not cash, so nobody gets bust-mugged): 1, 2, 3 Xanax with the text "mystery hunt minigame".
export const PRICES = [1, 2, 3];
export const HINT_ITEM = "Xanax";
export const HINT_TEXT = "mystery hunt minigame";
export const RATE_MAX = 5;
export const RATE_WINDOW = 60000;
export const RATE_WAIT = 60000;

export function normalize(s) {
  return String(s == null ? "" : s)
    .toLowerCase()
    .replace(/[$,'"’`.]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function isCorrect(step, answer) {
  const a = normalize(answer);
  if (!a) return false;
  const squash = (x) => x.replace(/ /g, "");
  return (step.answers || []).some((x) => {
    const n = normalize(x);
    return n === a || squash(n) === squash(a);
  });
}

// "You were sent $250,000 from <a href="...XID=123">Alex</a> with the message: minigame hint"
const CASH = /^You were sent \$([\d,]+) from <a [^>]*XID=(\d+)[^>]*>([^<]*)<\/a>(?: with the message: ([\s\S]*))?/;
export function parseCash(html) {
  const m = CASH.exec(String(html || ""));
  if (!m) return null;
  return { amount: Number(m[1].replace(/,/g, "")), from: Number(m[2]), name: m[3], message: (m[4] || "").trim() };
}

// "You were sent some Xanax from <a ...XID=1>A</a>", "You were sent 3x Xanax from ... with the message: mystery hunt minigame"
const ITEM = /^You were sent (some|an?|\d+x) (.+?) from <a [^>]*XID=(\d+)[^>]*>([^<]*)<\/a>(?: with the message: ([\s\S]*))?/;
export function parseItem(html) {
  const m = ITEM.exec(String(html || ""));
  if (!m) return null;
  const qty = /x$/.test(m[1]) ? Number(m[1].slice(0, -1)) : 1;
  return { item: m[2].trim(), qty, from: Number(m[3]), name: m[4], message: (m[5] || "").trim() };
}

export function isHintText(message) {
  return normalize(message).replace(/[^a-z ]/g, "").trim() === HINT_TEXT;
}

export function flatSteps(data) {
  const out = [];
  (data.chapters || []).forEach((ch, c) =>
    (ch.steps || []).forEach((step, s) => out.push({ chapter: c, index: out.length, label: c + 1 + String.fromCharCode(65 + s), step, title: ch.title })),
  );
  return out;
}

export function caseClock(start, now) {
  if (now < start) return { status: "soon", open: 0, closes: start + CASE_DAYS * DAY, nextOpen: start };
  const open = Math.min(CHAPTERS_OPEN_DAYS, Math.floor((now - start) / DAY) + 1);
  const closes = start + CASE_DAYS * DAY;
  const nextOpen = open < CHAPTERS_OPEN_DAYS ? start + open * DAY : 0;
  return { status: now < closes ? "open" : "closed", open, closes, nextOpen };
}

// A case has any number of chapters (1 or more steps each). The chapters open over the first
// CHAPTERS_OPEN_DAYS days: chapter c (from 0) of n opens on day chapterDay(c, n) (from 0).
// 5 chapters: one each day, as before. 3 chapters: days 0, 1, 3. 7 chapters: days 0, 0, 1, 2, 2, 3, 4.
export function chapterDay(c, n) {
  return Math.floor((c * CHAPTERS_OPEN_DAYS) / Math.max(1, n));
}
export function chapterOpen(c, n, open) {
  return chapterDay(c, n) < open;
}

// times: the player's answer times (ms). More than RATE_MAX in RATE_WINDOW -> wait RATE_WAIT.
export function rateGate(times, waitUntil, now) {
  if (waitUntil && now < waitUntil) return { ok: false, waitUntil };
  const recent = times.filter((t) => now - t < RATE_WINDOW).length;
  if (recent >= RATE_MAX) return { ok: false, waitUntil: now + RATE_WAIT };
  return { ok: true, waitUntil: 0 };
}

export function nextHint(bought, amount) {
  const tier = bought.length + 1;
  if (tier > PRICES.length) return { tier: 0, ok: false };
  return { tier, ok: amount === PRICES[tier - 1] };
}

const FALLBACK = { name: "detective", property: "home", faction: "neighbors", job: "the city center" };
// Each name gets a word that says what it is: "Your faction members from The Covenant", "near your company, X".
const FORM = { name: (v) => v, property: (v) => v + " property", faction: (v) => "faction members from " + (/^the /i.test(v) ? v : "the " + v) + " faction", job: (v) => "your company, " + v };
export function fill(text, slots) {
  return String(text || "").replace(/\{(name|property|faction|job)\}/g, (_, k) => (slots && slots[k] ? FORM[k](slots[k]) : FALLBACK[k]));
}

// Replays of closed cases: the player sends UNLOCK_XANAX Xanax with the text "minigame case N".
// UNLOCK_PRICE ($2m cash) stays valid only for players on script 1.0.14 or older, which still show "$2m".
export const UNLOCK_XANAX = 3;
export const UNLOCK_PRICE = 2000000;
export function caseNo(id) {
  const m = /^c(\d+)$/.exec(String(id || ""));
  return m ? Number(m[1]) : 0;
}
export function unlockNo(message) {
  const m = /^minigame case (\d+)$/.exec(normalize(message).replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim());
  return m ? Number(m[1]) : 0;
}

// The story so far: the intro, then one paragraph for each solved step, then the outro when the case is solved.
export function tale(data, step, done, slots) {
  const out = [];
  if (data.intro) out.push(fill(data.intro, slots));
  flatSteps(data).forEach((s) => {
    if ((done || s.index < step) && s.step.tale) out.push(fill(s.step.tale, slots));
  });
  if (done && data.outro) out.push(fill(data.outro, slots));
  return out;
}
