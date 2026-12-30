// Worker routes with a fake Torn and a D1 stand-in (node:sqlite). Run: node --test "Torn Mystery Hunt/worker/test/worker.test.mjs"
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker, { poll } from "../src/index.mjs";
import { DAY } from "../src/game.mjs";

function d1() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) || null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => db.prepare(sql).run(...args),
  });
  return { prepare: (sql) => stmt(sql), batch: async (list) => Promise.all(list.map((s) => s.run())), raw: db };
}

const CASE = {
  title: "The Potato Camera",
  intro: "{name}, a thief broke into your {property}.",
  outro: "Case closed, {name}.",
  chapters: [
    { title: "The Shelf", steps: [{ note: "Shelf note for {name}", answers: ["Super Store"], line: "Correct line", hints: ["n1", "p1", "Super Store"] }, { note: "Price note", answers: ["Personal Computer"], hints: ["a", "b", "c"] }] },
    { title: "The Tool", steps: [{ note: "Lens note", answers: ["Spy Camera"], hints: ["a", "b", "c"], options: ["Spy Camera", "RS232 Cable"] }] },
  ],
};

// Actions answer with the new state; most checks look only at the action result.
const bare = (r) => { const { state, ...rest } = r; return rest; };

const KEYS = { aaaaaaaaaaaaaaaa: 123, oooooooooooooooo: 2805199 };
let EVENTS = [];
function fakeTorn(url, init) {
  const key = init.headers.Authorization.replace("ApiKey ", "");
  const id = KEYS[key];
  const u = new URL(url);
  let body;
  if (!id) body = { error: { code: 2, error: "Incorrect key" } };
  else if (u.pathname === "/v2/user") body = { profile: { id, name: id === 123 ? "Alex" : "KamiRen", property: { id: 1, name: "Private Island" } }, faction: null, job: { name: "Oil Rig" } };
  else if (u.pathname === "/v2/user/basic") body = { profile: { id } };
  else if (/^\/v2\/user\/\d+\/basic$/.test(u.pathname)) body = { profile: { id: Number(u.pathname.split("/")[3]), name: "NewTester" } };
  else if (u.pathname === "/v2/user/events") body = { events: EVENTS };
  return Promise.resolve(new Response(JSON.stringify(body)));
}

function setup(startOffset) {
  const env = { DB: d1(), OWNER: "2805199" };
  const start = Date.now() + startOffset;
  env.DB.raw.prepare("INSERT INTO cases (id, start, data) VALUES (?, ?, ?)").run("c1", start, JSON.stringify(CASE));
  return { env, start };
}
const call = (env, method, path, key, body) =>
  worker.fetch(new Request("https://x" + path, { method, headers: { Authorization: "ApiKey " + key, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined }), env, null, fakeTorn).then((r) => r.json());

test("state fills the story with the player's own data", async () => {
  const { env } = setup(-1000);
  const s = await call(env, "GET", "/state", "aaaaaaaaaaaaaaaa");
  assert.equal(s.player.name, "Alex");
  assert.equal(s.case.intro, "Alex, a thief broke into your Private Island property.");
  assert.equal(s.case.current.note, "Shelf note for Alex");
  assert.equal(s.case.current.label, "1A");
  assert.deepEqual(s.case.nextHint, { tier: 1, price: 1 });
});

test("bad key is refused", async () => {
  const { env } = setup(-1000);
  const s = await call(env, "GET", "/state", "bbbbbbbbbbbbbbbb");
  assert.match(s.error, /does not accept/);
});

test("answers move the player on; chapter 2 stays locked on day 1", async () => {
  const { env } = setup(-1000);
  assert.deepEqual(bare(await call(env, "POST", "/answer", "aaaaaaaaaaaaaaaa", { answer: "pharmacy" })), { correct: false });
  const ok = await call(env, "POST", "/answer", "aaaaaaaaaaaaaaaa", { answer: " super STORE " });
  assert.equal(ok.correct, true);
  assert.equal(ok.line, "Correct line");
  const s = await call(env, "GET", "/state", "aaaaaaaaaaaaaaaa");
  assert.equal(s.case.current.label, "1B");
  assert.equal(s.case.story, "Correct line");
  await call(env, "POST", "/answer", "aaaaaaaaaaaaaaaa", { answer: "personal computer" });
  const s2 = await call(env, "GET", "/state", "aaaaaaaaaaaaaaaa");
  assert.equal(s2.case.current.locked, true);
  assert.equal(s2.case.current.note, undefined);
  assert.match((await call(env, "POST", "/answer", "aaaaaaaaaaaaaaaa", { answer: "spy camera" })).error, /not open/);
});

test("sixth answer in a minute starts a 1 minute wait", async () => {
  const { env } = setup(-1000);
  for (let i = 0; i < 5; i++) assert.equal((await call(env, "POST", "/answer", "aaaaaaaaaaaaaaaa", { answer: "x" + i })).correct, false);
  const w = await call(env, "POST", "/answer", "aaaaaaaaaaaaaaaa", { answer: "super store" });
  assert.equal(w.wait, true);
  assert.ok(w.waitUntil > Date.now() + 50000);
  assert.ok((await call(env, "GET", "/state", "aaaaaaaaaaaaaaaa")).case.waitUntil > 0);
});

test("full case: finish puts the player on the board", async () => {
  const { env } = setup(-2 * DAY - 1000);
  for (const a of ["super store", "personal computer", "spy camera"]) assert.equal((await call(env, "POST", "/answer", "aaaaaaaaaaaaaaaa", { answer: a })).correct, true);
  const s = await call(env, "GET", "/state", "aaaaaaaaaaaaaaaa");
  assert.deepEqual(s.case.shape, [2, 1]);
  assert.equal(s.case.place, 1);
  assert.equal(s.case.outro, "Case closed, Alex.");
  assert.equal(s.case.board[0].name, "Alex");
});

test("leaderboard: only a player who solved the case gets it; the owner always gets it", async () => {
  const { env } = setup(-2 * DAY - 1000);
  const at = Date.now() - 60e3;
  const put = (c, p, t) => env.DB.prepare("INSERT INTO progress (case_id, player, step, done_at) VALUES (?, ?, 3, ?)").bind(c, p, t).run();
  const id = (await call(env, "GET", "/state", "aaaaaaaaaaaaaaaa")).case.id;
  await put(id, 77, at);
  let raw = await call(env, "GET", "/state", "aaaaaaaaaaaaaaaa");
  assert.equal("board" in raw.case, false); // old scripts show no box when it is missing
  assert.equal(JSON.stringify(raw).includes('"id":77'), false);
  assert.equal((await call(env, "GET", "/state", "oooooooooooooooo")).case.board.length, 1);
  for (const a of ["super store", "personal computer"]) await call(env, "POST", "/answer", "aaaaaaaaaaaaaaaa", { answer: a });
  assert.equal("board" in (await call(env, "GET", "/state", "aaaaaaaaaaaaaaaa")).case, false); // not after a part of the case
  const last = await call(env, "POST", "/answer", "aaaaaaaaaaaaaaaa", { answer: "spy camera" });
  assert.deepEqual(last.state.case.board.map((b) => b.id), [77, 123]);
  assert.equal(last.state.case.place, 2);
});

const xa = (id, q, msg, t2) => ({ id, timestamp: t2, event: `You were sent ${q} Xanax from <a href="https://www.torn.com/profiles.php?XID=123">Alex</a>${msg ? " with the message: " + msg : ""}` });

test("owner key: only the owner can save it; hint Xanax fills the balance; the player buys hints on the page", async () => {
  const { env } = setup(-1000);
  assert.match((await call(env, "POST", "/owner", "aaaaaaaaaaaaaaaa", { key: "oooooooooooooooo" })).error, /Only the game owner/);
  assert.equal((await call(env, "POST", "/owner", "oooooooooooooooo", { key: "aaaaaaaaaaaaaaaa" })).error, "This key is not from the owner account.");
  assert.deepEqual(await call(env, "POST", "/owner", "oooooooooooooooo", { key: "oooooooooooooooo" }), { ok: true });
  let s = await call(env, "GET", "/state", "aaaaaaaaaaaaaaaa"); // makes the player row
  assert.equal(s.balance, 0);
  assert.match((await call(env, "POST", "/hint", "aaaaaaaaaaaaaaaa", {})).error, /Not enough credits/);
  const t = Math.floor(Date.now() / 1000);
  const ev = (id, amt, msg) => ({ id, timestamp: t, event: `You were sent $${amt} from <a href="https://www.torn.com/profiles.php?XID=123">Alex</a>${msg ? " with the message: " + msg : "."}` });
  EVENTS = [xa("e1", "2x", "mystery hunt minigame", t), ev("e0", "250,000", "minigame hint"), xa("e2", "some", "Mystery Hunt Minigame", t), xa("e3", "4x", "mystery hunt minigame.", t), xa("e4", "some", "thanks", t), { id: "e5", timestamp: t, event: 'You were sent 3x Vicodin from <a href="https://www.torn.com/profiles.php?XID=123">Alex</a> with the message: for minigame' }];
  const r = await poll(env, Date.now(), fakeTorn);
  assert.deepEqual(r.payments, ["balance +2", "balance +1", "balance +4"]); // a gift (other text) and other items do not count
  assert.deepEqual((await poll(env, Date.now(), fakeTorn)).payments, []);
  s = await call(env, "GET", "/state", "aaaaaaaaaaaaaaaa");
  assert.equal(s.balance, 7);
  assert.deepEqual(bare(await call(env, "POST", "/hint", "aaaaaaaaaaaaaaaa", {})), { ok: true, tier: 1, balance: 6 });
  assert.deepEqual(bare(await call(env, "POST", "/hint", "aaaaaaaaaaaaaaaa", {})), { ok: true, tier: 2, balance: 4 });
  assert.deepEqual(bare(await call(env, "POST", "/hint", "aaaaaaaaaaaaaaaa", {})), { ok: true, tier: 3, balance: 1 });
  assert.match((await call(env, "POST", "/hint", "aaaaaaaaaaaaaaaa", {})).error, /All 3 hints/);
  s = await call(env, "GET", "/state", "aaaaaaaaaaaaaaaa");
  assert.deepEqual(s.case.hints.map((h) => h.text), ["n1", "p1", "Super Store"]);
  assert.equal(s.case.nextHint, null);
  // the left-over Xanax stays for the next step
  await call(env, "POST", "/answer", "aaaaaaaaaaaaaaaa", { answer: "super store" });
  assert.deepEqual(bare(await call(env, "POST", "/hint", "aaaaaaaaaaaaaaaa", {})), { ok: true, tier: 1, balance: 0 });
  assert.match((await call(env, "POST", "/hint", "aaaaaaaaaaaaaaaa", {})).error, /Hint 2 costs 2/);
  s = await call(env, "GET", "/state", "aaaaaaaaaaaaaaaa");
  assert.deepEqual(s.history.filter((h) => h.kind === "hint").map((h) => h.credits).sort(), [-1, -1, -2, -3]);
  assert.deepEqual(s.history.filter((h) => h.kind === "xanax").map((h) => h.credits).sort(), [1, 2, 4]);
  EVENTS = [];
});

test("closed case shows the solution", async () => {
  const { env } = setup(-7 * DAY);
  const s = await call(env, "GET", "/state", "aaaaaaaaaaaaaaaa");
  assert.equal(s.case.status, "closed");
  assert.deepEqual(s.case.solution.map((x) => x.answer), ["Super Store", "Personal Computer", "Spy Camera"]);
});

test("a private test case shows only to its testers", async () => {
  const { env } = setup(-86400e3 * 30);
  env.DB.raw.prepare("INSERT INTO cases (id, start, data) VALUES (?, ?, ?)").run("t1", Date.now() - 1000, JSON.stringify({ ...CASE, testers: [2805199] }));
  const alex = await call(env, "GET", "/state", "aaaaaaaaaaaaaaaa");
  assert.equal(alex.case.id, "c1");
  const owner = await call(env, "GET", "/state", "oooooooooooooooo");
  assert.equal(owner.case.id, "t1");
});

test("closed case: 3x Xanax with 'minigame case N' unlocks a replay ($2m from old scripts too); hints go to it; no board place", async () => {
  const { env } = setup(-7 * DAY);
  await call(env, "POST", "/owner", "oooooooooooooooo", { key: "oooooooooooooooo" });
  let s = await call(env, "GET", "/state", "aaaaaaaaaaaaaaaa");
  assert.deepEqual(s.past.map((p) => [p.id, p.no, p.unlocked]), [["c1", 1, false]]);
  assert.equal(s.unlockXanax, 3);
  assert.equal((await call(env, "GET", "/state?case=c1", "aaaaaaaaaaaaaaaa")).case.status, "closed"); // not unlocked yet
  const t = Math.floor(Date.now() / 1000);
  const ev = (id, amt, msg) => ({ id, timestamp: t, event: `You were sent $${amt} from <a href="https://www.torn.com/profiles.php?XID=123">Alex</a> with the message: ${msg}` });
  EVENTS = [ev("u0", "1,000,000", "minigame case 1"), xa("u1", "2x", "minigame case 1", t), xa("u2", "3x", "Minigame case 1", t), xa("u3", "3x", "minigame case 9", t), ev("u4", "2,000,000", "minigame case 1")];
  assert.deepEqual((await poll(env, Date.now(), fakeTorn)).payments, ["amount does not match unlock", "amount does not match unlock", "unlock c1", "case 9 is not closed", "unlock c1"]);
  s = await call(env, "GET", "/state?case=c1", "aaaaaaaaaaaaaaaa");
  assert.equal(s.case.status, "replay");
  assert.equal(s.case.current.label, "1A");
  assert.equal(s.case.board, undefined); // no leaderboard before the past case is solved
  assert.equal(s.past[0].unlocked, true);
  EVENTS = [xa("h1", "1x", "mystery hunt minigame", t)];
  assert.deepEqual((await poll(env, Date.now(), fakeTorn)).payments, ["balance +1"]);
  assert.equal((await call(env, "POST", "/hint", "aaaaaaaaaaaaaaaa", { case: "c1" })).tier, 1); // a hint in the replay
  for (const a of ["super store", "personal computer", "spy camera"]) assert.equal((await call(env, "POST", "/answer", "aaaaaaaaaaaaaaaa", { answer: a, case: "c1" })).correct, true);
  s = await call(env, "GET", "/state?case=c1", "aaaaaaaaaaaaaaaa");
  assert.ok(s.case.doneAt);
  assert.equal(s.case.board.length, 0);
  assert.equal(s.case.place, null);
  // without a case the player sees the normal (closed) case again: no hint to buy there
  await call(env, "GET", "/state", "aaaaaaaaaaaaaaaa");
  EVENTS = [xa("h2", "some", "mystery hunt minigame", t)];
  assert.deepEqual((await poll(env, Date.now(), fakeTorn)).payments, ["balance +1"]);
  assert.match((await call(env, "POST", "/hint", "aaaaaaaaaaaaaaaa", {})).error, /closed/);
  EVENTS = [];
});

test("developer tools: only the owner; free hint, solve, unlock, reset; dev finish only on the owner's own board", async () => {
  const { env } = setup(-1000);
  assert.equal((await call(env, "GET", "/state", "aaaaaaaaaaaaaaaa")).dev, undefined);
  assert.match((await call(env, "POST", "/dev", "aaaaaaaaaaaaaaaa", { act: "hint" })).error, /Only the game owner/);
  let s = await call(env, "GET", "/state", "oooooooooooooooo");
  assert.deepEqual(s.dev.map((d) => d.act), ["hint", "solve", "solveall", "balance", "unbalance", "unlock", "reset"]);
  assert.equal((await call(env, "POST", "/dev", "oooooooooooooooo", { act: "hint" })).ok, true);
  s = await call(env, "GET", "/state", "oooooooooooooooo");
  assert.deepEqual(s.case.hints.map((h) => h.tier), [1]);
  for (let i = 0; i < 3; i++) assert.equal((await call(env, "POST", "/dev", "oooooooooooooooo", { act: "solve" })).ok, true);
  s = await call(env, "GET", "/state", "oooooooooooooooo");
  assert.ok(s.case.doneAt);
  assert.equal(s.case.board.length, 1); // the owner sees his own developer run, marked
  assert.equal(s.case.board[0].dev, true);
  assert.equal((await call(env, "GET", "/state", "aaaaaaaaaaaaaaaa")).case.board, undefined); // other players do not
  assert.equal((await call(env, "POST", "/dev", "oooooooooooooooo", { act: "reset" })).ok, true);
  s = await call(env, "GET", "/state", "oooooooooooooooo");
  assert.equal(s.case.step, 0);
  assert.deepEqual(s.case.hints, []);
});

test("testers: only the owner adds or removes them; a tester gets the developer tools and the test cases", async () => {
  const { env } = setup(-1000);
  env.DB.raw.prepare("INSERT INTO cases (id, start, data) VALUES (?, ?, ?)").run("t1", Date.now() - 500, JSON.stringify({ ...CASE, testers: [2805199] }));
  let a = await call(env, "GET", "/state", "aaaaaaaaaaaaaaaa");
  assert.equal(a.dev, undefined);
  assert.equal(a.devs, undefined);
  assert.equal(a.case.id, "c1"); // the test case stays hidden
  assert.match((await call(env, "POST", "/dev", "aaaaaaaaaaaaaaaa", { act: "adddev", player: "123" })).error, /Only the game owner/);
  let o = await call(env, "GET", "/state", "oooooooooooooooo");
  assert.deepEqual(o.devs, []);
  assert.equal((await call(env, "POST", "/dev", "oooooooooooooooo", { act: "adddev", player: "123" })).ok, true);
  o = await call(env, "GET", "/state", "oooooooooooooooo");
  assert.deepEqual(o.devs, [{ id: 123, name: "Alex" }]);
  a = await call(env, "GET", "/state", "aaaaaaaaaaaaaaaa");
  assert.deepEqual(a.dev.map((d) => d.act), ["hint", "solve", "solveall", "balance", "unbalance", "unlock", "reset"]);
  assert.equal(a.devs, undefined); // a tester does not see the tester list
  assert.equal(a.case.id, "t1"); // a tester sees the test case
  assert.match((await call(env, "POST", "/dev", "aaaaaaaaaaaaaaaa", { act: "adddev", player: "456" })).error, /Only the game owner can/);
  assert.equal((await call(env, "POST", "/dev", "aaaaaaaaaaaaaaaa", { act: "solve" })).ok, true);
  assert.equal((await call(env, "POST", "/dev", "oooooooooooooooo", { act: "deldev", player: "123" })).ok, true);
  a = await call(env, "GET", "/state", "aaaaaaaaaaaaaaaa");
  assert.equal(a.dev, undefined);
  assert.equal(a.case.id, "c1");
  assert.match((await call(env, "POST", "/dev", "aaaaaaaaaaaaaaaa", { act: "hint" })).error, /Only the game owner/);
});

test("developer tools: solve the full case at once", async () => {
  const { env } = setup(-1000);
  assert.equal((await call(env, "POST", "/dev", "oooooooooooooooo", { act: "solve" })).ok, true);
  assert.equal((await call(env, "POST", "/dev", "oooooooooooooooo", { act: "solveall" })).ok, true);
  const s = await call(env, "GET", "/state", "oooooooooooooooo");
  assert.ok(s.case.doneAt);
  assert.equal(s.case.board[0].dev, true);
  assert.match((await call(env, "POST", "/dev", "oooooooooooooooo", { act: "solveall" })).error, /Reset it first/);
  assert.match((await call(env, "POST", "/dev", "aaaaaaaaaaaaaaaa", { act: "solveall" })).error, /Only the game owner/);
});

test("developer tools: add or remove 6 credits of the own balance", async () => {
  const { env } = setup(-1000);
  assert.equal((await call(env, "POST", "/dev", "oooooooooooooooo", { act: "balance" })).done, "Balance: 6 credits.");
  assert.equal((await call(env, "GET", "/state", "oooooooooooooooo")).balance, 6);
  assert.equal((await call(env, "POST", "/dev", "oooooooooooooooo", { act: "unbalance" })).done, "Balance: 0 credits.");
  assert.equal((await call(env, "POST", "/dev", "oooooooooooooooo", { act: "unbalance" })).done, "Balance: 0 credits."); // not below 0
  assert.match((await call(env, "POST", "/dev", "aaaaaaaaaaaaaaaa", { act: "balance" })).error, /Only the game owner/);
});

test("state sends the chapters reached so far with step subtitles; a solved case sends all", async () => {
  const { env } = setup(-1000);
  const data = JSON.parse(env.DB.raw.prepare("SELECT data FROM cases WHERE id = 'c1'").get().data);
  data.chapters[0].steps[0].sub = "The receipt";
  data.chapters[0].steps[1].sub = "The clerk";
  env.DB.raw.prepare("UPDATE cases SET data = ? WHERE id = 'c1'").run(JSON.stringify(data));
  let s = await call(env, "GET", "/state", "aaaaaaaaaaaaaaaa");
  assert.deepEqual(s.case.chapters, [{ title: "The Shelf", steps: ["The receipt"] }]);
  assert.equal(s.case.current.sub, "The receipt");
  await call(env, "POST", "/answer", "aaaaaaaaaaaaaaaa", { answer: "super store" });
  s = await call(env, "GET", "/state", "aaaaaaaaaaaaaaaa");
  assert.deepEqual(s.case.chapters, [{ title: "The Shelf", steps: ["The receipt", "The clerk"] }]);
  await call(env, "POST", "/answer", "aaaaaaaaaaaaaaaa", { answer: "personal computer" });
  s = await call(env, "GET", "/state", "aaaaaaaaaaaaaaaa");
  assert.deepEqual(s.case.chapters, [{ title: "The Shelf", steps: ["The receipt", "The clerk"] }]); // chapter 2 is not open on day 1
  await call(env, "POST", "/dev", "oooooooooooooooo", { act: "solveall" });
  s = await call(env, "GET", "/state", "oooooooooooooooo");
  assert.deepEqual(s.case.chapters.map((c) => c.title), ["The Shelf", "The Tool"]);
  assert.deepEqual(s.case.chapters[1].steps, ["2A"]); // no subtitle: the label
});

test("the demo case: all chapters open, free hints, no leaderboard; Home facts for the weekly case", async () => {
  const { env } = setup(-1000);
  env.DB.raw.prepare("INSERT INTO cases (id, start, data) VALUES (?, ?, ?)").run("demo", 0, JSON.stringify({ ...CASE, title: "Demo", demo: true }));
  let s = await call(env, "GET", "/state", "aaaaaaaaaaaaaaaa");
  assert.equal(s.case.id, "c1"); // the demo is never the weekly case
  assert.equal(s.demo.title, "Demo");
  assert.equal(s.demo.status, "demo");
  assert.equal(s.live.id, "c1");
  assert.equal(s.live.open, 1);
  s = await call(env, "GET", "/state?case=demo", "aaaaaaaaaaaaaaaa");
  assert.equal(s.case.status, "demo");
  assert.equal(s.case.demo, true);
  assert.deepEqual(s.case.nextHint, { tier: 1, price: 0 });
  const h = await call(env, "POST", "/hint", "aaaaaaaaaaaaaaaa", { case: "demo" });
  assert.equal(h.ok, true); // free: the balance is 0
  await call(env, "POST", "/answer", "aaaaaaaaaaaaaaaa", { answer: "super store", case: "demo" });
  await call(env, "POST", "/answer", "aaaaaaaaaaaaaaaa", { answer: "personal computer", case: "demo" });
  s = await call(env, "GET", "/state?case=demo", "aaaaaaaaaaaaaaaa");
  assert.equal(s.case.current.locked, false); // chapter 2 is open in the demo on day 1
  assert.deepEqual(s.case.board, []);
  s = await call(env, "GET", "/state", "aaaaaaaaaaaaaaaa");
  assert.equal(s.case.step, 0); // the weekly case progress is separate
});

test("the last opened case is remembered for all devices of the player", async () => {
  const { env } = setup(-1000);
  env.DB.raw.prepare("INSERT INTO cases (id, start, data) VALUES (?, ?, ?)").run("demo", 0, JSON.stringify({ ...CASE, title: "Demo", demo: true }));
  let s = await call(env, "GET", "/state", "aaaaaaaaaaaaaaaa");
  assert.equal(s.resume, undefined);
  await call(env, "GET", "/state?case=demo", "aaaaaaaaaaaaaaaa");
  s = await call(env, "GET", "/state", "aaaaaaaaaaaaaaaa"); // another device, Home page
  assert.equal(s.resume.id, "demo");
  await call(env, "GET", "/state?case=live", "aaaaaaaaaaaaaaaa");
  s = await call(env, "GET", "/state", "aaaaaaaaaaaaaaaa");
  assert.equal(s.resume.id, "");
  assert.equal(s.resume.title, s.live.title);
  assert.equal(s.case.id, "c1"); // ?case=live is the weekly case
});

test("a past case can be bought with 3 credits of the balance", async () => {
  const { env } = setup(-7 * DAY);
  await call(env, "POST", "/owner", "oooooooooooooooo", { key: "oooooooooooooooo" });
  await call(env, "GET", "/state", "aaaaaaaaaaaaaaaa");
  assert.match((await call(env, "POST", "/unlock", "aaaaaaaaaaaaaaaa", { case: "c1" })).error, /3 credits/);
  const t = Math.floor(Date.now() / 1000);
  EVENTS = [xa("b1", "4x", "mystery hunt minigame", t)];
  await poll(env, Date.now(), fakeTorn);
  assert.match((await call(env, "POST", "/unlock", "aaaaaaaaaaaaaaaa", { case: "c9" })).error, /not a past case/);
  assert.equal((await call(env, "POST", "/unlock", "aaaaaaaaaaaaaaaa", { case: "c1" })).balance, 1);
  assert.equal((await call(env, "POST", "/unlock", "aaaaaaaaaaaaaaaa", { case: "c1" })).balance, 1); // no second charge
  const s = await call(env, "GET", "/state?case=c1", "aaaaaaaaaaaaaaaa");
  assert.equal(s.case.status, "replay");
  assert.equal(s.past[0].unlocked, true);
  assert.ok(s.past[0].unlockedAt > 0);
  // the credit history: newest first, like the Torn event log
  assert.deepEqual(s.history.map((h) => [h.kind, h.credits]), [["case", -3], ["xanax", 4]]);
  assert.match(s.history[0].text, /bought the past case .* for 3 credits/);
  EVENTS = [];
});

test("a case picture: copied one time from the repo into D1, then served from D1", async () => {
  const { env } = setup(-1000);
  let gets = 0;
  const jpg = new Uint8Array([255, 216, 255, 217]);
  const fake = (url, init) => {
    if (String(url).startsWith("https://raw.githubusercontent.com/")) {
      gets++;
      return Promise.resolve(String(url).endsWith("/c1.jpg") ? new Response(jpg) : String(url).endsWith("/case.jpg") ? new Response(new Uint8Array([255, 216])) : new Response("no", { status: 404 }));
    }
    return fakeTorn(url, init);
  };
  const pic = (id) => worker.fetch(new Request("https://x/pic?id=" + id), env, null, fake);
  const r = await pic("c1");
  assert.equal(r.status, 200);
  assert.equal((await r.json()).src, "data:image/jpeg;base64,/9j/2Q==");
  await pic("c1");
  assert.equal(gets, 1);
  // A case with no own picture gets the shared picture.
  env.DB.raw.prepare("INSERT INTO cases (id, start, data) VALUES (?, ?, ?)").run("c2", 0, "{}");
  assert.equal((await (await pic("c2")).json()).src, "data:image/jpeg;base64,/9g=");
  gets = 1;
  assert.equal((await pic("zz")).status, 404); // not a case: no repo call
  assert.equal((await pic("../x")).status, 404);
  assert.equal(gets, 1);
});

test("pictures of cases after the next one: only for the owner and the testers", async () => {
  const { env } = setup(-1000);
  const jpg = new Uint8Array([255, 216, 255, 217]);
  const fake = (url, init) => (String(url).startsWith("https://raw.githubusercontent.com/") ? Promise.resolve(new Response(jpg)) : fakeTorn(url, init));
  env.DB.raw.prepare("INSERT INTO cases (id, start, data) VALUES (?, ?, ?)").run("c2", Date.now() + 7 * DAY, "{}");
  env.DB.raw.prepare("INSERT INTO cases (id, start, data) VALUES (?, ?, ?)").run("c3", Date.now() + 14 * DAY, "{}");
  const pic = (id, key) => worker.fetch(new Request("https://x/pic?id=" + id, { headers: key ? { Authorization: "ApiKey " + key } : {} }), env, null, fake);
  assert.equal((await pic("c1")).status, 200); // the case on now
  assert.equal((await pic("c2")).status, 200); // the next case
  assert.equal((await pic("c3")).status, 404); // later: no key
  assert.equal((await pic("c3", "aaaaaaaaaaaaaaaa")).status, 404); // later: a normal player
  const own = await pic("c3", "oooooooooooooooo");
  assert.equal(own.status, 200); // later: the owner
  assert.equal(own.headers.get("Cache-Control"), "private, no-store");
});

test("hints: a second press or two requests at the same time open one hint and charge one time", async () => {
  const { env } = setup(-1000);
  await call(env, "GET", "/state", "aaaaaaaaaaaaaaaa");
  env.DB.raw.prepare("INSERT INTO balance (player, xanax) VALUES (123, 10)").run();
  // two presses for hint 1 at the same time: one opens it, the other gets an error and pays nothing
  const two = await Promise.all([1, 1].map((tier) => call(env, "POST", "/hint", "aaaaaaaaaaaaaaaa", { tier })));
  assert.equal(two.filter((r) => r.ok).length, 1);
  assert.match(two.find((r) => !r.ok).error, /Hint 1 is already open/);
  // a late second press for hint 1 does not buy hint 2
  assert.match((await call(env, "POST", "/hint", "aaaaaaaaaaaaaaaa", { tier: 1 })).error, /Hint 1 is already open/);
  const r = await call(env, "POST", "/hint", "aaaaaaaaaaaaaaaa", { tier: 2 });
  assert.equal(r.tier, 2);
  assert.equal(r.balance, 7); // 10 - 1 - 2
  // the answer carries the new state: the panel needs no second request
  assert.deepEqual(r.state.case.hints.map((h) => h.tier), [1, 2]);
  assert.deepEqual(r.state.case.nextHint, { tier: 3, price: 3 });
});

test("ratings: only a player who solved the case rates it; developers see ratings and feedback per case", async () => {
  const { env } = setup(-3 * DAY);
  env.DB.raw.prepare("UPDATE cases SET start = ? WHERE id = 'c1'").run(Date.now() - 9 * DAY / 2);
  assert.match((await call(env, "POST", "/rate", "aaaaaaaaaaaaaaaa", { stars: 5 })).error, /Solve the case first/);
  env.DB.raw.prepare("INSERT INTO progress (case_id, player, step, done_at, wait_until) VALUES ('c1', 123, 3, ?, 0)").run(Date.now());
  assert.match((await call(env, "POST", "/rate", "aaaaaaaaaaaaaaaa", { stars: 9 })).error, /1 to 5/);
  const r = await call(env, "POST", "/rate", "aaaaaaaaaaaaaaaa", { stars: 4, text: "  Good   story,\n hard step 2 " });
  assert.equal(r.ok, true);
  const until = r.state.case.rating.until;
  assert.ok(Math.abs(until - Date.now() - 15 * 60000) < 5000);
  assert.deepEqual(r.state.case.rating, { stars: 4, text: "Good story, hard step 2", until });
  assert.deepEqual(r.state.stars, { c1: { avg: 4, n: 1 } }); // all players see the average
  assert.equal(r.state.ratings, undefined); // a normal player does not see the list
  await call(env, "POST", "/rate", "aaaaaaaaaaaaaaaa", { stars: 5, text: "Changed my mind" }); // a second rating replaces the first
  const o = await call(env, "GET", "/state", "oooooooooooooooo");
  assert.equal(o.ratings.length, 1);
  assert.deepEqual({ ...o.ratings[0], list: o.ratings[0].list.map((x) => [x.name, x.stars, x.text]) }, { id: "c1", title: "The Potato Camera", n: 1, avg: 5, list: [["Alex", 5, "Changed my mind"]] });
  // 15 minutes after the first rating, the rating is final (a change does not start the time again).
  env.DB.raw.prepare("UPDATE ratings SET at = at - ?").run(15 * 60000 + 1000);
  const late = await call(env, "POST", "/rate", "aaaaaaaaaaaaaaaa", { stars: 1, text: "Too late" });
  assert.match(late.error, /15 minutes/);
  assert.equal(late.state.case.rating.stars, 5);
  // A rating of a case that opens later (a developer can give it) does not go to the players.
  env.DB.raw.prepare("INSERT INTO cases (id, start, data) VALUES ('c5', ?, ?)").run(Date.now() + 20 * DAY, JSON.stringify(CASE));
  env.DB.raw.prepare("INSERT INTO ratings (case_id, player, stars, text, at) VALUES ('c5', 2805199, 3, '', 1)").run();
  assert.deepEqual(Object.keys((await call(env, "GET", "/state", "aaaaaaaaaaaaaaaa")).stars), ["c1"]);
});

test("a tester who did not open the game shows with the Torn name", async () => {
  const { env } = setup(-1000);
  const r = await call(env, "POST", "/dev", "oooooooooooooooo", { act: "adddev", player: "3792311" });
  assert.deepEqual(r.state.devs, [{ id: 3792311, name: "NewTester" }]);
  await env.DB.prepare("UPDATE players SET name = '' WHERE id = 3792311").run();
  assert.deepEqual((await call(env, "GET", "/state", "oooooooooooooooo")).devs, [{ id: 3792311, name: "NewTester" }]);
});

test("developers can play each case: a past case without a purchase and a case that opens later; players cannot", async () => {
  const env = { DB: d1(), OWNER: "2805199" };
  const now = Date.now();
  const ins = (id, start) => env.DB.raw.prepare("INSERT INTO cases (id, start, data) VALUES (?, ?, ?)").run(id, start, JSON.stringify(CASE));
  ins("c1", now - 20 * DAY); // closed
  ins("c2", now - 1000); // this week
  ins("c3", now + 7 * DAY); // next
  ins("c4", now + 14 * DAY); // later
  // A player: no future list, a closed case needs a purchase, a later case stays closed.
  let s = await call(env, "GET", "/state", "aaaaaaaaaaaaaaaa");
  assert.equal(s.future, undefined);
  assert.equal(s.next.id, "c3");
  assert.equal((await call(env, "GET", "/state?case=c1", "aaaaaaaaaaaaaaaa")).case.id, "c2");
  assert.equal((await call(env, "GET", "/state?case=c4", "aaaaaaaaaaaaaaaa")).case.id, "c2");
  // The owner: all later cases in the list, and each case opens as a replay with all chapters.
  s = await call(env, "GET", "/state", "oooooooooooooooo");
  assert.deepEqual(s.future.map((f) => [f.id, f.no, f.step, f.total]), [["c3", 3, 0, 3], ["c4", 4, 0, 3]]);
  for (const id of ["c1", "c4"]) {
    const t = await call(env, "GET", "/state?case=" + id, "oooooooooooooooo");
    assert.equal(t.case.id, id);
    assert.equal(t.case.status, "replay");
  }
  const a = await call(env, "POST", "/answer", "oooooooooooooooo", { case: "c4", answer: "Super Store" });
  assert.equal(a.correct, true);
  s = await call(env, "GET", "/state", "oooooooooooooooo");
  assert.equal(s.future.find((f) => f.id === "c4").step, 1);
});

test("developer refund: the past case locks again and the credits return one time; players cannot refund", async () => {
  const { env } = setup(-20 * DAY);
  const own = "oooooooooooooooo";
  await call(env, "POST", "/dev", own, { act: "balance" });
  assert.equal((await call(env, "POST", "/unlock", own, { case: "c1" })).balance, 3);
  await call(env, "POST", "/dev", own, { act: "solveall", case: "c1" });
  assert.equal((await call(env, "POST", "/rate", own, { case: "c1", stars: 4 })).ok, true);
  const r = await call(env, "POST", "/dev", own, { act: "refund", refund: "c1" });
  for (const t of ["progress", "hints", "step_log", "ratings", "unlocks"]) assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM " + t).get().n, 0, t);
  assert.equal(r.ok, true);
  assert.equal(r.state.balance, 6);
  assert.equal(r.state.past[0].unlocked, false);
  const again = await call(env, "POST", "/dev", own, { act: "refund", refund: "c1" });
  assert.match(again.error, /did not buy/);
  assert.equal(again.state.balance, 6);
  assert.match((await call(env, "POST", "/dev", "aaaaaaaaaaaaaaaa", { act: "refund", refund: "c1" })).error, /Only the game owner/);
});
