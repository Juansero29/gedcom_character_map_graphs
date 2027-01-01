"use strict";

// Run with: node --test tests/edits.test.js
// An edit of the reader, written as rows: what the page shows after it, at every chapter.
// Everybody here is invented, and each test has its own temporary file.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { Store } = require("../model/store");
const { View } = require("../model/view");
const { treeAt } = require("../model/tree");
const { writeEdit } = require("../model/edits");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "xray-edits-test-"));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const refused = (code) => (error) => error.code === code;

/** Two volumes of one series, filled as if by the tablet. */
let files = 0;
function library(t) {
  const store = new Store(path.join(root, `${(files += 1)}.sqlite`));
  t.after(() => store.close());
  const insert = (table, row) => store.insert({ name: table, columns: Object.keys(row), rows: [Object.values(row)] });
  insert("series", { id: "saga", title: "Saga" });
  ["v1", "v2"].forEach((id, i) => {
    insert("book", { id: `book-${id}`, title: id, series_id: "saga", series_number: i + 1 });
    insert("story", { id, book_id: `book-${id}`, number: 1 });
    insert("chapter", { id: `${id}-1`, story_id: id, number: 1 });
  });
  const numbers = {};
  const add = (table, row, { chapter = 1, story = "v1", by = "tablet", source = "import", replaced = [] } = {}) => {
    const number = (numbers[by] = (numbers[by] || 0) + 1);
    const known = table === "entity" ? {} : { known_story: story, known_chapter: chapter, known_at: 0 };
    const said = ["name", "fact", "link", "event"].includes(table) ? { source } : {};
    const id = `${by}:${number}`;
    insert(table, { id, made_on: by, number, made_at: 1, ...known, ...said, ...row });
    store.db.prepare("INSERT OR REPLACE INTO device (id, received) VALUES (?, ?)").run(by, number);
    replaced.forEach((old) => {
      const next = (numbers[by] += 1);
      insert("replaces", { id: `${by}:${next}`, made_on: by, number: next, made_at: 1, new_id: id, old_id: old });
    });
    return id;
  };
  const person = (text, place) => {
    const id = add("entity", { scope_kind: "series", scope_id: "saga" });
    add("name", { entity_id: id, text, kind: "main" }, place);
    add("fact", { entity_id: id, field: "kind", value: "person" }, place);
    return id;
  };
  const at = (chapter, story = "v1") => new View(store.tables(), { story, chapter, at: 1 });
  const edit = (change, chapter = 16, story = "v1") => writeEdit(store, { story, chapter, at: 0.5 }, change);
  const set = (id, fields, chapter, story) => edit({ kind: "person", person: id, fields }, chapter, story);
  return { store, add, person, at, edit, set };
}
const values = (at, id, field, chapters) => chapters.map((chapter) => at(chapter).valueOf(id, field));

test("a correction holds from where the mistake was, and leaves what was true before", (t) => {
  const { add, person, at, set } = library(t);
  const ann = person("Ann");
  const job = (value, chapter, source) => add("fact", { entity_id: ann, field: "role", value }, { chapter, source });
  job("squire", 2);
  job("kinght", 6);
  job("kinght", 9); // said again by a later scan
  set(ann, { traits: { role: "knight" } });
  assert.deepEqual(values(at, ann, "role", [1, 2, 5, 6, 9, 16]), [null, "squire", "squire", "knight", "knight", "knight"]);
  set(ann, { traits: { role: "Knight" } });
  assert.deepEqual(values(at, ann, "role", [5, 6, 16]), ["squire", "Knight", "Knight"]);
  // Nothing is written when nothing changes
  const count = at(16).table("fact").length;
  set(ann, { traits: { role: "Knight" } });
  assert.equal(at(16).table("fact").length, count);
});

test("what never changes is corrected everywhere, and what is new begins where the reader is", (t) => {
  const { add, person, at, set } = library(t);
  const ann = person("Ann");
  add("fact", { entity_id: ann, field: "birth_date", value: "ABT 1290" }, { chapter: 2 });
  add("fact", { entity_id: ann, field: "birth_date", value: "1291" }, { chapter: 4, source: "verified" });
  set(ann, { birth: { date: "1293", place: "Lyon" }, occupation: "weaver" }, 7);
  assert.deepEqual(values(at, ann, "birth_date", [1, 2, 4, 16]), [null, "1293", "1293", "1293"]);
  assert.deepEqual(values(at, ann, "birth_place", [6, 8]), [null, "Lyon"]);
  assert.deepEqual(values(at, ann, "occupation", [6, 8]), [null, "weaver"]);
});

test("an emptied field stays empty, also when it had an older value", (t) => {
  const { add, person, at, set } = library(t);
  const ann = person("Ann");
  add("fact", { entity_id: ann, field: "role", value: "squire" }, { chapter: 3 });
  add("fact", { entity_id: ann, field: "role", value: "knight" }, { chapter: 9 });
  add("fact", { entity_id: ann, field: "opinions", value: "None." });
  set(ann, { traits: { role: "" } });
  assert.deepEqual(values(at, ann, "role", [3, 9, 16]), [null, null, null]);
  assert.equal(at(16).valueOf(ann, "opinions"), "None.");
});

test("a death is told where the reader is, and taken back everywhere", (t) => {
  const { add, person, at, set } = library(t);
  const ann = person("Ann");
  add("fact", { entity_id: ann, field: "status", value: "alive" });
  set(ann, { death: { date: "1316", place: "Paris" } }, 12);
  assert.deepEqual(values(at, ann, "status", [1, 11, 13]), ["alive", "alive", "dead"]);
  assert.deepEqual(values(at, ann, "death_date", [11, 13]), [null, "1316"]);
  set(ann, { death: { date: "1317", place: "" } }, 14);
  assert.deepEqual(values(at, ann, "death_date", [11, 13]), [null, "1317"]);
  assert.equal(at(16).valueOf(ann, "death_place"), null);
  set(ann, { death: false }, 14);
  assert.deepEqual(values(at, ann, "status", [1, 11, 13, 16]), ["alive", "alive", "alive", "alive"]);
  assert.equal(at(16).valueOf(ann, "death_date"), null);
});

test("sex: the word of the scan does not contradict it", (t) => {
  const { add, person, at, set } = library(t);
  const ann = person("Ann");
  add("fact", { entity_id: ann, field: "gender", value: "Male" });
  set(ann, { sex: "F" });
  assert.equal(at(16).valueOf(ann, "sex"), "F");
  assert.equal(at(16).valueOf(ann, "gender"), null);
});

test("names: a new main name, others added, taken out, and wanted again", (t) => {
  const { add, person, at, set } = library(t);
  const ann = person("Ann", { chapter: 2 });
  add("name", { entity_id: ann, text: "The Weaver", kind: "alias" }, { chapter: 5 });
  set(ann, { name: "Anna" });
  assert.deepEqual(at(3).names(ann), ["Anna", "Ann"]);
  assert.deepEqual(at(16).names(ann), ["Anna", "Ann", "The Weaver"]);
  set(ann, { name: "Annette" });
  assert.deepEqual(at(3).names(ann).sort(), ["Ann", "Anna", "Annette"]);
  assert.equal(at(3).nameOf(ann), "Annette");
  set(ann, { aliases: ["Ann", "Annie"] });
  assert.deepEqual(at(16).names(ann), ["Annette", "Ann", "Annie"]);
  assert.deepEqual(at(5).names(ann), ["Annette", "Ann"], "taken out where it was, new where the reader is");
  set(ann, { aliases: ["Ann", "Annie", "the weaver"] });
  assert.deepEqual(at(16).names(ann).sort(), ["Ann", "Annette", "Annie", "The Weaver"]);
  // Another name becomes the main one: the page no longer lists it among the others
  set(ann, { name: "Annie", aliases: ["Ann", "The Weaver"] });
  assert.equal(at(16).nameOf(ann), "Annie");
  assert.throws(() => set(ann, { name: "  " }), refused("name_needed"));
  // Hidden on the tablet, which still uses it in the book; then wanted here
  add("decision", { kind: "name_hidden", subject: ann, other: "ann" });
  assert.ok(!at(16).names(ann).includes("Ann"));
  set(ann, { aliases: ["Ann", ...at(16).names(ann).slice(1)] });
  assert.ok(at(16).names(ann).includes("Ann"));
});

test("another name shows once the book has used it, and an edit does not lose the ones that wait", (t) => {
  const { store, add, person, at, set } = library(t);
  const ann = person("Ann");
  ["The Weaver", "Ann the Great", "Queen Ann"].forEach((text) => add("name", { entity_id: ann, text, kind: "alias" }));
  const met = (names, owner = ann) => store.insert({ name: "housekeeping", columns: ["owner", "key", "value"], rows: [[owner, "names_met", JSON.stringify({ names })]] });
  assert.equal(at(1).shownNames(ann).length, 4, "nobody has searched the text");
  const bea = person("Bea");
  add("name", { entity_id: bea, text: "Bea the Bold", kind: "alias" });
  met({ "the weaver": ["v1", 5, 0.5], "Queen Ann": ["v2", 3, 0] });
  assert.deepEqual(at(16).shownNames(bea), ["Bea"], "not searched yet: late rather than early");
  const shown = (chapter, story) => at(chapter, story).shownNames(ann);
  assert.deepEqual([4, 5].map((chapter) => shown(chapter)), [["Ann"], ["Ann", "The Weaver"]]);
  assert.deepEqual([shown(2, "v2"), shown(3, "v2")].map((names) => names.length), [2, 3], "a volume before is read");
  assert.ok(![...Array(30).keys()].some((chapter) => shown(chapter, "v2").includes("Ann the Great")), "never in the book");
  assert.equal(at(1).names(ann).length, 4, "nothing is taken out of the library");

  set(ann, { aliases: ["The Weaver", "Annie"] }, 9);
  assert.deepEqual(shown(16).sort(), ["Ann", "Annie", "The Weaver"]);
  assert.ok(shown(3, "v2").includes("Queen Ann"), "the name that waited is still there");
  set(ann, { aliases: ["The Weaver", "Annie", "Queen Ann"] }, 9);
  assert.ok(shown(16).includes("Queen Ann"), "the reader knows it");
  set(ann, { aliases: ["Annie", "Queen Ann"] }, 9);
  assert.ok(!shown(16).includes("The Weaver"));

  // Joined entities: what was met under either one counts
  const mask = person("The mask");
  add("name", { entity_id: mask, text: "Old Ann", kind: "alias" });
  met({ "Old Ann": ["v1", 2, 0] }, mask);
  add("link", { kind: "same", nature: "mistake", from_id: mask, to_id: ann });
  assert.ok(shown(16).includes("Old Ann"));
});

test("a main name written by the tablet, or by a joined entity, gives way", (t) => {
  const { add, person, at, set } = library(t);
  const mask = person("The mask");
  const king = person("The king");
  add("link", { kind: "same", nature: "mistake", from_id: mask, to_id: king });
  add("name", { entity_id: king, text: "King Otto", kind: "main" }, { by: "zz-tablet", source: "reader" });
  assert.equal(at(16).nameOf(mask), "King Otto");
  set(mask, { name: "Otto I" });
  assert.equal(at(16).nameOf(king), "Otto I");
  assert.ok(at(16).names(king).includes("King Otto"));
});

test("a value of the reader written on another device gives way too, whatever the names of the devices", (t) => {
  const { add, person, at, set } = library(t);
  const ann = person("Ann");
  add("fact", { entity_id: ann, field: "role", value: "a" }, { by: "zy", source: "reader", chapter: 3 });
  add("fact", { entity_id: ann, field: "role", value: "b" }, { by: "zz", source: "reader", chapter: 3 });
  assert.equal(at(16).valueOf(ann, "role"), "b");
  set(ann, { traits: { role: "c" } });
  assert.equal(at(3).valueOf(ann, "role"), "c");
});

test("first appearance: earlier, later, in another volume; a name revealed later is not revealed sooner", (t) => {
  const { add, person, at, set } = library(t);
  const ann = person("The stranger", { chapter: 5 });
  add("name", { entity_id: ann, text: "Queen Ann", kind: "main", source: "verified" }, { chapter: 12 });
  const names = (chapter, story) => at(chapter, story).names(ann);
  set(ann, { visibleFrom: { book_index: 1, chapter_index: 3 } });
  assert.deepEqual([2, 3, 11, 12].map((chapter) => names(chapter)[0]), [undefined, "The stranger", "The stranger", "Queen Ann"]);
  set(ann, { visibleFrom: { book_index: 1, chapter_index: 8 } });
  assert.deepEqual([7, 8, 12].map((chapter) => names(chapter)[0]), [undefined, "The stranger", "Queen Ann"]);
  set(ann, { visibleFrom: { book_index: 2, chapter_index: 4 } });
  assert.deepEqual([names(30), names(3, "v2"), names(4, "v2").length], [[], [], 2]);
  set(ann, { visibleFrom: false }, 5, "v2");
  assert.equal(at(1).isKnown(ann), true);
  assert.throws(() => set(ann, { visibleFrom: { book_index: 9 } }), refused("unknown_book"));
});

test("phrases and life events: only what changed is written", (t) => {
  const { add, person, at, set } = library(t);
  const ann = person("Ann");
  add("fact", { entity_id: ann, field: "quote", value: "Yes." }, { chapter: 2 });
  add("fact", { entity_id: ann, field: "quote", value: "No." }, { chapter: 3 });
  set(ann, { quotes: ["No.", " Perhaps. ", ""], firstMentions: ["Ann came in."] });
  assert.deepEqual(at(16).facts(ann, "quote").map((row) => row.value), ["No.", "Perhaps."]);
  assert.deepEqual(at(3).facts(ann, "quote").map((row) => row.value), ["No."]);

  const shown = (chapter = 16) => at(chapter).lifeEvents(ann).map(({ title, place, date }) => [title, place, date]);
  set(ann, { events: [{ type: "Wedding", date: "1310", place: "Lyon", note: "", quote: "" }, { type: "Trial" }, {}] }, 4);
  assert.deepEqual(shown(), [["Wedding", "Lyon", "1310"], ["Trial", null, null]]);
  const [wedding, trial] = at(16).lifeEvents(ann);
  const kept = { id: trial.id, type: "Trial" };
  set(ann, { events: [{ id: wedding.id, type: "Wedding", date: "1311", place: "Lyon" }, kept] }, 9);
  assert.deepEqual(shown(4).sort(), [["Trial", null, null], ["Wedding", "Lyon", "1311"]], "at the place of the first one");
  assert.ok(at(16).lifeEvents(ann).some(({ id }) => id === trial.id), "the other one was not written again");
  set(ann, { events: [kept] });
  assert.deepEqual(shown(), [["Trial", null, null]]);
  assert.throws(() => set(ann, { events: [{ id: "tablet:999", type: "x" }] }), refused("missing_event"));
});

test("a person is made, then deleted, at every chapter", (t) => {
  const { at, edit } = library(t);
  const id = edit({ kind: "person", create: true, fields: { name: "Zoe", sex: "F", aliases: ["Z", "zoe"], visibleFrom: { book_index: 1, chapter_index: 3 }, birth: { date: "1300" }, death: false } }, 6);
  assert.deepEqual([2, 3, 6].map((chapter) => at(chapter).names(id)), [[], ["Zoe"], ["Zoe", "Z"]]);
  assert.deepEqual([at(3).kindOf(id), at(3).valueOf(id, "sex"), at(6).valueOf(id, "birth_date")], ["person", "F", "1300"]);
  assert.deepEqual(at(3, "v2").entities("person"), [id], "the whole series knows her");
  edit({ kind: "delete", person: id });
  assert.deepEqual([3, 6, 16].map((chapter) => at(chapter).isKnown(id)), [false, false, false]);
  assert.throws(() => edit({ kind: "delete", person: id }), refused("missing_person"));
});

test("links: made, refused, changed and taken out", (t) => {
  const { store, add, person, at, edit } = library(t);
  const [ann, bea, tom, eve] = ["Ann", "Bea", "Tom", "Eve"].map((name) => person(name));
  const link = (role, me, other, more) => edit({ kind: "relation", action: "add", role, me, other, ...more }, 5);
  link("parent", ann, bea);
  link("child", tom, ann);
  link("spouse", bea, tom, { note: "A wedding.", quote: "They wed." });
  assert.deepEqual(treeAt(at(5)).families, [{ parents: [bea, tom], children: [ann] }]);
  assert.deepEqual(treeAt(at(4)).families, []);
  assert.equal(at(5).links("union")[0].passage, "They wed.");
  const before = store.held().length + at(16).table("link").length;
  assert.throws(() => link("parent", ann, eve), refused("too_many"));
  assert.throws(() => link("parent", bea, ann), refused("circle"));
  assert.throws(() => link("spouse", tom, bea), refused("already_there"));
  assert.throws(() => link("other", ann, eve, { myRole: "" }), refused("bad_form"));
  assert.throws(() => link("sibling", ann, "tablet:999"), refused("missing_person"));
  assert.equal(store.held().length + at(16).table("link").length, before);

  // Written by two scans, with a word that is part of it, and one that unites both
  const tie = add("link", { kind: "tie", from_id: ann, to_id: eve, word_from: "rival", since: "1310" }, { chapter: 2 });
  add("link", { kind: "tie", from_id: ann, to_id: eve, word_from: "Rival" }, { chapter: 4 });
  add("link", { kind: "tie", from_id: ann, to_id: eve, word_from: "envious", part_of: tie }, { chapter: 6 });
  add("link", { kind: "word", from_id: eve, to_id: ann, word_both: "rivals" }, { chapter: 2 });
  const change = (id, more) => edit({ kind: "relation", action: "change", link: id, me: ann, other: eve, role: "other", ...more });
  const noted = change(tie, { myRole: "rival", note: "Over a loom." });
  const ties = (chapter) => treeAt(at(chapter)).ties.map((one) => [one.link.word_from, one.link.note, one.link.since, one.parts.map((part) => part.word_from)]);
  assert.deepEqual(ties(3), [["rival", "Over a loom.", "1310", []]]);
  assert.deepEqual(ties(16), [["rival", "Over a loom.", "1310", ["envious"]]]);
  assert.equal(at(16).links("word").length, 1);
  const friends = change(noted, { myRole: "friend", theirRole: "patron" });
  assert.deepEqual(ties(3), [["friend", null, null, []]]);
  assert.deepEqual(ties(16), [["friend", null, null, []]]);
  assert.equal(at(16).links("word").length, 0, "the word for the rivals went with the last of their ties");
  assert.throws(() => change(noted, { myRole: "x" }), refused("missing_link"));
  edit({ kind: "relation", action: "remove", link: friends });
  assert.deepEqual([ties(3), ties(16)], [[], []]);

  const [union] = at(16).links("union");
  edit({ kind: "relation", action: "remove", link: union.id });
  assert.equal(treeAt(at(16)).families.length, 2, "without a couple, the child is with each parent");
});

test("a link is called by the last words said of it, two at most, each once", (t) => {
  const { wordsOf } = require("../model/relation-words");
  const { add, person, at, edit } = library(t);
  const [ann, eve, tom] = ["Ann", "Eve", "Tom"].map((name) => person(name));
  const tie = (from, to, whole, parts) => {
    const id = add("link", { kind: "tie", from_id: from, to_id: to, word_from: whole }, { chapter: 9 });
    parts.forEach(([word, chapter, nature]) => add("link", { kind: "tie", from_id: from, to_id: to, word_from: word, part_of: id, nature: nature || null }, { chapter }));
    return id;
  };
  const words = (chapter, from) => treeAt(at(chapter)).ties.filter(({ link }) => link.from_id === from).map((one) => wordsOf(at(chapter), one));
  const both = tie(ann, eve, "Ally / political ally / Enemy / Cousin", [["Ally", 2], ["political ally", 4], ["Enemy", 9], ["Cousin", 9, "undated"]]);
  assert.deepEqual(words(9, ann), ["Enemy / Cousin"], "family first, then what was said last");
  tie(tom, eve, "Ally / Rival / Enemy / Heir", [["Ally", 2], ["Rival", 5], ["Enemy", 9], ["Heir", 9, "undated"]]);
  assert.deepEqual(words(9, tom), ["Rival / Enemy"], "a word nobody can date may tell what comes later");
  tie(eve, tom, "Ally / Ally, political ally", []);
  assert.deepEqual(words(9, eve), ["Ally"]);
  tie(eve, ann, "Lady in waiting of the household of the queen", []);
  assert.ok(words(9, eve).every((word) => word.length <= 30));

  // Only the reason is changed on the page, which shows the words in short: none is lost
  const { translator } = require("../model/page-edits");
  const { link } = treeAt(at(9)).ties.find((one) => one.link.id === both);
  const view = at(9);
  view.table("housekeeping").push(...[ann, eve].map((owner, i) => ({ owner, key: "person", value: `I000${i + 1}` })));
  const ends = { kind: "relation", role: "other", me: "@I0001@", other: "@I0002@" };
  const [change] = translator().toRows(view, { ...ends, action: "remove", rela: "Enemy / Cousin", otherRela: null }, { ...ends, action: "add", myRole: "Enemy / Cousin", theirRole: "", note: "Since the trial.", quote: "" });
  assert.deepEqual([change.link, change.myRole], [both, link.word_from]);
  edit(change, 9);
  assert.deepEqual(words(9, ann), ["Enemy / Cousin"]);
  assert.equal(treeAt(at(9)).ties.find((one) => one.link.from_id === ann).link.note, "Since the trial.");
});

test("a word of a link ends where the story breaks it, and may hold again", (t) => {
  const { pageOf } = require("../model/page");
  const { store, add, person, at } = library(t);
  const [ann, eve] = ["Ann", "Eve"].map((name, i) => {
    const id = person(name);
    store.insert({ name: "housekeeping", columns: ["owner", "key", "value"], rows: [[id, "person", `I000${i + 1}`]] });
    return id;
  });
  const tie = (from, to, whole, more = {}) => add("link", { kind: "tie", from_id: from, to_id: to, word_from: whole, ...more }, { chapter: 2 });
  const part = (of, from, to, word, chapter, nature = null) => add("link", { kind: "tie", from_id: from, to_id: to, word_from: word, part_of: of, nature }, { chapter });
  const one = tie(ann, eve, "Ally / Cousin", { word_to: "Ally" });
  part(one, ann, eve, "Ally", 2);
  part(one, ann, eve, "Cousin", 2, "undated");
  add("link", { kind: "word", from_id: ann, to_id: eve, word_both: "Allies" }, { chapter: 2 });
  part(one, ann, eve, "Ally", 6, "ended");
  const said = (chapter) => {
    const page = pageOf(at(chapter));
    return [...[...page.ged.matchAll(/2 RELA (.*)/g)].map((found) => found[1]), page.sidecar.pair_labels[0]?.label ?? null];
  };
  assert.deepEqual(said(5), ["Ally / Cousin", "Ally", "Allies"]);
  assert.deepEqual(said(6), ["Cousin", "Cousin", null], "the word, its plural and the other side; a family tie stays");
  part(one, ann, eve, "Former ally", 7);
  assert.deepEqual(said(7), ["Cousin / Former ally", "Cousin / Former ally", null], "not shortened to the word that ended");
  part(one, ann, eve, "Ally", 9);
  assert.equal(said(9)[2], "Allies", "allies again");
  assert.match(said(9)[0], /Ally$/i);

  // All of it ended: nothing is left to say between them. A word the reader chose does not end
  const [tom, zoe] = ["Tom", "Zoe"].map((name, i) => {
    const id = person(name);
    store.insert({ name: "housekeeping", columns: ["owner", "key", "value"], rows: [[id, "person", `I000${i + 3}`]] });
    return id;
  });
  const two = tie(tom, zoe, "Rival");
  part(two, tom, zoe, "Rival", 2);
  part(two, tom, zoe, "Rival", 4, "ended");
  const between = (chapter) => pageOf(at(chapter)).ged.includes("1 ASSO @I0004@");
  assert.deepEqual([3, 4].map(between), [true, false]);
  part(two, tom, zoe, "Rival", 2, "kept");
  assert.equal(between(4), true);
});

test("a link changed from one chapter on keeps what was true before", (t) => {
  const { pageOf } = require("../model/page");
  const { store, add, person, at } = library(t);
  const { writePageEdits } = require("../model/edits");
  const numbered = (name, number) => {
    const id = person(name);
    store.insert({ name: "housekeeping", columns: ["owner", "key", "value"], rows: [[id, "person", number]] });
    return id;
  };
  const [ann, eve, tom, zoe] = ["Ann", "Eve", "Tom", "Zoe"].map((name, i) => numbered(name, `I000${i + 1}`));
  const tie = (from, to, whole, chapter, parts = [], more = {}) => {
    const id = add("link", { kind: "tie", from_id: from, to_id: to, word_from: whole, note: "Old reason.", ...more }, { chapter });
    parts.forEach(([word, when, nature = null]) => add("link", { kind: "tie", from_id: from, to_id: to, word_from: word, part_of: id, nature }, { chapter: when }));
  };
  tie(ann, eve, "Ally / political ally / Rival", 2, [["Rival", 2], ["Ally", 3], ["political ally", 4]]);
  tie(eve, ann, "Ally / Cousin", 4, [["Ally", 4], ["Cousin", 4, "undated"]]);
  tie(tom, zoe, "Squire", 3, [], { word_to: "Master" });
  const sides = (chapter, a = 1, b = 2) => {
    const { ged } = pageOf(at(chapter));
    const line = (me, other) => ged.split(/\n(?=0 )/).find((one) => one.startsWith(`0 @I000${me}@`)).match(new RegExp(`1 ASSO @I000${other}@\\n2 RELA (.*)`))?.[1] ?? null;
    return [line(a, b), line(b, a)];
  };
  const turn = (me, other, [rela, otherRela], from, added, chapter = 17) => {
    const ends = { kind: "relation", role: "other", me: `@I000${me}@`, other: `@I000${other}@` };
    const step = { ...ends, action: "remove", rela, otherRela, from };
    writePageEdits(store, { story: "v1", chapter, at: 0.5 }, added ? [step, { ...ends, action: "add", from, ...added }] : [step]);
  };
  const from = (chapter) => ({ book_index: 1, chapter_index: chapter });
  const before = sides(13);
  assert.deepEqual(before, ["Rival / Ally", "Ally / Cousin"]);
  turn(1, 2, before, from(14), { myRole: "Enemy", theirRole: "Enemy", note: "Betrayed.", quote: "" });
  assert.deepEqual(sides(13), before, "nothing changed before");
  assert.deepEqual(sides(14), ["Enemy", "Cousin / Enemy"], "no older word comes back, and a family tie stays");
  assert.deepEqual(sides(20), sides(14));
  const notes = (chapter) => [...pageOf(at(chapter)).ged.matchAll(/Old reason|Betrayed/g)].map(([said]) => said);
  assert.ok(!notes(13).includes("Betrayed") && notes(14).filter((said) => said === "Betrayed").length === 2);

  // The page can go back through the chapters
  const { tie_history: history } = pageOf(at(17)).sidecar;
  const own = history.find(({ a, b }) => a === "I0001" && b === "I0002");
  const steps = own.steps.map(({ chapter_pct: _, ...step }) => step);
  assert.deepEqual(steps.at(-1), { book_index: 1, chapter_index: 14, words: ["Enemy"], back: ["Cousin / Enemy"] });
  assert.deepEqual(steps.at(-2), { book_index: 1, chapter_index: 4, words: [before[0]], back: [before[1]] });

  // Friends again later, then nothing at all
  turn(1, 2, sides(17), from(16), { myRole: "Ally", theirRole: "Ally", note: "Betrayed.", quote: "" });
  const line = pageOf(at(17)).ged.split("1 ASSO @I0002@")[1].split(/\n[01] /)[0];
  assert.ok(!/Betrayed|Old reason/.test(line), "the reason of what has ended goes with it");
  assert.deepEqual([13, 15, 16].map((chapter) => sides(chapter)[0]), ["Rival / Ally", "Enemy", "Ally"]);
  turn(1, 2, sides(17), from(17), null);
  assert.deepEqual(sides(17), [null, "Cousin"]);
  assert.deepEqual(sides(16), ["Ally", "Cousin / Ally"]);

  // One row that says both sides; and a chapter still to come counts as here
  assert.deepEqual(sides(17, 3, 4), ["Squire", "Master"]);
  turn(3, 4, ["Squire", "Master"], from(9), { myRole: "Knight", theirRole: "Master", note: "Old reason.", quote: "" });
  assert.deepEqual([8, 9].map((chapter) => sides(chapter, 3, 4)), [["Squire", "Master"], ["Knight", "Master"]]);
  turn(3, 4, ["Knight", "Master"], from(40), { myRole: "Knight", theirRole: "Friend", note: "", quote: "" });
  assert.deepEqual([16, 18].map((chapter) => sides(chapter, 3, 4)), [["Knight", "Master"], ["Knight", "Friend"]]);
  // The same link, written again after its end
  turn(3, 4, ["Knight", "Friend"], from(17), null, 18);
  assert.deepEqual(sides(18, 3, 4), [null, null]);
});

test("conflicts: found by what each device had seen, never by a clock", (t) => {
  const { store, add, person, at, set, edit } = library(t);
  const ann = person("Ann");
  const bea = person("Bea");
  const reader = (row, options) => add("fact", { entity_id: ann, ...row }, { source: "reader", ...options });
  const first = add("fact", { entity_id: ann, field: "role", value: "A" }, { chapter: 3 });
  assert.deepEqual(at(16).conflicts(), []);
  set(ann, { traits: { role: "D" } }); // the website: A > D
  const b = reader({ field: "role", value: "B" }, { chapter: 3, replaced: [first] }); // the tablet: A > B > C
  const c = reader({ field: "role", value: "C" }, { chapter: 3, replaced: [b] });
  const mine = at(16).table("fact").find((row) => row.value === "D").id;
  assert.deepEqual(at(16).conflicts(), [{ entity: ann, field: "role", rows: [mine, c].sort() }]);
  // The choice is an edit like any other
  set(ann, { traits: { role: "C" } });
  set(ann, { traits: { role: "D" } });
  assert.deepEqual(at(16).conflicts(), []);

  // Both true: said of two places. The same said twice. What never changes, said of two places
  reader({ field: "occupation", value: "weaver" }, { chapter: 2 });
  set(bea, { occupation: "dyer" });
  add("fact", { entity_id: bea, field: "occupation", value: "dyer" }, { source: "reader", chapter: 16 });
  store.make((write) => write("fact", { entity_id: ann, field: "occupation", value: "dyer", known_story: "v1", known_chapter: 9, known_at: 0, source: "reader" }));
  assert.deepEqual(at(16).conflicts(), []);
  reader({ field: "birth_date", value: "1290" }, { chapter: 2 });
  store.make((write) => write("fact", { entity_id: ann, field: "birth_date", value: "1291", known_story: "v1", known_chapter: 9, known_at: 0, source: "reader" }));
  assert.deepEqual(at(16).conflicts().map(({ field }) => field), ["birth_date"]);
  assert.deepEqual(at(5).conflicts(), [], "not before both are known");

  // Two ties are two ties; two changes of one are a conflict
  const place = { known_story: "v1", known_chapter: 1, known_at: 0, source: "reader" };
  const tie = (word) => ({ kind: "tie", from_id: ann, to_id: bea, word_from: word });
  add("link", tie("friend"), { source: "reader" });
  store.make((write) => write("link", { ...tie("rival"), ...place }));
  assert.equal(at(16).conflicts().length, 1);
  const old = add("link", tie("aunt"));
  add("link", tie("great-aunt"), { source: "reader", replaced: [old] });
  store.make((write) => write("link", { ...tie("godmother"), ...place }, [old]));
  assert.deepEqual(at(16).conflicts().map(({ link, field }) => link || field), ["birth_date", "tie"]);

  // Deleted here, changed there without knowing
  edit({ kind: "delete", person: bea });
  assert.equal(at(16).conflicts().filter(({ deleted }) => deleted).length, 0);
  const late = add("fact", { entity_id: bea, field: "role", value: "Late" }, { source: "reader" });
  assert.deepEqual(at(16).conflicts().filter(({ deleted }) => deleted).map(({ entity, rows }) => [entity, rows]), [[bea, [late]]]);
});
