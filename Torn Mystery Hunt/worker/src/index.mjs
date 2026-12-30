// mystery-hunt: server for the Torn Mystery Hunt panel.
// Routes (all JSON, CORS open):
//   GET  /health                       liveness
//   GET  /state                        Authorization: ApiKey <player public key>; case, step, hints, board (only after the case is solved)
//   POST /answer   { answer }          same auth; checks one answer (more than 5 a minute -> 1 minute wait)
//   POST /owner    { key }             owner only: saves the Limited key that reads hint payments
//   POST /dev      { act, case }       owner only: developer tools (free hint, solve step, unlock all, refund, reset)
//   ?case=<id> on /state and /answer: replay a closed case the player unlocked (3x Xanax, "minigame case N")
//   POST /hint     { case }            spends the Xanax hint balance on the next hint of the current step
//   POST /unlock   { case }            spends 3 credits of the balance on a past (closed) case
//   POST /rate     { case, stars, text } a player who solved the case rates it (1-5 stars, feedback)
//   POST /hint, /answer, /unlock, /rate answer with { ..., state } (no second request)
//   GET  /pic?id=<case id>             no key (a case after the next one: owner or tester key): { src } = the case picture as a data URL (D1 table pics;
//                                      the first call copies it from the public repo, pics/<id>.jpg,
//                                      or the shared pics/case.jpg when the case has no own picture)
// Cron: every 5 minutes, reads the owner's events: hint Xanax goes to the player's balance.
// Player keys are never stored: only a SHA-256 hash, to skip a Torn lookup for one day.
import { DAY, CASE_DAYS, PRICES, UNLOCK_PRICE, UNLOCK_XANAX, normalize, isCorrect, parseCash, parseItem, isHintText, HINT_ITEM, unlockNo, caseNo, flatSteps, chapterDay, chapterOpen, caseClock, rateGate, fill, tale } from "./game.mjs";

import { CALLS, NEEDS, toRef, refreshCase } from "./clues.mjs";

const TORN = "https://api.torn.com/v2";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const POLL_GAP = 60000;
const PIC_URL = "https://raw.githubusercontent.com/Yoonutz/torn-scripts/main/Torn%20Mystery%20Hunt/pics/";

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...CORS } });
}
function fail(status, error) {
  return json({ error }, status);
}

export async function torn(path, key, fetcher = fetch) {
  const r = await fetcher(TORN + path, { headers: { Authorization: "ApiKey " + key } });
  const body = await r.json().catch(() => ({}));
  if (body && body.error) {
    const e = new Error(body.error.error || "Torn API error");
    e.code = body.error.code;
    throw e;
  }
  return body;
}

async function sha(text) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function keyOf(req) {
  const m = /^ApiKey\s+([A-Za-z0-9]{16})$/.exec(req.headers.get("Authorization") || "");
  return m ? m[1] : "";
}

// Testers: players the owner added in the developer section. They get the developer tools and see test cases.
// Only the owner sees and changes the list (meta "devs" = JSON array of player ids).
async function devIds(env) {
  try {
    const v = JSON.parse((await meta(env, "devs")) || "[]");
    return Array.isArray(v) ? v.map(Number).filter((x) => x > 0) : [];
  } catch {
    return [];
  }
}
async function isDev(env, id) {
  return String(id) === String(env.OWNER) || (await devIds(env)).includes(Number(id));
}
async function devList(env) {
  const out = [];
  for (const id of await devIds(env)) {
    const p = await env.DB.prepare("SELECT name FROM players WHERE id = ?").bind(id).first();
    out.push({ id, name: (p && p.name) || "" });
  }
  return out;
}

// A tester who did not open the game yet has no row in players: read the public name from Torn one time.
async function devNames(env, key, fetcher) {
  for (const d of await devList(env)) {
    if (d.name) continue;
    const b = await torn("/user/" + d.id + "/basic", key, fetcher).catch(() => null);
    const name = b && b.profile && b.profile.name;
    if (name) await env.DB.prepare("INSERT INTO players (id, name, slots, checked) VALUES (?, ?, '{}', 0) ON CONFLICT(id) DO UPDATE SET name = excluded.name").bind(d.id, name).run();
  }
}

async function meta(env, k) {
  const r = await env.DB.prepare("SELECT v FROM meta WHERE k = ?").bind(k).first();
  return r ? r.v : null;
}
async function setMeta(env, k, v) {
  await env.DB.prepare("INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(k, String(v)).run();
}

// Who owns the key, plus the story slots. Cached one day by key hash.
async function player(env, key, now, fetcher) {
  const hash = await sha(key);
  const row = await env.DB.prepare("SELECT id, name, slots, checked FROM players WHERE key_hash = ?").bind(hash).first();
  if (row && now - row.checked < DAY) return { id: row.id, name: row.name, slots: JSON.parse(row.slots || "{}") };
  const d = await torn("/user?selections=profile,faction,job&striptags=true", key, fetcher);
  const p = d.profile || {};
  if (!p.id) throw Object.assign(new Error("Torn did not return a player for this key"), { code: 2 });
  const slots = {
    name: p.name || "",
    property: (p.property && p.property.name) || "",
    faction: (d.faction && d.faction.name) || "",
    job: (d.job && d.job.name) || "",
  };
  await env.DB.prepare(
    "INSERT INTO players (id, name, slots, key_hash, checked) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, slots = excluded.slots, key_hash = excluded.key_hash, checked = excluded.checked",
  )
    .bind(p.id, p.name || "", JSON.stringify(slots), hash, now)
    .run();
  return { id: p.id, name: p.name || "", slots };
}

// The case that runs now, or the last closed one until the next starts; plus the next one.
// A case with data.testers (player ids) shows only to those players and to the owner's testers: a private test case.
async function cases(env, now, pid = null) {
  const tester = pid != null && (await isDev(env, pid));
  const seen = (r) => {
    const d = JSON.parse(r.data);
    if (d.demo) return false; // the demo case is never the weekly case
    const t = d.testers;
    return !Array.isArray(t) || tester || t.includes(pid);
  };
  const past = (await env.DB.prepare("SELECT id, start, data FROM cases WHERE start <= ? ORDER BY start DESC LIMIT 20").bind(now).all()).results || [];
  const future = (await env.DB.prepare("SELECT id, start, data FROM cases WHERE start > ? ORDER BY start ASC LIMIT 20").bind(now).all()).results || [];
  const cur = past.find(seen);
  const next = future.find(seen);
  const parse = (r) => (r ? { id: r.id, start: r.start, data: JSON.parse(r.data) } : null);
  return { cur: parse(cur), next: parse(next) };
}

const parseRow = (r) => (r ? { id: r.id, start: r.start, data: JSON.parse(r.data) } : null);

async function unlocked(env, caseId, pid) {
  return !!(await env.DB.prepare("SELECT 1 FROM unlocks WHERE case_id = ? AND player = ?").bind(caseId, pid).first());
}

// The case this request is about: a replay of an unlocked closed case (want), else the normal case.
async function pick(env, me, now, want) {
  const { cur, next } = await cases(env, now, me.id);
  if (want === DEMO) {
    const r = parseRow(await env.DB.prepare("SELECT id, start, data FROM cases WHERE id = ?").bind(DEMO).first());
    if (r) return { cur: r, next, replay: true, demo: true, live: cur };
  }
  if (want && caseNo(want)) {
    const r = parseRow(await env.DB.prepare("SELECT id, start, data FROM cases WHERE id = ?").bind(want).first());
    if (r && caseClock(r.start, now).status === "closed" && (await unlocked(env, r.id, me.id))) return { cur: r, next, replay: true, live: cur };
    // Developers (owner + testers) can play each case, also a closed case that they did not buy and a case that opens later.
    // They play it as a replay: all chapters open, not on the public leaderboard.
    if (r && (!cur || r.id !== cur.id) && (await isDev(env, me.id))) return { cur: r, next, replay: true, live: cur, devCase: true };
  }
  return { cur, next, replay: false, live: cur };
}

// The demo case: always open, all chapters open, free hints, no leaderboard. It shows how the game works.
export const DEMO = "demo";
// A replay has all chapters open and no end.
function clockOf(c, now, replay) {
  if (c.data && c.data.demo) return { status: "demo", open: 99, closes: 0, nextOpen: 0 };
  const k = caseClock(c.start, now);
  return replay ? { status: "replay", open: 99, closes: k.closes, nextOpen: 0 } : k;
}

// Short facts of a case for the Home page: the player's progress and, for the weekly case, the chapters open now.
async function summary(env, c, me, now) {
  if (!c) return null;
  const k = clockOf(c, now, false);
  const pr = await progress(env, c.id, me.id);
  return { id: c.id, no: caseNo(c.id), title: c.data.title, status: k.status, start: c.start, closes: k.closes, open: Math.min(k.open, 5), nextOpen: k.nextOpen, step: pr.step, total: flatSteps(c.data).length, doneAt: pr.done_at || null };
}

// Developers only: all cases that open later, with the developer's progress.
async function futureList(env, me, now) {
  const r = await env.DB.prepare("SELECT id, start, json_extract(data, '$.title') AS title FROM cases WHERE start > ? ORDER BY start ASC LIMIT 100").bind(now).all();
  const rows = (r.results || []).filter((x) => caseNo(x.id));
  const pr = await env.DB.prepare("SELECT case_id, step, done_at FROM progress WHERE player = ?").bind(me.id).all();
  const mine = new Map((pr.results || []).map((x) => [x.case_id, x]));
  const totals = await env.DB.prepare("SELECT c.id, count(*) AS n FROM cases c, json_each(c.data, '$.chapters') ch, json_each(ch.value, '$.steps') WHERE c.start > ? GROUP BY c.id").bind(now).all();
  const total = new Map((totals.results || []).map((x) => [x.id, x.n]));
  return rows.map((x) => ({ id: x.id, no: caseNo(x.id), title: x.title, start: x.start, step: (mine.get(x.id) || {}).step || 0, total: total.get(x.id) || 10, doneAt: (mine.get(x.id) || {}).done_at || null }));
}

// Closed public cases, newest first, with the player's unlock state.
async function past(env, me, now) {
  const r = await env.DB.prepare("SELECT id, start, json_extract(data, '$.title') AS title FROM cases WHERE start <= ? ORDER BY start DESC LIMIT 50").bind(now - CASE_DAYS * DAY).all();
  const u = await env.DB.prepare("SELECT case_id, at FROM unlocks WHERE player = ?").bind(me.id).all();
  const mine = new Map((u.results || []).map((x) => [x.case_id, x.at]));
  return (r.results || []).filter((x) => caseNo(x.id)).map((x) => ({ id: x.id, no: caseNo(x.id), title: x.title, start: x.start, unlocked: mine.has(x.id), unlockedAt: mine.get(x.id) || null }));
}

// The player's credit history, newest first, like the Torn event log:
// Xanax that added credits, hints bought with credits, past cases bought with credits or with a direct payment.
// at = milliseconds. credits = change of the balance (0 for a direct payment from an old script).
export async function history(env, pid, limit = 50) {
  const [p, u, h] = await Promise.all([
    env.DB.prepare("SELECT amount, at, result FROM payments WHERE player = ? AND (result LIKE 'balance +%' OR result LIKE 'unlock %') ORDER BY at DESC LIMIT ?").bind(pid, limit).all(),
    env.DB.prepare("SELECT u.case_id AS id, u.at AS at, json_extract(c.data, '$.title') AS title FROM unlocks u LEFT JOIN cases c ON c.id = u.case_id WHERE u.player = ? ORDER BY u.at DESC LIMIT ?").bind(pid, limit).all(),
    env.DB.prepare("SELECT h.tier AS tier, h.at AS at, json_extract(c.data, '$.title') AS title FROM hints h LEFT JOIN cases c ON c.id = h.case_id WHERE h.player = ? AND h.case_id != ? ORDER BY h.at DESC LIMIT ?").bind(pid, DEMO, limit).all(),
  ]);
  const out = [];
  const paid = new Set();
  for (const x of p.results || []) {
    if (x.result.startsWith("balance +")) {
      out.push({ at: x.at * 1000, kind: "xanax", credits: x.amount, text: `You sent ${x.amount} Xanax with the message. You got ${x.amount} credit${x.amount === 1 ? "" : "s"}.` });
    } else {
      const id = x.result.slice(7);
      paid.add(id + ":" + x.at * 1000);
      const c = (u.results || []).find((y) => y.id === id);
      const what = x.amount > 1000 ? "$" + Math.round(x.amount / 1e6) + "m" : x.amount + " Xanax";
      out.push({ at: x.at * 1000, kind: "case", credits: 0, text: `You paid ${what} for the past case ${(c && c.title) || id}.` });
    }
  }
  for (const x of u.results || []) {
    if (paid.has(x.id + ":" + x.at)) continue;
    out.push({ at: x.at, kind: "case", credits: -UNLOCK_XANAX, text: `You bought the past case ${x.title || x.id} for ${UNLOCK_XANAX} credits.` });
  }
  for (const x of h.results || []) {
    const n = PRICES[x.tier - 1] || 0;
    out.push({ at: x.at, kind: "hint", credits: -n, text: `You bought Hint ${x.tier} in ${x.title || "a case"} for ${n} credit${n === 1 ? "" : "s"}.` });
  }
  return out.sort((a, b) => b.at - a.at).slice(0, limit);
}

const changes = (r) => (r && r.meta ? r.meta.changes : r && r.changes) || 0;

// Ratings: a player who solved a case can give 1-5 stars and a short text. Developers see all of them, per case.
// "at" is the time of the first rating: the player can change the rating for 15 minutes after it.
const RATE_EDIT = 15 * 60000;
export async function rate(env, me, body, now) {
  const { cur } = await pick(env, me, now, (body && body.case) || "");
  if (!cur) return { error: "No case is open." };
  const pr = await progress(env, cur.id, me.id);
  if (!pr.done_at) return { error: "Solve the case first, then rate it." };
  const stars = Math.round(Number(body && body.stars));
  if (!(stars >= 1 && stars <= 5)) return { error: "Select 1 to 5 stars." };
  const text = String((body && body.text) || "").replace(/\s+/g, " ").trim().slice(0, 500);
  const r = await env.DB.prepare("INSERT INTO ratings (case_id, player, stars, text, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(case_id, player) DO UPDATE SET stars = excluded.stars, text = excluded.text WHERE ratings.at > ?")
    .bind(cur.id, me.id, stars, text, now, now - RATE_EDIT)
    .run();
  if (!changes(r)) return { error: "You can change a rating only for 15 minutes." };
  return { ok: true, done: "Thank you for the rating." };
}
// The average rating of each open or past case, for all players: { id: { avg, n } }. Later cases stay out.
async function starsOf(env, now) {
  const r = await env.DB.prepare("SELECT r.case_id AS id, AVG(r.stars) AS avg, COUNT(*) AS n FROM ratings r JOIN cases c ON c.id = r.case_id WHERE c.start <= ? GROUP BY r.case_id").bind(now).all();
  return Object.fromEntries((r.results || []).map((x) => [x.id, { avg: Math.round(x.avg * 10) / 10, n: x.n }]));
}
async function ratingsList(env) {
  const r = await env.DB.prepare(
    "SELECT r.case_id AS id, json_extract(c.data, '$.title') AS title, r.player, pl.name, r.stars, r.text, r.at FROM ratings r LEFT JOIN cases c ON c.id = r.case_id LEFT JOIN players pl ON pl.id = r.player ORDER BY r.at DESC LIMIT 300",
  ).all();
  const by = {};
  for (const x of r.results || []) {
    const c = (by[x.id] = by[x.id] || { id: x.id, title: x.title || x.id, n: 0, sum: 0, list: [] });
    c.n++;
    c.sum += x.stars;
    if (c.list.length < 20) c.list.push({ player: x.player, name: x.name || "", stars: x.stars, text: x.text || "", at: x.at });
  }
  return Object.values(by).map((c) => ({ id: c.id, title: c.title, n: c.n, avg: Math.round((c.sum / c.n) * 10) / 10, list: c.list }));
}

async function progress(env, caseId, pid) {
  const r = await env.DB.prepare("SELECT step, done_at, wait_until FROM progress WHERE case_id = ? AND player = ?").bind(caseId, pid).first();
  return r || { step: 0, done_at: null, wait_until: 0 };
}

async function bought(env, caseId, pid, step) {
  const r = await env.DB.prepare("SELECT tier FROM hints WHERE case_id = ? AND player = ? AND step = ? ORDER BY tier").bind(caseId, pid, step).all();
  return (r.results || []).map((x) => x.tier);
}

// The winner board counts only finishes before the case closed: replays are not on it.
// Runs touched by the developer tools stay off the board, but the owner or tester sees their own, marked "dev".
async function board(env, caseId, closes, viewer = 0, owner = false) {
  const r = await env.DB.prepare(
    "SELECT p.player AS id, pl.name AS name, p.done_at AS at, (SELECT COUNT(*) FROM hints h WHERE h.case_id = p.case_id AND h.player = p.player) AS hints, EXISTS (SELECT 1 FROM meta m WHERE m.k = 'dev:' || p.case_id || ':' || p.player) AS dev FROM progress p LEFT JOIN players pl ON pl.id = p.player WHERE p.case_id = ? AND p.done_at IS NOT NULL AND p.done_at < ? ORDER BY p.done_at ASC",
  )
    .bind(caseId, closes)
    .all();
  return (r.results || []).filter((x) => !x.dev || (owner && String(x.id) === String(viewer))).map((x) => (x.dev ? { ...x, dev: true } : (delete x.dev, x)));
}

export async function state(env, me, now, want = "") {
  const { cur, next, replay, demo, live } = await pick(env, me, now, want);
  const devOn = await isDev(env, me.id);
  const isOwner = String(me.id) === String(env.OWNER);
  // The last case that the player opened, on any device: the Home page offers "Continue" for it.
  // The script asks with ?case=<id> (or ?case=live for the weekly case) only when a case is on screen.
  if (want && cur) await env.DB.prepare("INSERT INTO active (player, case_id) VALUES (?, ?) ON CONFLICT(player) DO UPDATE SET case_id = excluded.case_id").bind(me.id, replay ? cur.id : "live").run();
  // Independent reads go to the database at the same time: one wait in place of ten.
  const [ownerKey, balance, hist, devs, clueErr, pastList, demoSum, liveSum, last, ratings, stars] = await Promise.all([
    meta(env, "owner_key"),
    balanceOf(env, me.id),
    history(env, me.id),
    isOwner ? devList(env) : undefined,
    isOwner ? meta(env, "clues_errors") : undefined,
    past(env, me, now),
    env.DB.prepare("SELECT id, start, data FROM cases WHERE id = ?").bind(DEMO).first().then((r) => summary(env, parseRow(r), me, now)),
    summary(env, live, me, now),
    env.DB.prepare("SELECT case_id FROM active WHERE player = ?").bind(me.id).first(),
    devOn ? ratingsList(env) : undefined,
    starsOf(env, now),
  ]);
  const future = devOn ? await futureList(env, me, now) : undefined;
  const out = {
    player: { id: me.id, name: me.name },
    owner: isOwner,
    ownerReady: !!ownerKey,
    prices: PRICES,
    next: next ? { id: next.id, title: next.data.title, start: next.start } : null,
    case: null,
    unlockPrice: UNLOCK_PRICE,
    unlockXanax: UNLOCK_XANAX,
    balance,
    history: hist,
    dev: devOn ? DEV : undefined,
    devs,
    clueErrors: isOwner ? JSON.parse(clueErr || "[]") : undefined,
    ratings, // developers only: ratings and feedback per case
    future, // developers only: all cases that open later (playable for them)
    stars, // average rating per case, for the Cases list
    past: pastList,
    demo: demoSum,
    live: liveSum,
  };
  if (last) {
    const id = last.case_id;
    const row = id === "live" ? live : id === DEMO || devOn || (await unlocked(env, id, me.id)) ? parseRow(await env.DB.prepare("SELECT id, start, data FROM cases WHERE id = ?").bind(id).first()) : null;
    const sm = await summary(env, row, me, now);
    if (sm && !sm.doneAt) out.resume = { ...sm, id: id === "live" ? "" : id };
  }
  if (!cur) return out;
  const steps = flatSteps(cur.data);
  const clock = clockOf(cur, now, replay);
  const pr = await progress(env, cur.id, me.id);
  const c = { no: caseNo(cur.id), id: cur.id, title: cur.data.title, status: clock.status, start: cur.start, closes: clock.closes, nextOpen: clock.nextOpen, total: steps.length, step: pr.step, waitUntil: pr.wait_until > now ? pr.wait_until : 0 };
  // Only a player who solved the case gets the leaderboard: other players could ask the names on it for the answers.
  // No board at all (not an empty one): the script versions before 1.0.50 then show no leaderboard box.
  if (demo) c.board = [];
  else if (pr.done_at || devOn) c.board = await board(env, cur.id, clock.closes, me.id, devOn);
  if (demo) c.demo = true;
  c.tale = tale(cur.data, pr.step, !!pr.done_at, me.slots);
  // The chapters reached so far: title and step subtitles (solved steps and the open step). Nothing past them,
  // so a locked chapter or step gives nothing away. A solved case shows all of them.
  const nCh = (cur.data.chapters || []).length;
  // The shape of the case: the number of steps in each chapter (no titles, no text: nothing to spoil).
  c.shape = (cur.data.chapters || []).map((ch) => (ch.steps || []).length);
  const reach = pr.done_at ? steps.length - 1 : pr.step;
  const outline = [];
  for (const x of steps) {
    if (x.index > reach) break;
    if (!pr.done_at && x.index === reach && !chapterOpen(x.chapter, nCh, clock.open)) break;
    const ch = (outline[x.chapter] = outline[x.chapter] || { title: x.title, steps: [] });
    ch.steps.push(fill(x.step.sub || "", me.slots) || x.label);
  }
  c.chapters = outline.filter(Boolean);
  if (pr.done_at) {
    c.doneAt = pr.done_at;
    const my = await env.DB.prepare("SELECT stars, text, at FROM ratings WHERE case_id = ? AND player = ?").bind(cur.id, me.id).first();
    c.rating = my ? { stars: my.stars, text: my.text || "", until: my.at + RATE_EDIT } : null;
    c.place = c.board.findIndex((b) => b.id === me.id) + 1 || null;
    c.outro = fill(cur.data.outro, me.slots);
  }
  if (clock.status === "closed") {
    c.solution = steps.map((s) => ({ label: s.label, answer: (s.step.answers || [])[0] || "" }));
  } else if (!pr.done_at) {
    const s = steps[pr.step];
    const prev = steps[pr.step - 1];
    c.current = { label: s.label, sub: fill(s.step.sub || "", me.slots) || s.label, chapter: s.chapter + 1, title: s.title, locked: !chapterOpen(s.chapter, nCh, clock.open), opensAt: cur.start + chapterDay(s.chapter, nCh) * DAY };
    if (!c.current.locked) {
      c.current.note = fill((s.step.lead ? s.step.lead + " " : "") + s.step.note, me.slots);
      if (s.step.options) c.current.options = s.step.options;
      if (s.step.cards) c.current.cards = s.step.cards;
    }
    if (pr.step === 0 && cur.data.intro) c.intro = fill(cur.data.intro, me.slots);
    if (prev && prev.step.line) c.story = fill(prev.step.line, me.slots);
    const got = await bought(env, cur.id, me.id, pr.step);
    c.hints = got.map((t) => ({ tier: t, text: fill((s.step.hints || [])[t - 1], me.slots) }));
    c.nextHint = got.length < PRICES.length ? { tier: got.length + 1, price: demo ? 0 : PRICES[got.length] } : null;
  }
  out.case = c;
  return out;
}

export async function answer(env, me, text, now, want = "") {
  const { cur, replay } = await pick(env, me, now, want);
  if (!cur) return { error: "No case is open." };
  const clock = clockOf(cur, now, replay);
  if (clock.status !== "open" && !replay) return { error: "This case is closed." };
  const steps = flatSteps(cur.data);
  const pr = await progress(env, cur.id, me.id);
  if (pr.done_at) return { error: "You solved this case." };
  const s = steps[pr.step];
  if (!chapterOpen(s.chapter, (cur.data.chapters || []).length, clock.open)) return { error: "This chapter is not open yet.", opensAt: cur.start + chapterDay(s.chapter, (cur.data.chapters || []).length) * DAY };
  if (!normalize(text)) return { error: "Type an answer." };
  const tr = await env.DB.prepare("SELECT at FROM tries WHERE player = ? AND at > ?").bind(me.id, now - 120000).all();
  const gate = rateGate((tr.results || []).map((x) => x.at), pr.wait_until, now);
  if (!gate.ok) {
    await env.DB.prepare("INSERT INTO progress (case_id, player, step, wait_until) VALUES (?, ?, ?, ?) ON CONFLICT(case_id, player) DO UPDATE SET wait_until = excluded.wait_until")
      .bind(cur.id, me.id, pr.step, gate.waitUntil)
      .run();
    return { wait: true, waitUntil: gate.waitUntil };
  }
  await env.DB.batch([
    env.DB.prepare("INSERT INTO tries (player, at) VALUES (?, ?)").bind(me.id, now),
    env.DB.prepare("DELETE FROM tries WHERE player = ? AND at < ?").bind(me.id, now - 120000),
  ]);
  if (!isCorrect(s.step, text)) return { correct: false };
  const step = pr.step + 1;
  const done = step >= steps.length ? now : null;
  await env.DB.batch([
    env.DB.prepare("INSERT INTO progress (case_id, player, step, done_at, wait_until) VALUES (?, ?, ?, ?, 0) ON CONFLICT(case_id, player) DO UPDATE SET step = excluded.step, done_at = excluded.done_at").bind(cur.id, me.id, step, done),
    env.DB.prepare("INSERT OR IGNORE INTO step_log (case_id, player, step, at) VALUES (?, ?, ?, ?)").bind(cur.id, me.id, step, now),
  ]);
  return { correct: true, done: !!done, line: fill(s.step.line, me.slots) };
}

// Live clues: build the steps with a source (step.live) again from fresh Torn data, so that a changed price,
// count or text in Torn never makes a wrong step. Runs once a day (before the next chapter opens) and when a
// player buys a past case. A step that cannot be built again keeps its old text; the owner sees the error.
export async function checkClues(env, now, fetcher = fetch, only = null) {
  const rows = ((only ? await env.DB.prepare("SELECT id, start, data FROM cases WHERE id = ?").bind(only).all() : await env.DB.prepare("SELECT id, start, data FROM cases").all()).results || [])
    .map((r) => ({ ...r, data: JSON.parse(r.data) }))
    .filter((r) => r.data.chapters && r.data.chapters.some((ch) => ch.steps.some((st) => st.live)));
  if (!rows.length) return { checked: 0 };
  const key = await meta(env, "owner_key");
  if (!key) return { skipped: "no owner key" };
  const parts = new Set(rows.flatMap((r) => r.data.chapters.flatMap((ch) => ch.steps.flatMap((st) => (st.live && NEEDS[st.live.t]) || []))));
  const ref = {};
  for (const p of parts) ref[p] = toRef(p, await torn(CALLS[p], key, fetcher));
  const errors = [];
  let updated = 0;
  for (const r of rows) {
    const res = refreshCase(r.data, ref);
    res.errors.forEach((e) => errors.push(r.id + " " + e));
    if (res.changed) {
      await env.DB.prepare("UPDATE cases SET data = ? WHERE id = ?").bind(JSON.stringify(res.data), r.id).run();
      updated++;
    }
  }
  if (!only) {
    await setMeta(env, "clues_at", now);
    await setMeta(env, "clues_errors", JSON.stringify(errors));
  }
  return { checked: rows.length, updated, errors };
}

// Reads the owner's events since the last read and opens hints paid with "minigame hint".
export async function poll(env, now, fetcher = fetch) {
  const key = await meta(env, "owner_key");
  if (!key) return { skipped: "no owner key" };
  await setMeta(env, "events_at", now);
  const from = Number((await meta(env, "events_from")) || Math.floor(now / 1000) - 3600);
  const d = await torn("/user/events?limit=100&sort=asc&striptags=false&from=" + from, key, fetcher);
  const events = d.events || [];
  let last = from;
  const done = [];
  for (const ev of events) {
    last = Math.max(last, ev.timestamp || 0);
    // Hints: Xanax with the text "mystery hunt minigame". Replays: 3x Xanax (or $2m from old scripts) with the text "minigame case N".
    const it = parseItem(ev.event);
    const isX = it && it.item === HINT_ITEM;
    const xan = isX && isHintText(it.message) ? { amount: it.qty, from: it.from } : null;
    const money = it ? null : parseCash(ev.event);
    const pay = xan ? null : isX ? { amount: it.qty, from: it.from, message: it.message, need: UNLOCK_XANAX } : money ? { ...money, need: UNLOCK_PRICE } : null;
    const no = pay ? unlockNo(pay.message) : 0;
    const cash = xan || (no ? pay : null);
    if (!cash) continue;
    const seen = await env.DB.prepare("SELECT 1 FROM payments WHERE event_id = ?").bind(ev.id).first();
    if (seen) continue;
    let result = "no open case";
    if (xan) {
      // Hint Xanax goes to the player's hint balance. The player spends it on the page (POST /hint).
      await env.DB.prepare("INSERT INTO balance (player, xanax) VALUES (?, ?) ON CONFLICT(player) DO UPDATE SET xanax = xanax + excluded.xanax").bind(cash.from, cash.amount).run();
      result = "balance +" + cash.amount;
    } else if (no) {
      const all = (await env.DB.prepare("SELECT id, start FROM cases").all()).results || [];
      const r = all.find((x) => caseNo(x.id) === no);
      if (!r || caseClock(r.start, now).status !== "closed") result = "case " + no + " is not closed";
      else if (cash.amount !== cash.need) result = "amount does not match unlock";
      else {
        await env.DB.prepare("INSERT OR IGNORE INTO unlocks (case_id, player, at) VALUES (?, ?, ?)").bind(r.id, cash.from, ev.timestamp * 1000).run();
        result = "unlock " + r.id;
      }
    }
    await env.DB.prepare("INSERT OR IGNORE INTO payments (event_id, player, amount, at, result) VALUES (?, ?, ?, ?, ?)").bind(ev.id, cash.from, cash.amount, ev.timestamp, result).run();
    done.push(result);
  }
  await setMeta(env, "events_from", last);
  return { read: events.length, payments: done };
}

async function balanceOf(env, pid) {
  const r = await env.DB.prepare("SELECT xanax FROM balance WHERE player = ?").bind(pid).first();
  return (r && r.xanax) || 0;
}

// Buy a closed case (a replay) with UNLOCK_XANAX credits from the balance.
export async function buyCase(env, me, caseId, now) {
  const r = await env.DB.prepare("SELECT id, start FROM cases WHERE id = ?").bind(String(caseId || "")).first();
  if (!r || !caseNo(r.id) || caseClock(r.start, now).status !== "closed") return { error: "This case is not a past case." };
  if (await unlocked(env, r.id, me.id)) return { ok: true, balance: await balanceOf(env, me.id) };
  const u = await env.DB.prepare("UPDATE balance SET xanax = xanax - ? WHERE player = ? AND xanax >= ?").bind(UNLOCK_XANAX, me.id, UNLOCK_XANAX).run();
  const changed = u && u.meta ? u.meta.changes : u && u.changes;
  if (!changed) return { error: "Not enough credits: a past case costs " + UNLOCK_XANAX + " credits." };
  await checkClues(env, now, fetch, r.id).catch(() => null); // the bought case gets fresh Torn facts
  await env.DB.prepare("INSERT OR IGNORE INTO unlocks (case_id, player, at) VALUES (?, ?, ?)").bind(r.id, me.id, now).run();
  return { ok: true, balance: await balanceOf(env, me.id) };
}

// Buy the next hint of the current step with the Xanax balance: 1, 2 or 3 Xanax.
export async function buyHint(env, me, want, now, asked = 0) {
  const { cur, replay, demo } = await pick(env, me, now, want || "");
  if (!cur) return { error: "No case is open." };
  const clock = clockOf(cur, now, replay);
  if (clock.status !== "open" && !replay) return { error: "This case is closed." };
  const steps = flatSteps(cur.data);
  const pr = await progress(env, cur.id, me.id);
  if (pr.done_at || pr.step >= steps.length) return { error: "You solved this case." };
  if (demo) {
    // Demo hints are free: they only show how hints work.
    const got = await bought(env, cur.id, me.id, pr.step);
    if (got.length >= PRICES.length) return { error: "All 3 hints are open." };
    if (asked && asked !== got.length + 1) return { error: "Hint " + asked + " is already open." };
    await env.DB.prepare("INSERT OR IGNORE INTO hints (case_id, player, step, tier, at) VALUES (?, ?, ?, ?, ?)").bind(cur.id, me.id, pr.step, got.length + 1, now).run();
    return { ok: true, tier: got.length + 1, balance: await balanceOf(env, me.id) };
  }
  if (!chapterOpen(steps[pr.step].chapter, (cur.data.chapters || []).length, clock.open)) return { error: "This chapter is not open yet." };
  const got = await bought(env, cur.id, me.id, pr.step);
  if (got.length >= PRICES.length) return { error: "All 3 hints are open." };
  const tier = got.length + 1;
  // A second press (or a slow network) asks for a hint that is already open: no second payment.
  if (asked && asked !== tier) return { error: "Hint " + asked + " is already open." };
  const price = PRICES[tier - 1];
  if ((await balanceOf(env, me.id)) < price) return { error: "Not enough credits: Hint " + tier + " costs " + price + (price === 1 ? " credit." : " credits.") };
  // The hint row first: two requests at the same time cannot both get it, so only one of them pays.
  const ins = await env.DB.prepare("INSERT OR IGNORE INTO hints (case_id, player, step, tier, at) VALUES (?, ?, ?, ?, ?)").bind(cur.id, me.id, pr.step, tier, now).run();
  if (!changes(ins)) return { error: "Hint " + tier + " is already open." };
  const r = await env.DB.prepare("UPDATE balance SET xanax = xanax - ? WHERE player = ? AND xanax >= ?").bind(price, me.id, price).run();
  if (!changes(r)) {
    await env.DB.prepare("DELETE FROM hints WHERE case_id = ? AND player = ? AND step = ? AND tier = ?").bind(cur.id, me.id, pr.step, tier).run();
    return { error: "Not enough credits: Hint " + tier + " costs " + price + (price === 1 ? " credit." : " credits.") };
  }
  return { ok: true, tier, balance: await balanceOf(env, me.id) };
}

// Developer tools: only the owner's key and the keys of his testers pass. Adding or removing testers: owner only. The script only shows what the server sends here.
const DEV = [
  { act: "hint", label: "Open the next hint (free)" },
  { act: "solve", label: "Solve this step" },
  { act: "solveall", label: "Solve the full case" },
  { act: "balance", label: "Add 6 credits to my balance (free)" },
  { act: "unbalance", label: "Remove 6 credits from my balance" },
  { act: "unlock", label: "Unlock all closed cases" },
  { act: "reset", label: "Reset my progress in this case" },
];
export async function dev(env, me, body, now) {
  if (!(await isDev(env, me.id))) return { error: "Only the game owner and the testers can do this." };
  const act = body && body.act;
  if (act === "adddev" || act === "deldev") {
    if (String(me.id) !== String(env.OWNER)) return { error: "Only the game owner can do this." };
    const id = Number(String((body && body.player) || "").replace(/\D/g, ""));
    if (!(id > 0) || String(id) === String(env.OWNER)) return { error: "Type the player ID, for example 2805199." };
    const ids = (await devIds(env)).filter((x) => x !== id);
    if (act === "adddev") ids.push(id);
    await setMeta(env, "devs", JSON.stringify(ids));
    return { ok: true, done: act === "adddev" ? "Tester [" + id + "] added." : "Tester [" + id + "] removed." };
  }
  if (act === "balance") {
    await env.DB.prepare("INSERT INTO balance (player, xanax) VALUES (?, 6) ON CONFLICT(player) DO UPDATE SET xanax = xanax + 6").bind(me.id).run();
    return { ok: true, done: "Balance: " + (await balanceOf(env, me.id)) + " credits." };
  }
  if (act === "unbalance") {
    await env.DB.prepare("UPDATE balance SET xanax = MAX(xanax - 6, 0) WHERE player = ?").bind(me.id).run();
    return { ok: true, done: "Balance: " + (await balanceOf(env, me.id)) + " credits." };
  }
  if (act === "unlock") {
    const list = await past(env, me, now);
    for (const p of list) await env.DB.prepare("INSERT OR IGNORE INTO unlocks (case_id, player, at) VALUES (?, ?, ?)").bind(p.id, me.id, now).run();
    return { ok: true, done: "Unlocked " + list.length + " closed case(s)." };
  }
  if (act === "refund") {
    // A bought past case goes back to its first state: locked, credits returned, no progress, hints or rating of this player.
    const id = String((body && body.refund) || "");
    const d = await env.DB.prepare("DELETE FROM unlocks WHERE case_id = ? AND player = ?").bind(id, me.id).run();
    if (!changes(d)) return { error: "You did not buy this case." };
    await env.DB.prepare("INSERT INTO balance (player, xanax) VALUES (?, ?) ON CONFLICT(player) DO UPDATE SET xanax = xanax + excluded.xanax").bind(me.id, UNLOCK_XANAX).run();
    const mine = ["progress", "hints", "step_log", "ratings", "active"].map((t) => env.DB.prepare("DELETE FROM " + t + " WHERE case_id = ? AND player = ?").bind(id, me.id));
    await env.DB.batch([...mine, env.DB.prepare("DELETE FROM meta WHERE k = ?").bind("dev:" + id + ":" + me.id)]);
    return { ok: true, done: "Case locked again. You got " + UNLOCK_XANAX + " credits." };
  }
  const { cur, replay } = await pick(env, me, now, (body && body.case) || "");
  if (!cur) return { error: "No case." };
  const steps = flatSteps(cur.data);
  const pr = await progress(env, cur.id, me.id);
  const mark = env.DB.prepare("INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind("dev:" + cur.id + ":" + me.id, String(now));
  if (act === "reset") {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM progress WHERE case_id = ? AND player = ?").bind(cur.id, me.id),
      env.DB.prepare("DELETE FROM hints WHERE case_id = ? AND player = ?").bind(cur.id, me.id),
      env.DB.prepare("DELETE FROM step_log WHERE case_id = ? AND player = ?").bind(cur.id, me.id),
      env.DB.prepare("DELETE FROM meta WHERE k = ?").bind("dev:" + cur.id + ":" + me.id),
    ]);
    return { ok: true, done: "Progress reset." };
  }
  if (pr.done_at || pr.step >= steps.length) return { error: "You solved this case. Reset it first." };
  if (act === "hint") {
    const got = await bought(env, cur.id, me.id, pr.step);
    if (got.length >= PRICES.length) return { error: "All 3 hints are open." };
    await env.DB.batch([env.DB.prepare("INSERT OR IGNORE INTO hints (case_id, player, step, tier, at) VALUES (?, ?, ?, ?, ?)").bind(cur.id, me.id, pr.step, got.length + 1, now), mark]);
    return { ok: true, done: "Hint " + (got.length + 1) + " open." };
  }
  if (act === "solveall") {
    const left = [];
    for (let i = pr.step + 1; i <= steps.length; i++) left.push(env.DB.prepare("INSERT OR IGNORE INTO step_log (case_id, player, step, at) VALUES (?, ?, ?, ?)").bind(cur.id, me.id, i, now));
    await env.DB.batch([
      env.DB.prepare("INSERT INTO progress (case_id, player, step, done_at, wait_until) VALUES (?, ?, ?, ?, 0) ON CONFLICT(case_id, player) DO UPDATE SET step = excluded.step, done_at = excluded.done_at").bind(cur.id, me.id, steps.length, now),
      ...left,
      mark,
    ]);
    return { ok: true, done: "Case solved." };
  }
  if (act === "solve") {
    const step = pr.step + 1;
    const done = step >= steps.length ? now : null;
    await env.DB.batch([
      env.DB.prepare("INSERT INTO progress (case_id, player, step, done_at, wait_until) VALUES (?, ?, ?, ?, 0) ON CONFLICT(case_id, player) DO UPDATE SET step = excluded.step, done_at = excluded.done_at").bind(cur.id, me.id, step, done),
      env.DB.prepare("INSERT OR IGNORE INTO step_log (case_id, player, step, at) VALUES (?, ?, ?, ?)").bind(cur.id, me.id, step, now),
      mark,
    ]);
    return { ok: true, done: "Step " + steps[pr.step].label + " solved." };
  }
  return { error: "Unknown developer action." };
}

async function ownerKey(env, me, body, fetcher) {
  if (String(me.id) !== String(env.OWNER)) return fail(403, "Only the game owner can do this.");
  const key = body && typeof body.key === "string" ? body.key.trim() : "";
  if (!/^[A-Za-z0-9]{16}$/.test(key)) return fail(400, "A Torn key has 16 letters and digits.");
  const basic = await torn("/user/basic", key, fetcher);
  const id = basic.profile && basic.profile.id;
  if (String(id) !== String(env.OWNER)) return fail(403, "This key is not from the owner account.");
  await torn("/user/events?limit=1", key, fetcher); // a Public key fails here: Limited is necessary
  await setMeta(env, "owner_key", key);
  return json({ ok: true });
}

// True for a case that starts after the next case: its picture is only for the owner and the testers.
export async function picHidden(env, id, now) {
  const c = await env.DB.prepare("SELECT start FROM cases WHERE id = ?").bind(id).first();
  if (!c || c.start <= now) return false;
  const next = await env.DB.prepare("SELECT id FROM cases WHERE start > ? ORDER BY start ASC LIMIT 1").bind(now).first();
  return !next || next.id !== id;
}

// A case picture: kept in D1 as a data URL. The first call copies it from the public repo.
export async function picture(env, id, now, fetcher = fetch) {
  if (!/^[a-z0-9]{1,12}$/.test(id || "")) return null;
  const row = await env.DB.prepare("SELECT src FROM pics WHERE id = ?").bind(id).first();
  if (row) return row.src;
  const known = await env.DB.prepare("SELECT 1 FROM cases WHERE id = ?").bind(id).first();
  if (!known) return null;
  let r = await fetcher(PIC_URL + id + ".jpg");
  if (!r.ok) r = await fetcher(PIC_URL + "case.jpg"); // a case with no own picture gets the shared one
  if (!r.ok) return null;
  const bytes = new Uint8Array(await r.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const src = "data:image/jpeg;base64," + btoa(bin);
  await env.DB.prepare("INSERT OR REPLACE INTO pics (id, src, at) VALUES (?, ?, ?)").bind(id, src, now).run();
  return src;
}

export default {
  async fetch(req, env, ctx, fetcher = fetch) {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    const url = new URL(req.url);
    if (url.pathname === "/health") return json({ ok: true });
    if (req.method === "GET" && url.pathname === "/pic") {
      const id = url.searchParams.get("id") || "";
      const now = Date.now();
      // A future case: players see only the next one. Later cases: only the owner and the testers.
      const later = await picHidden(env, id, now);
      if (later) {
        const k = keyOf(req);
        const me = k ? await player(env, k, now, fetcher).catch(() => null) : null;
        if (!me || !(await isDev(env, me.id))) return fail(404, "No picture.");
      }
      const src = await picture(env, id, now, fetcher).catch(() => null);
      if (!src) return fail(404, "No picture.");
      return new Response(JSON.stringify({ src }), { headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": later ? "private, no-store" : "public, max-age=86400", ...CORS } });
    }
    if (env.PER_IP) {
      const ip = req.headers.get("CF-Connecting-IP") || "x";
      const { success } = await env.PER_IP.limit({ key: ip });
      if (!success) return fail(429, "Too many requests. Wait one minute.");
    }
    const key = keyOf(req);
    if (!key) return fail(401, "Put your Torn API key (Public) in the panel.");
    const now = Date.now();
    let me;
    try {
      me = await player(env, key, now, fetcher);
    } catch (e) {
      return fail(e.code === 2 ? 401 : 502, e.code === 2 ? "Torn does not accept this key." : "Torn API: " + e.message);
    }
    try {
      if (req.method === "GET" && url.pathname === "/state") {
        const last = Number((await meta(env, "events_at")) || 0);
        if (now - last > POLL_GAP && ctx && ctx.waitUntil) ctx.waitUntil(poll(env, now, fetcher).catch(() => {}));
        if (String(me.id) === String(env.OWNER)) await devNames(env, key, fetcher);
        return json(await state(env, me, now, url.searchParams.get("case") || ""));
      }
      // Each action answers with the new state, so the panel needs no second request.
      const withState = async (r, want) => json({ ...r, state: await state(env, me, Date.now(), want) });
      if (req.method === "POST" && url.pathname === "/answer") {
        const body = await req.json().catch(() => ({}));
        return withState(await answer(env, me, body.answer, now, body.case || ""), body.case || "");
      }
      if (req.method === "POST" && url.pathname === "/unlock") {
        const body = await req.json().catch(() => ({}));
        return withState(await buyCase(env, me, body.case, now), String(body.case || ""));
      }
      if (req.method === "POST" && url.pathname === "/hint") {
        const body = await req.json().catch(() => ({}));
        return withState(await buyHint(env, me, body.case || "", now, Number(body.tier) || 0), body.case || "");
      }
      if (req.method === "POST" && url.pathname === "/rate") {
        const body = await req.json().catch(() => ({}));
        return withState(await rate(env, me, body, now), body.case || "");
      }
      if (req.method === "POST" && url.pathname === "/dev") {
        // The answer carries the new state, so the panel needs no second request.
        const body = await req.json().catch(() => ({}));
        const r = await dev(env, me, body, now);
        if (body.act === "adddev" && r.ok) await devNames(env, key, fetcher);
        return json({ ...r, state: await state(env, me, Date.now(), body.case || "") });
      }
      if (req.method === "POST" && url.pathname === "/owner") return ownerKey(env, me, await req.json().catch(() => ({})), fetcher);
      return fail(404, "Not found.");
    } catch (e) {
      return fail(500, "Server error: " + e.message);
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(poll(env, Date.now()).catch((e) => console.error("poll", e.message)));
    // Once a day, near 00:00 TCT (when the next chapter opens): check the live clues.
    ctx.waitUntil(
      (async () => {
        const now = Date.now();
        const last = Number((await meta(env, "clues_at")) || 0);
        if (now - last > 20 * 3600000 && new Date(now).getUTCHours() === 23 && new Date(now).getUTCMinutes() >= 40) await checkClues(env, now);
      })().catch((e) => console.error("clues", e.message)),
    );
  },
};
