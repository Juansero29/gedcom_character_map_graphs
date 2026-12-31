"use strict";

// Run by hand: node --no-warnings scripts/compare-rows.js [data folder]
// Compares what the page shows today (family tree and sheets) with what the rows of the tablet say,
// for every chapter reached. Prints counts and ids only: never a name or a text of the book.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Store } = require("../model/store");
const { View } = require("../model/view");
const { treeAt } = require("../model/tree");
const { fold } = require("../model/text");

const data = path.resolve(process.argv[2] || path.join(__dirname, "..", "data"));
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const { series_slug: slug } = readJson(path.join(data, "live", "latest.json"));
const dir = path.join(data, "live", slug);
const state = readJson(path.join(dir, "state.json"));
if (state.restored || state.pending_edits) {
  console.log("Not now: an earlier version is shown, or edits wait for the tablet. The files say something the rows do not.");
  process.exit(1);
}
const files = path.join(dir, "current", String(state.files));
const ged = fs.readFileSync(path.join(files, `${slug}.ged`), "utf8");
const sidecar = readJson(path.join(files, `${slug}.xray.json`));

// A copy: the server keeps the file open
const copy = fs.mkdtempSync(path.join(os.tmpdir(), "xray-compare-"));
let tables;
try {
  fs.copyFileSync(path.join(data, "library.sqlite"), path.join(copy, "library.sqlite"));
  const store = new Store(path.join(copy, "library.sqlite"));
  tables = store.tables();
  store.close();
} finally {
  fs.rmSync(copy, { recursive: true, force: true });
}

// —— The files ——
const bare = (id) => String(id).replace(/@/g, "");
const records = ged.split(/\r?\n(?=0 )/).map((text) => text.split(/\r?\n/));
const pair = (a, b) => [a, b].sort().join("|");
const oldParents = new Set();
const oldUnions = new Set();
const oldTies = new Set();
const oldSiblings = [];
records.forEach((lines) => {
  const [, id, tag] = lines[0].match(/^0 (@[^@]+@) (\w+)/) || [];
  const all = (name) => lines.filter((line) => line.startsWith(`1 ${name} `)).map((line) => bare(line.slice(name.length + 3).trim()));
  if (tag === "INDI") all("ASSO").forEach((other) => oldTies.add(pair(bare(id), other)));
  if (tag !== "FAM") return;
  const parents = [...all("HUSB"), ...all("WIFE")];
  const children = all("CHIL");
  if (parents.length === 2) oldUnions.add(pair(...parents));
  if (!parents.length) oldSiblings.push(children.sort().join("|"));
  children.forEach((child) => parents.forEach((parent) => oldParents.add(`${child}>${parent}`)));
});
const people = new Map(Object.entries(sidecar.people).map(([id, person]) => [bare(id), person]));

// —— The rows ——
const numbers = new Map(tables.housekeeping.filter(({ key }) => key === "person").map(({ owner, value }) => [owner, bare(value)]));
const storyOf = new Map();
tables.book.filter((book) => book.series_id === slug).forEach((book) => {
  const story = tables.story.find(({ book_id: id }) => id === book.id);
  if (story) storyOf.set(Number(book.series_number), story.id);
});

/** The number of a person on the page, whichever of the joined entities carries it. */
function numberer(view) {
  const byTop = new Map();
  [...numbers].forEach(([entity, number]) => {
    const top = view.one(entity);
    if (!byTop.has(top) || entity === top) byTop.set(top, number);
  });
  return (id) => byTop.get(id) || `row ${id}`;
}

function compare(label, old, rows, samples) {
  const missing = [...old].filter((key) => !rows.has(key));
  const added = [...rows].filter((key) => !old.has(key));
  if (samples) samples.push(...missing.map((key) => `${label} only in the files: ${key}`), ...added.map((key) => `${label} only in the rows: ${key}`));
  return `${label} ${old.size}/${rows.size}${missing.length || added.length ? ` (-${missing.length} +${added.length})` : " ="}`;
}

const details = [];
const firstSeen = new Map(); // person -> the chapter where each side first shows them
const isBefore = (gate, book, chapter) => !gate?.book_index || gate.book_index < book || (gate.book_index === book && Number(gate.chapter_index ?? 0) <= chapter);
console.log("Each figure is files/rows. '=' the same ids, -n only in the files, +n only in the rows.");
sidecar.books.forEach(({ index, chapters }) =>
  chapters.forEach(({ chapter_index: chapter, narrative }) => {
    if (index > state.book_index || (index === state.book_index && chapter > state.chapter_index)) return;
    const isNow = index === state.book_index && chapter === state.chapter_index;
    const at = isNow && state.chapter_pct != null ? Number(state.chapter_pct) : 1;
    const view = new View(tables, { story: storyOf.get(index), chapter, at });
    const numberOf = numberer(view);
    const oldPeople = new Set([...people].filter(([, person]) => isBefore(person.visible_from, index, chapter)).map(([id]) => id));
    const known = view.entities("person").map(numberOf);
    const newPeople = new Set(known.filter((id) => !id.startsWith("row ")));
    const aside = known.length - newPeople.size; // people of the sheets who are not on the graph
    [...people.keys()].forEach((id) => {
      const seen = firstSeen.get(id) || firstSeen.set(id, {}).get(id);
      if (oldPeople.has(id)) seen.files ??= `${index}:${chapter}`;
      if (newPeople.has(id)) seen.rows ??= `${index}:${chapter}`;
    });
    const events = view.events().filter((row) => row.known_chapter === chapter);
    // An event told in one go has no moments of its own: it is one
    const parts = events.flatMap((row) => (view.partsOf(row.id).length ? view.partsOf(row.id) : [row]));
    const moments = parts.filter(({ note }) => note !== "journey");
    const journeys = parts.length - moments.length;
    const line = [
      `${index}:${chapter}`,
      compare("people", oldPeople, newPeople, isNow && details),
      `aside ${aside}`,
      `moments ${(narrative?.moments || []).length}/${moments.length}`,
      `journeys ${(narrative?.travels || []).length}/${journeys}`,
      `events ${events.length}`,
    ];
    if (isNow) {
      const { families, ties } = treeAt(view);
      const couples = families.filter(({ parents }) => parents.length === 2);
      line.push(
        compare("parents", oldParents, new Set(families.flatMap(({ parents, children }) => children.flatMap((child) => parents.map((parent) => `${numberOf(child)}>${numberOf(parent)}`)))), details),
        compare("couples", oldUnions, new Set(couples.map(({ parents }) => pair(...parents.map(numberOf)))), details),
        compare("siblings", new Set(oldSiblings), new Set(families.filter(({ parents }) => !parents.length).map(({ children }) => children.map(numberOf).sort().join("|"))), details),
        compare("ties", oldTies, new Set(ties.map(({ link }) => pair(numberOf(link.from_id), numberOf(link.to_id)))), details)
      );
      const places = new Set(view.entities("place").flatMap((id) => view.names(id).map(fold)));
      line.push(`places ${sidecar.places.length}/${view.entities("place").length}, of the files ${sidecar.places.filter(({ name }) => places.has(fold(name))).length} found`);
    }
    console.log(line.join(" · "));
  })
);
const moved = [...firstSeen].filter(([, seen]) => seen.files !== seen.rows);
console.log(`\n${moved.length} people do not appear in the same chapter`);
moved.forEach(([id, seen]) => console.log(`${id}: files ${seen.files}, rows ${seen.rows}`));
console.log(`\n${details.length} differences at the place reached`);
details.slice(0, 60).forEach((line) => console.log(line));
