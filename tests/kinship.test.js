// Run with: node --test tests/kinship.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const K = require("../public/kinship.js");

/*  grandpa ─ grandma
 *     ├── father ═ mother ─(sister)─ aunt
 *     │     ├── ego ═ wife ── child     (wife's father: inlaw)
 *     │     └── brother
 *     └── uncle ── cousin ── cousinKid
 */
const parent = (a, b) => ({ source: a, target: b, type: "family", relation: "Parent" });
const link = (relation) => (a, b) => ({ source: a, target: b, type: "family", relation });
const spouse = link("Spouse");
const sibling = link("Sibling");
const people = ["grandpa", "grandma", "father", "mother", "aunt", "ego", "wife", "child", "brother", "uncle", "cousin", "cousinKid", "inlaw", "friend"];
const links = [
  spouse("grandpa", "grandma"),
  parent("grandpa", "father"), parent("grandma", "father"), parent("grandpa", "uncle"), parent("grandma", "uncle"), sibling("father", "uncle"),
  spouse("father", "mother"), sibling("mother", "aunt"),
  parent("father", "ego"), parent("mother", "ego"), parent("father", "brother"), parent("mother", "brother"), sibling("ego", "brother"),
  spouse("ego", "wife"), parent("ego", "child"), parent("wife", "child"), parent("inlaw", "wife"),
  parent("uncle", "cousin"), parent("cousin", "cousinKid"),
  { source: "ego", target: "friend", type: "association", relation: "Ami" },
];
const tree = K.index(people.map((id) => ({ id })), links);
const steps = (options) => Object.fromEntries([...K.reach(tree, "ego", options)].map(([id, e]) => [id, e.steps]));
const sorted = (set) => [...set].sort();

test("counts blood steps, and never goes through a marriage", () => {
  assert.deepEqual(steps(), {
    ego: 0, father: 1, mother: 1, brother: 1, child: 1,
    grandpa: 2, grandma: 2, uncle: 2, aunt: 2, cousin: 3, cousinKid: 4,
  });
});

test("the other parent of one's child, and in-laws, count only with marriages", () => {
  const all = steps({ marriages: true });
  assert.equal(all.wife, 1);
  assert.equal(all.inlaw, 2);
  assert.equal(all.friend, undefined);
});

test("up to N and exactly N", () => {
  const cast = new Set(people);
  assert.deepEqual(sorted(K.select(tree, "ego", { mode: "upto", depth: 1, cast }).relatives), ["brother", "child", "father", "mother"]);
  assert.deepEqual(sorted(K.select(tree, "ego", { mode: "exact", depth: 3, cast }).relatives), ["cousin"]);
  const exact = K.select(tree, "ego", { mode: "exact", depth: 3, cast });
  assert.deepEqual(sorted(exact.ids), ["cousin", "ego", "father", "uncle"]);
  assert.equal(exact.edges.size, 3);
  assert.equal(K.select(tree, "ego", { mode: "all", cast }).relatives.size, 10);
});

test("people outside the cast are only bridges, never results", () => {
  const cast = new Set(["ego", "cousin", "wife"]);
  const found = K.select(tree, "ego", { mode: "all", cast });
  assert.deepEqual(sorted(found.relatives), ["cousin"]);
  assert.deepEqual(sorted(found.bridges), ["father", "uncle"]);
  assert.ok(found.edges.has(K.edgeKey("father", "uncle")));
});

test("between ways of the same length, takes the one already on screen", () => {
  const square = K.index(["a", "p", "q", "b"].map((id) => ({ id })), [parent("p", "a"), parent("q", "a"), parent("p", "b"), parent("q", "b")]);
  assert.deepEqual(sorted(K.select(square, "a", { mode: "all", cast: new Set(["a", "q", "b"]) }).bridges), []);
  assert.deepEqual(sorted(K.select(square, "a", { mode: "all", cast: new Set(["a", "p", "b"]) }).bridges), []);
});

test("names a relation by blood first, then through marriage", () => {
  assert.deepEqual(K.between(tree, "ego", "cousin"), { path: ["ego", "father", "uncle", "cousin"], steps: ["parent", "sibling", "child"], blood: true });
  assert.deepEqual(K.between(tree, "ego", "inlaw"), { path: ["ego", "wife", "inlaw"], steps: ["spouse", "parent"], blood: false });
  assert.equal(K.between(tree, "ego", "friend"), null);
});

test("a loop in the data does not hang it", () => {
  const loop = K.index([{ id: "x" }, { id: "y" }], [parent("x", "y"), parent("y", "x")]);
  assert.equal(K.reach(loop, "x").get("y").steps, 1);
});

test("the longest relation bounds the slider", () => {
  assert.equal(K.longest(tree), 5);
  assert.ok(K.longest(tree, true) >= 5);
});

test("deduced links: what the tree proves and no link says, from the elder side", () => {
  const people = ["old", "father", "uncle", "son", "cousin", "stranger"].map((id) => ({ id }));
  const family = (relation, source, target) => ({ type: "family", relation, source, target });
  const tree = K.index(people, [
    family("Parent", "old", "father"), family("Parent", "old", "uncle"), family("Sibling", "father", "uncle"),
    family("Parent", "father", "son"), family("Parent", "uncle", "cousin"),
  ]);
  const everybody = new Set(people.map(({ id }) => id));
  const names = (list) => list.map(({ from, to }) => `${from}>${to}`).sort();
  const at = (options) => names(K.deduced(tree, everybody, options));
  assert.deepEqual(at({ mode: "all" }), ["cousin>son", "father>cousin", "old>cousin", "old>son", "uncle>son"]);
  assert.deepEqual(at({ depth: 1 }), [], "the first degree is recorded");
  assert.deepEqual(at({ depth: 2 }), ["father>cousin", "old>cousin", "old>son", "uncle>son"]);
  assert.deepEqual(at({ mode: "exact", depth: 3 }), ["cousin>son"]);
  assert.deepEqual(names(K.deduced(tree, new Set(["uncle", "son"]), { depth: 2 })), ["uncle>son"], "through people who are not shown");
  const married = K.index([...people, { id: "wife" }], [family("Parent", "old", "father"), family("Spouse", "father", "wife")]);
  const both = new Set(["old", "wife"]);
  assert.deepEqual(names(K.deduced(married, both, { mode: "all" })), []);
  assert.deepEqual(names(K.deduced(married, both, { mode: "all", marriages: true })), ["old>wife"]);
});
