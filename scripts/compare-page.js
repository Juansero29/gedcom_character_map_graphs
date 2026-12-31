"use strict";

// Run by hand: node --no-warnings scripts/compare-page.js [data folder] [details]
// What the page draws today, from the files of the tablet, against what it would draw from the rows.
// Prints counts, and ids with "details": never a name or a text of the book.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Store } = require("../model/store");
const { View } = require("../model/view");
const { pageOf } = require("../model/page");

const data = path.resolve(process.argv[2] || path.join(__dirname, "..", "data"));
const isDetailed = process.argv.includes("details");
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const { series_slug: slug } = readJson(path.join(data, "live", "latest.json"));
const dir = path.join(data, "live", slug);
const state = readJson(path.join(dir, "state.json"));
const files = path.join(dir, "current", String(state.files), slug);

// The few functions of graph.js that read the files, which need no browser
const source = fs.readFileSync(path.join(__dirname, "../public/graph.js"), "utf8").replace(/\r\n/g, "\n");
const NAMES = ["parseGedcom", "sidecarList", "normalizeSidecarPayload", "sidecarPersonForNode", "applySidecarToParsed", "bareGedcomId", "barePersonId", "noteHasLabel", "appendNoteLine", "linkEnds", "chapterPairKey"];
const code = NAMES.map((name) => {
  const start = source.indexOf(`\nfunction ${name}(`);
  if (start < 0) throw new Error(`${name} is not in graph.js any more`);
  return source.slice(start, source.indexOf("\n}\n", start) + 3);
}).join("\n");
const read = new Function(`${code}; return (ged, sidecar) => applySidecarToParsed(parseGedcom(ged), normalizeSidecarPayload(sidecar));`)();

const sidecar = readJson(`${files}.xray.json`);
const today = read(fs.readFileSync(`${files}.ged`, "utf8"), sidecar);

const copy = fs.mkdtempSync(path.join(os.tmpdir(), "xray-page-"));
let tables;
try {
  fs.copyFileSync(path.join(data, "library.sqlite"), path.join(copy, "library.sqlite"));
  const store = new Store(path.join(copy, "library.sqlite"));
  tables = store.tables();
  store.close();
} finally {
  fs.rmSync(copy, { recursive: true, force: true });
}
const book = tables.book.find((one) => one.series_id === slug && Number(one.series_number) === state.book_index);
const story = tables.story.find((one) => one.book_id === book.id);
const place = { story: story.id, chapter: state.chapter_index, at: 1 };
const started = Date.now();
const made = pageOf(new View(tables, place));
const drawn = read(made.ged, made.sidecar);
console.log(`made in ${Date.now() - started} ms, ${Math.round(JSON.stringify(made).length / 1024)} KB; files ${Math.round((fs.statSync(`${files}.ged`).size + fs.statSync(`${files}.xray.json`).size) / 1024)} KB`);

const plain = (value) => (Array.isArray(value) ? value.map(plain).filter(Boolean).sort().join(" ¦ ") : value && typeof value === "object" ? JSON.stringify(value) : String(value ?? "").replace(/\s+/g, " ").trim());
const report = (title, old, now, fields) => {
  const missing = [...old.keys()].filter((key) => !now.has(key));
  const added = [...now.keys()].filter((key) => !old.has(key));
  console.log(`\n${title}: ${old.size} in the files, ${now.size} from the rows, -${missing.length} +${added.length}`);
  if (isDetailed) console.log("  only files:", missing.slice(0, 12).join(", "), "\n  only rows:", added.slice(0, 12).join(", "));
  fields.forEach(([name, get]) => {
    const kinds = { same: 0, differ: [], "only files": [], "only rows": [] };
    old.forEach((one, key) => {
      if (!now.has(key)) return;
      const [a, b] = [plain(get(one)), plain(get(now.get(key)))];
      if (a === b) kinds.same += 1;
      else kinds[a && b ? "differ" : a ? "only files" : "only rows"].push(key);
    });
    const parts = Object.entries(kinds).filter(([, value]) => value === kinds.same || value.length).map(([kind, value]) => `${kind} ${value.length ?? value}`);
    console.log(`  ${name}: ${parts.join(", ")}`);
    if (isDetailed) ["differ", "only files", "only rows"].forEach((kind) => kinds[kind].length && console.log(`    ${kind}: ${kinds[kind].slice(0, 10).join(", ")}`));
  });
};

const byId = (list) => new Map(list.map((one) => [one.id, one]));
report("People", byId(today.nodes), byId(drawn.nodes), [
  ["name", (n) => n.name], ["other names", (n) => n.nicknames], ["sex", (n) => n.sex],
  ["birth date", (n) => n.birth?.date], ["birth place", (n) => n.birth?.place],
  ["dead", (n) => Boolean(n.death?.status) || ""], ["death date", (n) => n.death?.date], ["death place", (n) => n.death?.place],
  ["occupation", (n) => n.occupation], ["quotes", (n) => n.quotes], ["first mention", (n) => n.firstMentions],
  ["life events", (n) => n.events.map((e) => [e.type, e.date, e.place].join("/"))],
  ["first seen", (n) => n.visibleFrom && `${n.visibleFrom.book_index}:${n.visibleFrom.chapter_index}`],
  ...["Traits physiques", "Traits mentaux", "Rôle", "Opinions", "Actions décisives", "Âge", "Status"].map((label) => [label, (n) => n.notes.join("\n").split("\n").find((line) => line.startsWith(label))]),
  ["description", (n) => n.notes.join("\n").split("\n").filter((line) => !/^(Traits|Rôle|Opinions|Actions|Âge|Status)[^:]*:/.test(line)).join(" ")],
]);
const keyed = (links) => {
  const map = new Map();
  links.forEach((link) => {
    const ends = link.relation === "Spouse" || link.relation === "Sibling" ? [link.source, link.target].sort() : [link.source, link.target];
    const key = [link.type === "association" ? "tie" : link.relation, ...ends].join(" ").replace(/@/g, "");
    if (!map.has(key)) map.set(key, link);
  });
  return map;
};
report("Links", keyed(today.links), keyed(drawn.links), [
  ["word", (l) => l.relation], ["from", (l) => l.from], ["to", (l) => l.to], ["label", (l) => l.label], ["why", (l) => l.notes], ["quote", (l) => l.citations], ["uniting word", (l) => l.pairLabel],
]);
const places = (list) => new Map(list.map((one) => [one.name, one]));
report("Places", places(sidecar.places), places(made.sidecar.places), [
  ["position", (p) => `${Number(p.lat).toFixed(4)},${Number(p.lon).toFixed(4)}`], ["accuracy", (p) => p.geo_accuracy_km], ["article", (p) => p.wikipedia_url],
  ["description", (p) => p.description], ["other names", (p) => p.aliases], ["volume", (p) => p.source_book],
].map(([name, get]) => [name, get]));
const chapters = (books) => new Map(books.flatMap((one) => one.chapters.map((chapter) => [`${one.index}:${chapter.chapter_index}`, chapter])));
const moments = (chapter) => Object.values(chapter.narrative.moments);
const old = chapters(sidecar.books);
const now = chapters(made.sidecar.books);
report("Chapters", old, now, [
  ["title", (c) => c.title], ["start", (c) => c.narrative.start], ["end", (c) => c.narrative.end], ["span", (c) => c.narrative.spanLabel],
  ["location", (c) => c.narrative.location], ["note", (c) => c.narrative.note], ["quote", (c) => c.narrative.sourceQuote], ["journeys", (c) => Object.values(c.narrative.travels).map((t) => [t.from, t.to].join(">"))],
]);
const said = (moment) => plain(`${moment.label} ${moment.summary}`);
let kept = 0;
let lost = 0;
let more = 0;
const lostIn = [];
old.forEach((chapter, key) => {
  const texts = moments(now.get(key) || { narrative: { moments: [] } }).map(said);
  const found = moments(chapter).filter((moment) => texts.some((text) => text.includes(plain(moment.summary)) || text.includes(plain(moment.label))));
  kept += found.length;
  lost += moments(chapter).length - found.length;
  if (found.length < moments(chapter).length) lostIn.push(key);
  more += Math.max(0, texts.length - found.length);
});
console.log(`\nEvents of the timelines: ${kept} of today's are there, ${lost} are not${lost ? ` (${lostIn.slice(0, 15).join(", ")})` : ""}, ${more} are new`);
