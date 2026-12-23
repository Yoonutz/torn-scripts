// Game rules without Cloudflare. Run: node --test "Torn Mystery Hunt/worker/test"
import { test } from "node:test";
import assert from "node:assert/strict";
import { normalize, isCorrect, parseCash, parseItem, isHintText, flatSteps, caseClock, rateGate, nextHint, fill, tale, PRICES, DAY } from "../src/game.mjs";

const CASE = {
  title: "The Potato Camera",
  chapters: [
    { title: "The Shelf", steps: [{ note: "a", answers: ["Super Store"], hints: ["h1", "h2", "Super Store"] }, { note: "b", answers: ["Personal Computer"], hints: ["x", "y", "z"] }] },
    { title: "The Tool", steps: [{ note: "c", answers: ["130"], hints: ["x", "y", "z"] }] },
  ],
};

test("normalize ignores case, spaces, $, commas and quotes", () => {
  assert.equal(normalize("  $1,350 "), "1350");
  assert.equal(normalize("Super   STORE"), "super store");
  assert.equal(normalize("Big Al's"), "big als");
});

test("isCorrect accepts any listed answer", () => {
  const step = { answers: ["Spy Camera", "spycamera"] };
  assert.ok(isCorrect(step, "spy camera"));
  assert.ok(isCorrect(step, "SpyCamera"));
  assert.ok(!isCorrect(step, "camera"));
});

test("parseCash reads Torn's money event", () => {
  const e = 'You were sent $250,000 from <a href="https://www.torn.com/profiles.php?XID=123">Alex</a> with the message: Minigame Hint ';
  assert.deepEqual(parseCash(e), { amount: 250000, from: 123, name: "Alex", message: "Minigame Hint" });
  assert.equal(parseCash('You were sent $5 from <a href="https://www.torn.com/profiles.php?XID=9">B</a>.').message, "");
  assert.equal(parseCash("You finished 71st in the Docks race."), null);
});

test("parseItem reads Torn's item event", () => {
  const a = '<a href="https://www.torn.com/profiles.php?XID=7">Bo</a>';
  assert.deepEqual(parseItem("You were sent some Xanax from " + a + " with the message: For Minigame"), { item: "Xanax", qty: 1, from: 7, name: "Bo", message: "For Minigame" });
  assert.equal(parseItem("You were sent 3x Xanax from " + a).qty, 3);
  assert.equal(parseItem("You were sent a Box of Medical Supplies from " + a).item, "Box of Medical Supplies");
  assert.equal(parseItem("You were sent $5 from " + a), null);
});

test("isHintText needs the words mystery hunt minigame, any case", () => {
  assert.ok(isHintText("mystery hunt minigame"));
  assert.ok(isHintText(" MYSTERY  Hunt Minigame. "));
  assert.ok(!isHintText("for minigame"));
  assert.ok(!isHintText("minigame hint"));
  assert.ok(!isHintText("hint"));
  assert.ok(!isHintText(""));
});

test("flatSteps numbers steps 1A 1B 2A", () => {
  assert.deepEqual(flatSteps(CASE).map((s) => s.label), ["1A", "1B", "2A"]);
  assert.equal(flatSteps(CASE)[2].chapter, 1);
});

test("caseClock opens one chapter each day and closes on day 7", () => {
  const start = 1000000;
  assert.equal(caseClock(start, start - 1).status, "soon");
  assert.equal(caseClock(start, start).open, 1);
  assert.equal(caseClock(start, start + DAY + 5).open, 2);
  assert.equal(caseClock(start, start + 9 * DAY).open, 5);
  assert.equal(caseClock(start, start + 6 * DAY - 1).status, "open");
  assert.equal(caseClock(start, start + 6 * DAY).status, "closed");
});

test("rateGate: more than 5 answers in a minute -> 1 minute wait", () => {
  const now = 100000;
  const five = [now - 50000, now - 40000, now - 30000, now - 20000, now - 10000];
  assert.deepEqual(rateGate(five.slice(0, 4), 0, now), { ok: true, waitUntil: 0 });
  assert.deepEqual(rateGate(five, 0, now), { ok: false, waitUntil: now + 60000 });
  assert.deepEqual(rateGate(five, now + 5000, now), { ok: false, waitUntil: now + 5000 });
  assert.ok(rateGate([now - 70000, now - 65000, now - 62000, now - 61000, now - 60001], 0, now).ok);
});

test("nextHint follows 1, 2, 3 and the amount must match", () => {
  assert.deepEqual(nextHint([], 1), { tier: 1, ok: true });
  assert.deepEqual(nextHint([1], 2), { tier: 2, ok: true });
  assert.equal(nextHint([1], 1).ok, false);
  assert.equal(nextHint([1, 2, 3], 3).ok, false);
  assert.deepEqual(PRICES, [1, 2, 3]);
});

test("fill puts the player's data in the text, with fallbacks", () => {
  const slots = { name: "Alex", property: "Private Island", faction: "", job: "Oil Rig" };
  assert.equal(fill("{name}, your {property}. Your {faction} near {job}.", slots), "Alex, your Private Island property. Your neighbors near your company, Oil Rig.");
  assert.equal(fill("{property}", {}), "home");
});

test("tale adds one paragraph for each solved step, and the outro at the end", () => {
  const d = { intro: "Hi {name}.", outro: "Bye.", chapters: [{ steps: [{ tale: "1A." }, { tale: "1B." }] }, { steps: [{ tale: "2A." }, {}] }] };
  assert.deepEqual(tale(d, 0, false, { name: "Al" }), ["Hi Al."]);
  assert.deepEqual(tale(d, 1, false, {}), ["Hi detective.", "1A."]);
  assert.deepEqual(tale(d, 3, false, {}), ["Hi detective.", "1A.", "1B.", "2A."]);
  assert.deepEqual(tale(d, 4, true, {}), ["Hi detective.", "1A.", "1B.", "2A.", "Bye."]);
});

test("chapters of any number open over the first 5 days", async () => {
  const { chapterDay } = await import("../src/game.mjs");
  const days = (n) => Array.from({ length: n }, (_, c) => chapterDay(c, n));
  assert.deepEqual(days(5), [0, 1, 2, 3, 4]);
  assert.deepEqual(days(3), [0, 1, 3]);
  assert.deepEqual(days(7), [0, 0, 1, 2, 2, 3, 4]);
  assert.deepEqual(days(1), [0]);
});
