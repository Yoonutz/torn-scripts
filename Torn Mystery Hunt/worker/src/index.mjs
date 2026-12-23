// mystery-hunt: server for the Torn Mystery Hunt panel.
// Routes (all JSON, CORS open):
//   GET  /health                       liveness
//   GET  /state                        Authorization: ApiKey <player public key>; case, step, hints, board
//   POST /answer   { answer }          same auth; checks one answer (more than 5 a minute -> 1 minute wait)
//   POST /owner    { key }             owner only: saves the Limited key that reads hint payments
// Cron: every 5 minutes, reads the owner's events and opens paid hints.
// Player keys are never stored: only a SHA-256 hash, to skip a Torn lookup for one day.
import { DAY, PRICES, normalize, isCorrect, parseCash, isHintText, flatSteps, caseClock, rateGate, nextHint, fill } from "./game.mjs";

const TORN = "https://api.torn.com/v2";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const POLL_GAP = 60000;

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
// A case with data.testers (player ids) shows only to those players: a private test case.
async function cases(env, now, pid = null) {
  const seen = (r) => {
    const t = JSON.parse(r.data).testers;
    return !Array.isArray(t) || t.includes(pid);
  };
  const past = (await env.DB.prepare("SELECT id, start, data FROM cases WHERE start <= ? ORDER BY start DESC LIMIT 20").bind(now).all()).results || [];
  const future = (await env.DB.prepare("SELECT id, start, data FROM cases WHERE start > ? ORDER BY start ASC LIMIT 20").bind(now).all()).results || [];
  const cur = past.find(seen);
  const next = future.find(seen);
  const parse = (r) => (r ? { id: r.id, start: r.start, data: JSON.parse(r.data) } : null);
  return { cur: parse(cur), next: parse(next) };
}

async function progress(env, caseId, pid) {
  const r = await env.DB.prepare("SELECT step, done_at, wait_until FROM progress WHERE case_id = ? AND player = ?").bind(caseId, pid).first();
  return r || { step: 0, done_at: null, wait_until: 0 };
}

async function bought(env, caseId, pid, step) {
  const r = await env.DB.prepare("SELECT tier FROM hints WHERE case_id = ? AND player = ? AND step = ? ORDER BY tier").bind(caseId, pid, step).all();
  return (r.results || []).map((x) => x.tier);
}

async function board(env, caseId) {
  const r = await env.DB.prepare(
    "SELECT p.player AS id, pl.name AS name, p.done_at AS at, (SELECT COUNT(*) FROM hints h WHERE h.case_id = p.case_id AND h.player = p.player) AS hints FROM progress p LEFT JOIN players pl ON pl.id = p.player WHERE p.case_id = ? AND p.done_at IS NOT NULL ORDER BY p.done_at ASC LIMIT 50",
  )
    .bind(caseId)
    .all();
  return r.results || [];
}

export async function state(env, me, now) {
  const { cur, next } = await cases(env, now, me.id);
  const out = {
    player: { id: me.id, name: me.name },
    owner: String(me.id) === String(env.OWNER),
    ownerReady: !!(await meta(env, "owner_key")),
    prices: PRICES,
    next: next ? { title: next.data.title, start: next.start } : null,
    case: null,
  };
  if (!cur) return out;
  const steps = flatSteps(cur.data);
  const clock = caseClock(cur.start, now);
  const pr = await progress(env, cur.id, me.id);
  const c = { id: cur.id, title: cur.data.title, status: clock.status, start: cur.start, closes: clock.closes, nextOpen: clock.nextOpen, total: steps.length, step: pr.step, waitUntil: pr.wait_until > now ? pr.wait_until : 0 };
  c.board = await board(env, cur.id);
  if (pr.done_at) {
    c.doneAt = pr.done_at;
    c.place = c.board.findIndex((b) => b.id === me.id) + 1 || null;
    c.outro = fill(cur.data.outro, me.slots);
  }
  if (clock.status === "closed") {
    c.solution = steps.map((s) => ({ label: s.label, answer: (s.step.answers || [])[0] || "" }));
  } else if (!pr.done_at) {
    const s = steps[pr.step];
    const prev = steps[pr.step - 1];
    c.current = { label: s.label, chapter: s.chapter + 1, title: s.title, locked: s.chapter >= clock.open, opensAt: cur.start + s.chapter * DAY };
    if (!c.current.locked) {
      c.current.note = fill(s.step.note, me.slots);
      if (s.step.options) c.current.options = s.step.options;
      if (s.step.cards) c.current.cards = s.step.cards;
    }
    if (pr.step === 0 && cur.data.intro) c.intro = fill(cur.data.intro, me.slots);
    if (prev && prev.step.line) c.story = fill(prev.step.line, me.slots);
    const got = await bought(env, cur.id, me.id, pr.step);
    c.hints = got.map((t) => ({ tier: t, text: fill((s.step.hints || [])[t - 1], me.slots) }));
    c.nextHint = got.length < PRICES.length ? { tier: got.length + 1, price: PRICES[got.length] } : null;
  }
  out.case = c;
  return out;
}

export async function answer(env, me, text, now) {
  const { cur } = await cases(env, now, me.id);
  if (!cur) return { error: "No case is open." };
  const clock = caseClock(cur.start, now);
  if (clock.status !== "open") return { error: "This case is closed." };
  const steps = flatSteps(cur.data);
  const pr = await progress(env, cur.id, me.id);
  if (pr.done_at) return { error: "You solved this case." };
  const s = steps[pr.step];
  if (s.chapter >= clock.open) return { error: "This chapter is not open yet.", opensAt: cur.start + s.chapter * DAY };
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
    const cash = parseCash(ev.event);
    if (!cash || !isHintText(cash.message)) continue;
    const seen = await env.DB.prepare("SELECT 1 FROM payments WHERE event_id = ?").bind(ev.id).first();
    if (seen) continue;
    let result = "no open case";
    const { cur } = await cases(env, now, cash.from);
    if (cur && caseClock(cur.start, now).status === "open") {
      // The hint is for the step the player was on when the cash was sent, not when this poll runs.
      const paidAt = ev.timestamp * 1000;
      const at = await env.DB.prepare("SELECT MAX(step) AS step FROM step_log WHERE case_id = ? AND player = ? AND at <= ?").bind(cur.id, cash.from, paidAt).first();
      const step = (at && at.step) || 0;
      if (step >= flatSteps(cur.data).length) result = "case solved";
      else {
        const got = await bought(env, cur.id, cash.from, step);
        const h = nextHint(got, cash.amount);
        if (h.ok) {
          await env.DB.prepare("INSERT OR IGNORE INTO hints (case_id, player, step, tier, at) VALUES (?, ?, ?, ?, ?)").bind(cur.id, cash.from, step, h.tier, paidAt).run();
          result = "hint " + h.tier + " step " + step;
        } else result = h.tier ? "amount does not match hint " + h.tier : "no hints left";
      }
    }
    await env.DB.prepare("INSERT OR IGNORE INTO payments (event_id, player, amount, at, result) VALUES (?, ?, ?, ?, ?)").bind(ev.id, cash.from, cash.amount, ev.timestamp, result).run();
    done.push(result);
  }
  await setMeta(env, "events_from", last);
  return { read: events.length, payments: done };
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

export default {
  async fetch(req, env, ctx, fetcher = fetch) {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    const url = new URL(req.url);
    if (url.pathname === "/health") return json({ ok: true });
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
        return json(await state(env, me, now));
      }
      if (req.method === "POST" && url.pathname === "/answer") {
        const body = await req.json().catch(() => ({}));
        return json(await answer(env, me, body.answer, now));
      }
      if (req.method === "POST" && url.pathname === "/owner") return ownerKey(env, me, await req.json().catch(() => ({})), fetcher);
      return fail(404, "Not found.");
    } catch (e) {
      return fail(500, "Server error: " + e.message);
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(poll(env, Date.now()).catch((e) => console.error("poll", e.message)));
  },
};
