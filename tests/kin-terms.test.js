// Run with: node --test tests/kin-terms.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const K = require("../public/kinship.js");
const T = require("../public/kin-terms.js");

/*  gran ═ gramp
 *     ├── dad ═ mum, then dad ═ stepmum (her own child: stepsis, with ex)
 *     │     ├── ego ═ wife (parents wdad, wmum; brother wbro ═ wbrowife)   child kid ═ kidwife
 *     │     └── sis ═ sishusb
 *     │   dad ═ stepmum: halfbro
 *     └── uncle ═ auntm ── cousin ── cousinkid
 *  solo: only a father (sdad) on record, who is married to swife
 */
const link = (relation) => (a, b) => ({ source: a, target: b, type: "family", relation });
const parent = link("Parent");
const spouse = link("Spouse");
const sibling = link("Sibling");
const born = (child, ...parents) => parents.map((p) => parent(p, child));
const women = ["gran", "mum", "stepmum", "stepsis", "wife", "wmum", "wbrowife", "kidwife", "sis", "auntm", "swife"];
const men = ["gramp", "dad", "ex", "ego", "wdad", "wbro", "kid", "sishusb", "halfbro", "uncle", "cousin", "cousinkid", "solo", "sdad", "kwdad"];
const tree = K.index(
  [...women, ...men].map((id) => ({ id })),
  [
    spouse("gran", "gramp"), ...born("dad", "gran", "gramp"), ...born("uncle", "gran", "gramp"), sibling("dad", "uncle"),
    spouse("dad", "mum"), spouse("dad", "stepmum"), ...born("ego", "dad", "mum"), ...born("sis", "dad", "mum"), sibling("ego", "sis"),
    ...born("halfbro", "dad", "stepmum"), sibling("ego", "halfbro"), ...born("stepsis", "stepmum", "ex"),
    spouse("ego", "wife"), ...born("wife", "wdad", "wmum"), ...born("wbro", "wdad", "wmum"), sibling("wife", "wbro"), spouse("wbro", "wbrowife"),
    ...born("kid", "ego", "wife"), spouse("kid", "kidwife"), parent("kwdad", "kidwife"), spouse("sis", "sishusb"),
    spouse("uncle", "auntm"), ...born("cousin", "uncle", "auntm"), parent("cousin", "cousinkid"),
    parent("sdad", "solo"), spouse("sdad", "swife"),
  ]
);
const about = (lang) => ({
  lang,
  sexOf: (id) => (women.includes(id) ? "F" : men.includes(id) ? "M" : null),
  parentCount: (id) => K.parentCount(tree, id),
});
/** What `who` is to `whom`. */
const is = (who, whom, lang = "fr") => T.describe(K.between(tree, who, whom), about(lang)).text;

test("in-laws have their own words", () => {
  assert.equal(is("wmum", "ego"), "belle-mère");
  assert.equal(is("ego", "wdad"), "gendre");
  assert.equal(is("wife", "mum"), "belle-fille");
  assert.equal(is("wbro", "ego"), "beau-frère");
  assert.equal(is("sishusb", "ego"), "beau-frère");
  assert.equal(is("wbrowife", "ego"), "belle-sœur");
});

test("the mother of a wife and the new wife of a father are two relations", () => {
  const kind = (who) => T.describe(K.between(tree, who, "ego"), about("fr")).kind;
  assert.equal(kind("wmum"), "parentInLaw");
  assert.equal(kind("stepmum"), "stepParent");
  assert.deepEqual([is("wmum", "ego", "en"), is("stepmum", "ego", "en")], ["mother-in-law", "stepmother"]);
  assert.deepEqual([is("wmum", "ego", "es"), is("stepmum", "ego", "es")], ["suegra", "madrastra"]);
  assert.equal(is("ego", "stepmum"), "beau-fils");
});

test("half-siblings share one parent, stepsiblings none", () => {
  assert.equal(is("halfbro", "ego"), "demi-frère");
  assert.equal(is("sis", "halfbro"), "demi-sœur");
  assert.equal(is("sis", "ego"), "sœur");
  assert.equal(is("stepsis", "ego"), "quasi-sœur");
  assert.equal(is("stepsis", "halfbro"), "demi-sœur");
});

test("with one parent on record, the other one's wife may be the mother", () => {
  assert.equal(is("swife", "solo"), "épouse du père");
  assert.equal(is("solo", "swife"), "fils de l’époux");
  assert.equal(is("swife", "solo", "en"), "wife of the father");
  assert.equal(is("swife", "solo", "es"), "esposa del padre");
});

test("blood relatives further away, and by marriage", () => {
  assert.equal(is("uncle", "ego"), "oncle");
  assert.equal(is("uncle", "kid"), "grand-oncle");
  assert.equal(is("kid", "uncle"), "petit-neveu");
  assert.equal(is("cousin", "ego"), "cousin");
  assert.equal(is("cousinkid", "ego"), "cousin éloigné");
  assert.equal(is("gran", "kid"), "arrière-grand-mère");
  assert.equal(is("auntm", "ego"), "tante par alliance");
  assert.equal(is("wife", "gran"), "petite-fille par alliance");
});

test("longer ways are told in words, never as a degree", () => {
  assert.equal(is("kwdad", "ego"), "père de la belle-fille");
  assert.equal(is("kwdad", "ego", "en"), "father of the daughter-in-law");
  const far = T.describe({ path: [..."abcdefgh"], steps: ["spouse", "parent", "spouse", "parent", "spouse", "parent", "spouse"] }, { ...about("fr"), parentCount: () => 0 });
  assert.equal(far.kind, "distant");
  assert.doesNotMatch(far.text, /\d/);
});

test("a spouse is a spouse, even among cousins, and nearer marriages are kept", () => {
  const royal = K.index(
    ["g", "p1", "p2", "a", "b", "s"].map((id) => ({ id })),
    [parent("g", "p1"), parent("g", "p2"), sibling("p1", "p2"), parent("p1", "a"), parent("p2", "b"), parent("p2", "s"), sibling("b", "s"), spouse("a", "b")]
  );
  assert.deepEqual(K.between(royal, "a", "b").steps, ["spouse"]);
  const both = K.between(royal, "a", "s");
  assert.deepEqual(both.steps, ["parent", "sibling", "child"]);
  assert.deepEqual(both.also.steps, ["spouse", "sibling"]);
});

test("recognizes a recorded word that says what the tree proves", () => {
  const uncle = { kind: "uncle", n: 1 };
  assert.ok(T.says("Oncle", uncle) && T.says("aunt", uncle) && T.says("Tío", uncle));
  assert.ok(!T.says("Cousin", uncle) && !T.says("Rival", uncle));
  assert.ok(T.says("Belle-mère", { kind: "stepParent" }) && T.says("Belle-mère", { kind: "parentInLaw" }));
});
