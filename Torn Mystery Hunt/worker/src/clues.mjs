// Live clues: a step can keep its source (step.live). The note, the answers and the hints are then built again
// from fresh Torn data, so a changed shop price, a changed stock benefit or a changed course still gives a correct step.
// The case maker (casegen/gen.mjs) uses the same build(), so the text is the same at creation and after a check.
//
// ref = Torn data in a small shape (toRef() makes it from Torn API v2 answers).

const money = (n) => "$" + Number(n).toLocaleString("en-US");
const num = (n) => Number(n).toLocaleString("en-US");
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const an = (w) => (/^[AEIOU]/i.test(w) ? "an " : "a ") + w;

// The Torn API v2 calls that a check needs, and how to make the small shape from them.
export const CALLS = {
  shops: "/torn/cityshops",
  stocks: "/torn/stocks",
  gyms: "/torn/gyms",
  properties: "/torn/properties",
  courses: "/torn/education",
  items: "/torn/items",
  honors: "/torn/honors",
  medals: "/torn/medals",
  merits: "/torn/merits",
  tracks: "/racing/tracks",
  museum: "/torn/museum",
};
// Which part of ref each clue type reads.
export const NEEDS = {
  shopExact: ["shops"], shopBelow: ["shops"], shopTop: ["shops"], shopPair: ["shops"], shopBoth: ["shops"],
  itemText: ["items"], eduCode: ["courses"], eduDays: ["courses"], eduText: ["courses"], stockAcr: ["stocks"], stockBonus: ["stocks"],
  gymTop: ["gyms"], propHappy: ["properties"], propCost: ["properties"], honor: ["honors"], medal: ["medals"], merit: ["merits"],
  track: ["tracks"], museum: ["museum"],
};
export function toRef(part, raw) {
  const ws = (s) => String(s || "").replace(/\s+/g, " ").trim();
  switch (part) {
    case "shops": return (raw.cityshops || []).map((s) => ({ name: s.name, items: (s.items || []).map((i) => ({ name: i.name, price: i.price })) }));
    case "stocks": return (raw.stocks || []).map((s) => ({ name: s.name, acr: s.acronym, bonus: s.bonus && s.bonus.description }));
    case "gyms": return (raw.gyms || []).filter((g) => g.name !== "Unknown").map((g) => ({ name: g.name, cls: g.class, energy: g.energy_cost, mod: g.modifiers || {} }));
    case "properties": return (raw.properties || []).map((p) => ({ name: p.name, cost: p.cost, happy: p.happy }));
    case "courses": return (raw.education || []).flatMap((e) => (e.courses || []).map((c) => ({ cat: e.name, code: c.code, name: c.name, desc: ws(c.description), days: Math.round(c.duration / 86400) })));
    case "items": return (raw.items || []).filter((i) => !i.is_masked && i.description).map((i) => ({ name: i.name, type: i.type, desc: ws(i.description) }));
    case "honors": return (raw.honors || []).filter((h) => h.description).map((h) => ({ name: h.name, desc: ws(h.description) }));
    case "medals": return (raw.medals || []).filter((h) => h.description).map((h) => ({ name: h.name, desc: ws(h.description) }));
    case "merits": return (raw.merits || []).map((h) => ({ name: h.name, desc: ws(h.description) }));
    case "tracks": return (raw.tracks || []).map((t) => ({ name: t.title, desc: ws(t.description) }));
    case "museum": return (raw.museum || []).map((m) => ({ name: m.name, points: m.points }));
  }
  return [];
}

const fail = (why) => ({ error: why });
const one = (list, f) => {
  const l = list.filter(f);
  return l.length === 1 ? l[0] : null;
};

// Build a step from its source. Returns { note, answers, hints, fact, area, kind, value?, place? } or { error }.
// hints: 1 = a small push, 2 = a stronger clue (often the Torn page), 3 = the answer.
// A question names the shop only when the answer needs it: if one price fits only one item in all city shops,
// the question gives the price and Hint 2 gives the shop. Thus a question is not one look at one page.
export function build(L, ref) {
  const shop = () => (ref.shops || []).find((s) => s.name === L.shop);
  const allAt = (price, skip) => (ref.shops || []).flatMap((x) => x.items).filter((x) => x.price === price && x.name !== skip);
  switch (L.t) {
    case "shopExact": {
      const s = shop();
      const i = s && s.items.find((x) => x.name === L.item);
      if (!i) return fail(`${L.item} is not at ${L.shop} any more`);
      if (s.items.filter((x) => x.price === i.price).length !== 1) return fail(`${L.shop} has two items at ${money(i.price)}`);
      if (new Set(allAt(i.price).map((x) => x.name)).size === 1)
        return { area: "shop", note: `${cap(L.ev)} shows one purchase from a shop in the city: ${money(i.price)}. Which item costs exactly that?`, answers: [i.name], hints: ["Only one item in the city shops costs exactly that.", `Go to ${s.name} and read the prices.`, i.name], fact: `${i.name} from ${s.name}`, kind: "item", place: s.name };
      return { area: "shop", note: `${cap(L.ev)} shows one purchase at ${s.name}: ${money(i.price)}. Which item costs exactly that?`, answers: [i.name], hints: ["The price is exact. Do not round it.", `Go to ${s.name} and read the prices.`, i.name], fact: `${i.name} from ${s.name}`, kind: "item", place: s.name };
    }
    case "shopBelow": {
      const s = shop();
      const i = s && s.items.find((x) => x.name === L.item);
      if (!i) return fail(`${L.item} is not at ${L.shop} any more`);
      const n = s.items.filter((x) => x.price < i.price).length;
      if (n < 1) return fail(`no item at ${L.shop} is cheaper than ${L.item}`);
      return { area: "shop", note: `${cap(L.who)} counted the items at ${s.name} that cost less than the ${i.name}. How many items is that? Type only the number.`, answers: [String(n)], hints: [`The ${i.name} costs ${money(i.price)}. Count only lower prices.`, `Go to ${s.name}.`, String(n)], fact: `the cheap items of ${s.name}`, kind: "number", value: n, place: s.name };
    }
    case "shopTop": {
      const s = shop();
      if (!s || s.items.length < 2) return fail(`${L.shop} is gone`);
      const top = [...s.items].sort((a, b) => b.price - a.price);
      if (top[0].price === top[1].price) return fail(`${L.shop} has two most costly items`);
      return { area: "shop", note: `"Only the best," says ${L.ev}. Which item is the most costly at ${s.name}?`, answers: [top[0].name], hints: ["Look for the highest price, not the best name.", `Go to ${s.name}.`, top[0].name], fact: `the most costly item at ${s.name}`, kind: "item", place: s.name };
    }
    case "shopPair": {
      const s = shop();
      const a = s && s.items.find((x) => x.name === L.a);
      const b = s && s.items.find((x) => x.name === L.b);
      if (!a || !b) return fail(`${L.a} or ${L.b} is not at ${L.shop} any more`);
      const t = a.price + b.price;
      if (s.items.filter((x) => x !== a && x.price === b.price).length !== 1) return fail(`${L.shop} has two items at ${money(b.price)}`);
      if (new Set(allAt(b.price, a.name).map((x) => x.name)).size === 1 && (ref.shops || []).flatMap((x) => x.items).filter((x) => x.name === a.name).every((x) => x.price === a.price))
        return { area: "shop", note: `${cap(L.ev)} lists two items from one shop, ${money(t)} together. One of them is the ${a.name}. Which is the other item?`, answers: [b.name], hints: [`Find the price of the ${a.name}. Take ${money(t)} minus that price.`, `Both items are at ${s.name}.`, b.name], fact: `the ${a.name} and the ${b.name} from ${s.name}`, kind: "item", place: s.name };
      return { area: "shop", note: `${cap(L.ev)} lists two items from ${s.name}, ${money(t)} together. One of them is the ${a.name}. Which is the other item?`, answers: [b.name], hints: [`Take ${money(t)} minus the price of the ${a.name}.`, `Go to ${s.name}.`, b.name], fact: `the ${a.name} and the ${b.name} from ${s.name}`, kind: "item", place: s.name };
    }
    case "shopBoth": {
      const has = (n) => (ref.shops || []).filter((s) => s.items.some((i) => i.name === n));
      const sa = has(L.a);
      const sb = has(L.b);
      const both = sa.filter((s) => sb.includes(s));
      if (both.length !== 1) return fail(`the ${L.a} and the ${L.b} are not in exactly one shop`);
      const end = L.end ? " The hideout is behind that shop." : "";
      return { area: "shop", note: `${cap(L.ev)} has two items on it: the ${L.a} and the ${L.b}. Both come from one shop in the city.${end} Which shop?`, answers: [both[0].name], hints: ["Only one shop sells these two items.", "Look at the shops on the City map.", both[0].name], fact: `the ${L.a} and the ${L.b}, both from ${both[0].name}`, kind: L.end ? "end" : "place", place: both[0].name };
    }
    case "itemText": {
      const i = (ref.items || []).find((x) => x.name === L.item);
      if (!i || !i.desc.includes(L.frag)) return fail(`the text of ${L.item} changed`);
      if ((ref.items || []).filter((x) => x.desc.includes(L.frag)).length !== 1) return fail(`two items have the text "${L.frag}"`);
      return { area: "market", note: `${cap(L.ev)} quotes an item text: "${L.frag}." Which item is it?`, answers: [i.name], hints: [`It is ${an(i.type)} item.`, `Look on the Item Market, in the ${i.type} items, and read the item texts.`, i.name], fact: `the ${i.name}`, kind: "item" };
    }
    case "eduCode": {
      const x = (ref.courses || []).find((c) => c.code === L.code);
      if (!x) return fail(`course ${L.code} is gone`);
      return { area: "edu", note: `${cap(L.who)} has a student card with the course code ${x.code}. What is the name of that course?`, answers: [x.name], hints: [`The subject is ${x.cat}.`, `Go to Education, ${x.cat}.`, x.name], fact: `the course "${x.name}"`, kind: "name" };
    }
    case "eduDays": {
      const x = (ref.courses || []).find((c) => c.code === L.code);
      if (!x) return fail(`course ${L.code} is gone`);
      return { area: "edu", note: `${cap(L.who)} took the course "${x.name}". How many days does that course take? Type only the number.`, answers: [String(x.days)], hints: ["One week is 7 days.", `Go to Education, ${x.cat}.`, String(x.days)], fact: `the course "${x.name}"`, kind: "number", value: x.days };
    }
    case "eduText": {
      const x = (ref.courses || []).find((c) => c.code === L.code);
      if (!x || !x.desc.includes(L.frag)) return fail(`the text of course ${L.code} changed`);
      return { area: "edu", note: `A notebook describes a course: "${L.frag}." What is the course code?`, answers: [x.code], hints: [`The subject is ${x.cat}.`, `Go to Education, ${x.cat}, and read the course texts.`, x.code], fact: `the course "${x.name}"`, kind: "name" };
    }
    case "stockAcr": {
      const x = (ref.stocks || []).find((s) => s.acr === L.acr);
      if (!x) return fail(`stock ${L.acr} is gone`);
      return { area: "stocks", note: `${cap(L.ev)} names a company: ${x.name}. What is its stock symbol?`, answers: [x.acr], hints: ["A stock symbol has 3 letters.", "Go to the Stock Market.", x.acr], fact: `${x.name} (${x.acr})`, kind: "name" };
    }
    case "stockBonus": {
      const x = (ref.stocks || []).find((s) => s.acr === L.acr);
      if (!x) return fail(`stock ${L.acr} is gone`);
      if ((ref.stocks || []).filter((s) => s.bonus === x.bonus).length !== 1) return fail(`two stocks give "${x.bonus}"`);
      return { area: "stocks", note: `${cap(L.who)} owns shares that give "${x.bonus}" as a benefit. Which stock is it? Type the name or the symbol.`, answers: [x.name, x.acr], hints: ["Each stock gives a benefit to large shareholders.", "Go to the Stock Market and open the benefits.", `${x.name} (${x.acr})`], fact: `${x.name} (${x.acr})`, kind: "name" };
    }
    case "gymTop": {
      const g = (ref.gyms || []).filter((x) => x.cls === L.cls && x.mod[L.stat]);
      const top = [...g].sort((a, b) => b.mod[L.stat] - a.mod[L.stat]);
      if (!top.length || (top[1] && top[0].mod[L.stat] === top[1].mod[L.stat])) return fail(`no single best ${L.cls} gym for ${L.stat}`);
      return { area: "gym", note: `${cap(L.who)} trains ${L.stat} at the ${L.cls} gym that gives the most ${L.stat}. Which gym?`, answers: [top[0].name], hints: [`Compare the ${L.stat} numbers of the ${L.cls} gyms.`, `Go to the Gym page, ${L.cls} gyms.`, top[0].name], fact: `${top[0].name}, a ${L.cls} gym`, kind: "place" };
    }
    case "propHappy": {
      const x = (ref.properties || []).find((p) => p.name === L.name);
      if (!x || !one(ref.properties, (p) => p.happy === x.happy)) return fail(`the happiness of ${L.name} is not unique`);
      return { area: "estate", note: `${cap(L.who)} lives in a property with ${num(x.happy)} happiness. Which property type is it?`, answers: [x.name], hints: ["More costly properties give more happiness.", "Go to the Estate Agents.", x.name], fact: `a ${x.name}`, kind: "place" };
    }
    case "propCost": {
      const x = (ref.properties || []).find((p) => p.name === L.name);
      if (!x || !one(ref.properties, (p) => p.cost === x.cost)) return fail(`the cost of ${L.name} is not unique`);
      return { area: "estate", note: `${cap(L.ev)} is a contract for a property of ${money(x.cost)}. Which property type is it?`, answers: [x.name], hints: ["Each property type has one price.", "Go to the Estate Agents.", x.name], fact: `a ${x.name}`, kind: "place" };
    }
    case "honor":
    case "medal": {
      const list = ref[L.t === "honor" ? "honors" : "medals"] || [];
      const x = list.find((h) => h.name === L.name);
      if (!x || !one(list, (h) => h.desc === x.desc)) return fail(`the ${L.t} ${L.name} changed`);
      return L.t === "honor"
        ? { area: "awards", note: `${cap(L.who)} wears an honor bar for this: "${x.desc}". What is the name of that honor?`, answers: [x.name], hints: ["Honors are the small bars next to a player name.", "Go to Awards, Honors.", x.name], fact: `the "${x.name}" honor`, kind: "name" }
        : { area: "awards", note: `${cap(L.ev)} shows a medal for this: "${x.desc}". What is the name of that medal?`, answers: [x.name], hints: ["Medals are on the same page as the honors.", "Go to Awards, Medals.", x.name], fact: `the "${x.name}" medal`, kind: "name" };
    }
    case "merit": {
      const x = (ref.merits || []).find((m) => m.name === L.name);
      if (!x || !x.desc.includes(L.frag)) return fail(`the merit ${L.name} changed`);
      return { area: "merits", note: `${cap(L.who)} spent merits on an upgrade: "${L.frag}." Which merit upgrade is it?`, answers: [x.name], hints: ["Merits buy small upgrades.", "Go to Merits.", x.name], fact: `the "${x.name}" merit`, kind: "name" };
    }
    case "track": {
      const x = (ref.tracks || []).find((t) => t.name === L.name);
      if (!x || !x.desc.includes(L.frag)) return fail(`the track ${L.name} changed`);
      return { area: "race", note: `${cap(L.who)} races on one track only. Its text says: "${L.frag}." Which track is it?`, answers: [x.name], hints: ["Each race track has its own text.", "Go to the Raceway and read the tracks.", x.name], fact: `the ${x.name} track`, kind: "place" };
    }
    case "museum": {
      const x = (ref.museum || []).find((m) => m.name === L.name);
      if (!x || !one(ref.museum, (m) => m.points === x.points)) return fail(`the points of ${L.name} are not unique`);
      return { area: "museum", note: `${cap(L.ev)} says that a full set gives ${num(x.points)} points at the Museum. Which set?`, answers: [x.name], hints: ["Each set gives a different number of points.", "Go to the Museum.", x.name], fact: `the ${x.name}`, kind: "name" };
    }
  }
  return fail("unknown clue type " + L.t);
}

// The code ending: the sum of all number answers of the case, built again after the other steps.
export function codeStep(values) {
  const t = values.reduce((a, b) => a + b, 0);
  return { note: "The last lock opens with one number: the sum of all the numbers that you found in this case. Type the number.", answers: [String(t)], hints: [`You found ${values.length} numbers.`, `Add: ${values.join(" + ")}.`, String(t)] };
}

// Build all live steps of a case again. Returns { data, changed, errors }. A step with an error keeps its old text.
export function refreshCase(data, ref) {
  const errors = [];
  let changed = false;
  const nums = [];
  const out = JSON.parse(JSON.stringify(data));
  const all = out.chapters.flatMap((ch) => ch.steps);
  all.forEach((s, i) => {
    if (!s.live) return;
    if (s.live.t === "codeSum") return;
    const b = build(s.live, ref);
    if (b.error) {
      errors.push(`step ${i + 1}: ${b.error}`);
      if (["shopBelow", "eduDays"].includes(s.live.t)) nums.push(Number(s.answers[0]));
      return;
    }
    if (b.kind === "number") nums.push(b.value);
    for (const k of ["note", "answers", "hints"]) {
      if (JSON.stringify(s[k]) !== JSON.stringify(b[k])) (s[k] = b[k]), (changed = true);
    }
  });
  all.forEach((s) => {
    if (!s.live || s.live.t !== "codeSum") return;
    const b = codeStep(nums);
    for (const k of ["note", "answers", "hints"]) {
      if (JSON.stringify(s[k]) !== JSON.stringify(b[k])) (s[k] = b[k]), (changed = true);
    }
  });
  return { data: out, changed, errors };
}
