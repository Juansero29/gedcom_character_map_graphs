// Run with: node --test tests/place-scope.test.js
// graph.js needs a browser, so the few functions that choose the places are taken out of it.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "../public/graph.js"), "utf8").replace(/\r\n/g, "\n");
const NAMES = [
  "sidecarList", "foldPlaceName", "hayHasNeedle", "hayWithoutNeedles", "needleCoveredByLonger", "narrativeScopeTexts",
  "sidecarChapterEntries", "readingScopeValue", "chapterEntryInReadingScope", "placesForReadingScope",
];
const code = NAMES.map((name) => {
  const start = source.indexOf(`\nfunction ${name}(`);
  assert.ok(start >= 0, `${name} is not in graph.js any more`);
  return source.slice(start, source.indexOf("\n}\n", start) + 3);
}).join("\n");
const placesForReadingScope = new Function(`${code}; return placesForReadingScope;`)();

const shown = (chapter, scope = "chapter") => {
  const sidecar = {
    places: ["Northmarch", "Eastford", "Saltmere", "Highkeep", "Farhaven"].map((name) => ({ name, lat: 1, lon: 1, source_book: 1 })),
    books: [{ index: 1, chapters: [{ chapter_index: 1, narrative: { location: "Farhaven" } }, { chapter_index: 2, ...chapter }] }],
  };
  return placesForReadingScope(sidecar, 1, 2, scope).map((place) => place.name);
};

test("a place that is only the start or the end of a journey is shown", () => {
  assert.deepEqual(shown({ narrative: { location: "Eastford", travels: [{ from: "Northmarch", to: "Eastford" }] } }), ["Northmarch", "Eastford"]);
  assert.deepEqual(shown({ narrative: { travels: { 1: { from_place: "Saltmere", to_place: "Highkeep" } } } }), ["Saltmere", "Highkeep"]);
  assert.deepEqual(shown({ narrative: { travels: [{ summary: "They ride past Saltmere." }] } }), ["Saltmere"]);
});

test("places that the chapter's text names are shown, by their exact name", () => {
  assert.deepEqual(shown({ named_places: ["Highkeep", "Unknown"], narrative: { location: "Eastford" } }), ["Eastford", "Highkeep"]);
  assert.deepEqual(shown({ named_places: ["High"], narrative: null }), []);
});

test("other chapters add nothing to the view of one chapter", () => {
  assert.ok(!shown({ narrative: { location: "Eastford" } }).includes("Farhaven"));
});

test("lists that the tablet wrote as {} are lists once received", () => {
  const start = source.indexOf("\nfunction normalizeSidecarPayload(");
  const receive = new Function(`${code}; ${source.slice(start, source.indexOf("\n}\n", start) + 3)}; return normalizeSidecarPayload;`)();
  const moment = { label: "Arrival", characters: {} };
  const sidecar = receive({
    places: { 1: { name: "Eastford", lat: 1, lon: 1, source_book: 1, aliases: {} }, 2: { name: "Saltmere", aliases: { 1: "The Mere" } }, 3: { name: "Highkeep" } },
    people: { I1: { name: "Ann", aliases: {}, quotes: {}, events: {} } },
    books: { 1: { index: 1, chapters: { 1: { chapter_index: 2, narrative: { moments: { 1: moment } } } } } },
  });
  assert.deepEqual(sidecar.places.map((place) => place.aliases), [[], ["The Mere"], []]);
  assert.deepEqual([sidecar.people.I1.aliases, sidecar.people.I1.quotes, sidecar.people.I1.events], [[], [], []]);
  assert.deepEqual(sidecar.books[0].chapters[0].narrative.moments[0].characters, []);
});
