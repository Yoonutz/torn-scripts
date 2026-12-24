// Live clues: steps are built again from fresh Torn data.
import { test } from "node:test";
import assert from "node:assert/strict";
import { build, refreshCase, toRef } from "../src/clues.mjs";

const ref = (price) => ({
  shops: [{ name: "Post Office", items: [{ name: "Empty Box", price }, { name: "Stamp", price: 2 }, { name: "Parcel", price: 9 }] }],
  courses: [{ cat: "Law", code: "LAW1", name: "Criminal Law", desc: "Learn the law of crime.", days: 14 }],
});
const data = (r) => {
  const a = build({ t: "shopExact", shop: "Post Office", item: "Empty Box", ev: "a label" }, r);
  const b = build({ t: "shopBelow", shop: "Post Office", item: "Parcel", who: "the suspect" }, r);
  const c = build({ t: "eduDays", code: "LAW1", who: "the suspect" }, r);
  return { chapters: [{ title: "A", steps: [{ ...a, live: { t: "shopExact", shop: "Post Office", item: "Empty Box", ev: "a label" } }, { ...b, live: { t: "shopBelow", shop: "Post Office", item: "Parcel", who: "the suspect" } }] }, { title: "B", steps: [{ ...c, live: { t: "eduDays", code: "LAW1", who: "the suspect" } }, { note: "", answers: [], hints: [], live: { t: "codeSum" } }] }] };
};

test("a changed price changes the note, the count and the code", () => {
  const d = refreshCase(data(ref(5)), ref(5)).data;
  // only one item in the city costs $5: the question does not name the shop, Hint 2 does
  assert.equal(d.chapters[0].steps[0].note, "A label shows one purchase from a shop in the city: $5. Which item costs exactly that?");
  assert.equal(d.chapters[0].steps[0].hints[1], "Go to Post Office and read the prices.");
  assert.deepEqual(d.chapters[0].steps[1].answers, ["2"]);
  assert.deepEqual(d.chapters[1].steps[1].answers, ["16"]); // 2 + 14
  const r = refreshCase(d, ref(12)); // the box now costs more than the parcel
  assert.equal(r.changed, true);
  assert.match(r.data.chapters[0].steps[0].note, /\$12\./);
  assert.deepEqual(r.data.chapters[0].steps[1].answers, ["1"]);
  assert.deepEqual(r.data.chapters[1].steps[1].answers, ["15"]);
  assert.deepEqual(r.errors, []);
});

test("a step that is not unique any more keeps its text and gives an error", () => {
  const d = refreshCase(data(ref(5)), ref(5)).data;
  const r = refreshCase(d, ref(2)); // two items at $2
  assert.equal(r.data.chapters[0].steps[0].note, d.chapters[0].steps[0].note);
  assert.match(r.errors[0], /two items at \$2/);
});

test("the question names the shop when another shop has an item at the same price", () => {
  const r = ref(5);
  r.shops.push({ name: "Docks", items: [{ name: "Boat", price: 5 }, { name: "Car", price: 7 }, { name: "Truck", price: 14 }] });
  assert.match(build({ t: "shopExact", shop: "Post Office", item: "Empty Box", ev: "a label" }, r).note, /at Post Office: \$5/);
  // the pair: $7 is only the Car, and the Boat has one price in the city: no shop name
  assert.equal(build({ t: "shopPair", shop: "Docks", a: "Boat", b: "Car", ev: "a note" }, r).note, "A note lists two items from one shop, $12 together. One of them is the Boat. Which is the other item?");
  // $5 fits two items (Empty Box, Boat): the shop stays in the question
  assert.match(build({ t: "shopPair", shop: "Post Office", a: "Stamp", b: "Empty Box", ev: "a note" }, r).note, /from Post Office/);
});

test("toRef makes the small shape from Torn API v2 data", () => {
  assert.deepEqual(toRef("shops", { cityshops: [{ name: "Docks", items: [{ id: 1, name: "Car", price: 9, stock: {} }] }] }), [{ name: "Docks", items: [{ name: "Car", price: 9 }] }]);
  assert.deepEqual(toRef("tracks", { tracks: [{ id: 1, title: "Uptown", description: "A  track." }] }), [{ name: "Uptown", desc: "A track." }]);
});
