"use strict";

// Run with: node --test tests/page-rows.test.js
// Step E on a real server: the page is made from the rows, and what it saves becomes rows.
// Everybody here is invented; temporary folder, another port.

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Store } = require("../model/store");
const GedPatch = require("../public/ged-patch.js");

const PORT = 3990;
const root = fs.mkdtempSync(path.join(os.tmpdir(), "xray-page-rows-test-"));
let server;

async function call(method, url, body) {
  const res = await fetch(`http://127.0.0.1:${PORT}${url}`, {
    method,
    headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, ...(await res.json()) };
}
const bundle = () => call("GET", "/api/live/bundle?series_slug=saga");
const state = async () => (await call("GET", "/api/live/state")).state;
const save = (...edits) => call("POST", "/api/live/edit", { series_slug: "saga", edits });
const record = (ged, id) => ged.split(/\n(?=0 )/).find((text) => text.startsWith(`0 ${id} `)) || "";
const turn = (more) => call("POST", "/api/live/sync", { series_slug: "saga", mode: "position", book_index: 1, chapter_index: 5, page: 50, ...more });

test.before(async () => {
  const store = new Store(path.join(root, "library.sqlite"));
  const insert = (table, row) => store.insert({ name: table, columns: Object.keys(row), rows: [Object.values(row)] });
  insert("series", { id: "saga", title: "The Saga" });
  insert("book", { id: "b1", title: "One", series_id: "saga", series_number: 1 });
  insert("story", { id: "s1", book_id: "b1", number: 1 });
  [1, 5, 9].forEach((number) => insert("chapter", { id: `c${number}`, story_id: "s1", number, title: `Chapter ${number}` }));
  let number = 0;
  const add = (table, row, chapter = 1) => {
    number += 1;
    const known = table === "entity" ? {} : { known_story: "s1", known_chapter: chapter, known_at: 0 };
    insert(table, { id: `tablet:${number}`, made_on: "tablet", number, made_at: 1, ...known, ...(["entity", "event_entity"].includes(table) ? {} : { source: "ai" }), ...row });
    return `tablet:${number}`;
  };
  const person = (text, id, chapter = 1) => {
    const entity = add("entity", { scope_kind: "series", scope_id: "saga" });
    add("name", { entity_id: entity, text, kind: "main" }, chapter);
    add("fact", { entity_id: entity, field: "kind", value: "person" }, chapter);
    insert("housekeeping", { owner: entity, key: "person", value: id });
    return entity;
  };
  const ann = person("Ann", "I0001");
  const bea = person("Bea", "I0002");
  const tom = person("Late Tom", "I0003", 9);
  add("name", { entity_id: ann, text: "Ann the Great", kind: "alias" });
  insert("housekeeping", { owner: ann, key: "names_met", value: JSON.stringify({ names: { "Ann the Great": ["s1", 9, 0] } }) });
  add("fact", { entity_id: ann, field: "role", value: "squire" }, 1);
  add("fact", { entity_id: ann, field: "role", value: "queen" }, 9);
  add("link", { kind: "tie", from_id: ann, to_id: bea, word_from: "rival" });
  add("fact", { entity_id: bea, field: "status", value: "alive" }, 1);
  add("fact", { entity_id: bea, field: "death_date", value: "1322" }, 1);
  add("fact", { entity_id: bea, field: "status", value: "dead" }, 9);
  add("event", { title: "Chapter 1", summary: "They meet." }, 1);
  add("event", { title: "Chapter 1", summary: "They part.", date: "1316-05-02" }, 1);
  // Chapter 5 is told by one event, known at its end; its moments come one by one
  const whole = add("event", { title: "Chapter 5", summary: "All of it.", span: "The whole of May", known_at: 1 }, 5);
  const moment = (title, at, who) => {
    const id = add("event", { part_of: whole, title, summary: `${title}.`, date: "1316-05-03", known_at: at, position: 1 }, 5);
    add("event_entity", { event_id: id, entity_id: who, role: "who", known_at: at }, 5);
  };
  moment("Dawn", 0, ann);
  moment("A stranger", 0.3, tom);
  moment("Dusk", 0.7, bea);
  insert("housekeeping", { owner: "c5", key: "named", value: JSON.stringify({ people: [ann, tom], places: [] }) });
  store.db.prepare("INSERT INTO device (id, received) VALUES ('tablet', ?)").run(number);
  store.close();
  server = spawn(process.execPath, ["server.js"], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, PORT: String(PORT), COMPANION_DATA_DIR: root, COMPANION_LIBRARY_DIR: path.join(root, "books"), COMPANION_TOKEN: "test-token", COMPANION_PAGE_FROM_ROWS: "1" },
    stdio: "ignore",
  });
  for (let i = 0; ; i += 1) {
    try {
      await call("GET", "/api/app/version");
      break;
    } catch (error) {
      if (i > 50) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  const ged = "0 HEAD\n0 @I0001@ INDI\n1 NAME Old Ann\n0 TRLR\n";
  await call("POST", "/api/live/sync", { series_slug: "saga", book_index: 1, chapter_index: 5, page: 50, chapter_pct: 0.5, mode: "snapshot", ged, sidecar: {} });
});

test.after(async () => {
  server.kill();
  await new Promise((resolve) => server.once("exit", resolve));
  fs.rmSync(root, { recursive: true, force: true });
});

test("the page shows the rows, and nothing the reader has not reached", async () => {
  const page = await bundle();
  assert.equal(page.revision, (await state()).revision);
  assert.match(record(page.ged, "@I0001@"), /1 NAME Ann\n[\s\S]*Rôle : squire/);
  assert.ok(!JSON.stringify(page).match(/Late Tom|I0003|queen|Chapter 9|DEAT|1322|the Great/));
  assert.deepEqual(page.sidecar.people.I0001.told.role, { book_index: 1, chapter_index: 1, chapter_pct: 0 });
  assert.deepEqual(page.sidecar.books[0].chapters[0].narrative.moments.map((moment) => moment.label), ["They meet.", "They part."]);
});

const chapterFive = async () => (await bundle()).sidecar.books[0].chapters.find((chapter) => chapter.chapter_index === 5);

test("the moments of the chapter being read come one by one, without who is not known yet", async () => {
  const labels = async () => (await chapterFive()).narrative.moments.map((moment) => moment.label);
  await turn({ chapter_pct: 0 });
  assert.deepEqual(await labels(), ["Dawn"]);
  await turn({ chapter_pct: 0.5 });
  const { narrative, named } = await chapterFive();
  assert.deepEqual([narrative.moments.map((moment) => moment.label), narrative.spanLabel, narrative.reached_only], [["Dawn"], "", true]);
  assert.deepEqual(named, ["@I0001@"]);
  await turn({ chapter_pct: 0.8 });
  assert.deepEqual(await labels(), ["Dawn", "Dusk"]);
  await turn({ chapter_pct: 0.96 });
  assert.equal((await chapterFive()).narrative.spanLabel, "The whole of May", "the last page ends the chapter");
  await turn({ chapter_pct: 0.5 });
});

test("a death shows when the story has told it, whatever its date says", () => {
  const { View } = require("../model/view");
  const shown = (said, at, more = []) => {
    const row = ([field, value, story, chapter, source = "ai"], i) => ({ id: `tablet:${i + 2}`, made_on: "tablet", number: i + 2, entity_id: "tablet:1", field, value, known_story: story, known_chapter: chapter, known_at: 0, source });
    const tables = {
      book: [1, 2].map((number) => ({ id: `b${number}`, title: "x", series_id: "saga", series_number: number })),
      story: ["s1", "s2"].map((id, i) => ({ id, book_id: `b${i + 1}`, number: 1 })),
      entity: [{ id: "tablet:1", scope_kind: "series", scope_id: "saga" }],
      name: [{ id: "tablet:900", made_on: "tablet", number: 900, entity_id: "tablet:1", text: "Karl", kind: "main", known_story: "s1", known_chapter: 1, known_at: 0, source: "ai" }],
      fact: [...said, ...more].map(row),
      // The story has come to the year of the death, and nobody has said it yet
      event: [{ id: "tablet:901", made_on: "tablet", number: 901, summary: "x", date: "1322", known_story: "s1", known_chapter: 1, known_at: 0, source: "ai" }],
    };
    return new View(tables, { story: at[0], chapter: at[1], at: 1 }).isToldDead("tablet:1");
  };
  const status = (value, story, chapter, source) => ["status", value, story, chapter, source];
  const dates = [["death_date", "1322", "s1", 1], ["death_place", "Port", "s1", 1]];
  assert.equal(shown([status("alive", "s1", 1)], ["s1", 3], dates), false);
  assert.equal(shown([], ["s1", 3], dates), false, "a date alone proves nothing");
  const told = [status("alive", "s1", 1), status("dead", "s1", 5)];
  assert.deepEqual([4, 5].map((chapter) => shown(told, ["s1", chapter], dates)), [false, true]);
  assert.equal(shown([...told, status("alive", "s1", 6)], ["s1", 6], dates), true, "one old sheet");
  assert.equal(shown([...told, status("alive", "s1", 6), status("alive", "s1", 7)], ["s1", 7], dates), false, "the person is back");
  assert.equal(shown([...told, status("alive", "s2", 1), status("alive", "s2", 2)], ["s2", 2], dates), true, "the next volume begins with old sheets");
  assert.equal(shown([...told, status("alive", "s2", 1)], ["s2", 1]), false, "perhaps a namesake of the volume before");
  assert.equal(shown([...told, status("alive", "s1", 6, "reader")], ["s1", 6], dates), false, "the reader says so");
  assert.equal(shown([status("alive", "s1", 1)], ["s1", 3], [["death_date", "1320", "s1", 2, "reader"]]), true);
});

test("the revision changes with what is shown, not with each page turned", async () => {
  const before = (await state()).revision;
  await turn({ chapter_pct: 0.6 });
  assert.equal((await state()).revision, before);
  await turn({ chapter_index: 9, chapter_pct: 0.1 });
  assert.notEqual((await state()).revision, before);
  assert.match((await bundle()).ged, /Late Tom/);
  assert.match(record((await bundle()).ged, "@I0002@"), /1 DEAT\n2 DATE 1322/);
  await turn({ chapter_pct: 0.5 });
  assert.equal((await state()).revision, before);
});

test("a save of the page becomes rows, once, and the tablet is told", async () => {
  const person = "@I0001@";
  const before = (await state()).revision;
  assert.equal((await save({ kind: "person", person, fields: { traits: { role: "knight" }, birth: { date: "ABT 1290", place: "Lyon" }, events: [{ type: "Wedding", date: "1310", place: "", note: "", quote: "", value: "" }] }, fromHere: true })).status, 200);
  assert.notEqual((await state()).revision, before);
  assert.match(record((await bundle()).ged, person), /2 DATE ABT 1290\n2 PLAC Lyon[\s\S]*Rôle : knight[\s\S]*2 TYPE Wedding/);
  assert.equal((await turn({ chapter_index: 1, chapter_pct: 0.5 })).rows_waiting, true);
  assert.match(record((await bundle()).ged, person), /Rôle : squire/, "true until the place of the change");
  await turn({ chapter_pct: 0.5 });
  await save({ kind: "person", person, fields: { events: [{ type: "Wedding", date: "1311", place: "", note: "", quote: "", value: "" }] } });
  assert.equal((record((await bundle()).ged, person).match(/2 TYPE Wedding/g) || []).length, 1);
  assert.ok(!fs.existsSync(path.join(root, "live", "saga", "saga.edits.json")), "never in the old list too");
});

test("a person made in one save, with a link; then the link is changed as the page does it", async () => {
  const made = await save(
    { kind: "person", person: "@I912345@", create: true, fields: { name: "Zoe", visibleFrom: { book_index: 1, chapter_index: 1 } } },
    { kind: "relation", action: "add", me: "@I912345@", other: "@I0002@", role: "parent" }
  );
  assert.equal(made.status, 200);
  const zoe = (await bundle()).ged.match(/0 (@I-site-[0-9a-f]+_\d+@) INDI\n1 NAME Zoe/)[1];
  const listed = async (id, other) => GedPatch.relations(GedPatch.parse((await bundle()).ged), id).filter((row) => row.otherId === other);
  assert.deepEqual((await listed(zoe, "@I0002@")).map((row) => row.role), ["parent"]);
  await save({ kind: "person", person: zoe, fields: { name: "Zoé" } });
  assert.match((await bundle()).ged, /1 NAME Zoé/);

  const [tie] = await listed("@I0001@", "@I0002@");
  const ends = { me: "@I0001@", other: "@I0002@", role: "other" };
  await save({ kind: "relation", action: "remove", ...ends, rela: tie.rela, otherRela: tie.otherRela }, { kind: "relation", action: "add", ...ends, myRole: "friend", theirRole: "patron", note: "", quote: "" });
  const now = await listed("@I0001@", "@I0002@");
  assert.deepEqual(now.map((row) => [row.myRole, row.theirRole]), [["friend", "patron"]]);
  await save({ kind: "relation", action: "remove", ...ends, rela: now[0].rela, otherRela: now[0].otherRela });
  assert.deepEqual(await listed("@I0001@", "@I0002@"), []);
});

test("a save that cannot be done whole is not done at all", async () => {
  const before = (await state()).revision;
  const answer = await save({ kind: "person", person: "@I0001@", fields: { name: "Half" } }, { kind: "relation", action: "add", me: "@I0001@", other: "@I0999@", role: "spouse" });
  assert.equal(answer.status, 409);
  assert.equal((await state()).revision, before);
});

test("an edit that waits in the old list goes to the tablet first: the page keeps the files", async () => {
  const list = path.join(root, "live", "saga", "saga.edits.json");
  fs.writeFileSync(list, JSON.stringify([{ id: 1, kind: "person", person: "@I0001@", fields: { name: "Queued" } }]));
  assert.match((await bundle()).ged, /Old Ann/);
  assert.equal((await state()).from_rows, undefined);
  fs.unlinkSync(list);
  assert.equal((await state()).from_rows, true);
});

test("the family tree can be taken away, up to a chapter reached", async () => {
  const get = async (query) => {
    const res = await fetch(`http://127.0.0.1:${PORT}/api/live/export.ged?token=test-token&series_slug=saga${query}`);
    return { status: res.status, name: res.headers.get("content-disposition"), text: await res.text() };
  };
  const first = await get("&book=1&chapter=1");
  assert.equal(first.status, 200);
  assert.match(first.name, /saga-1-1\.ged/);
  assert.match(first.text, /^0 HEAD\n[\s\S]*2 VERS 5\.5\.1[\s\S]*0 TRLR\n$/);
  assert.match((await get("")).name, /saga-1-5\.ged/);
  assert.equal((await get("&book=1&chapter=9")).status, 403);
  assert.equal((await fetch(`http://127.0.0.1:${PORT}/api/live/export.ged?series_slug=saga`)).status, 401);
  // Every family is named by its members too, as other programs need
  const { ged } = await bundle();
  (ged.match(/^1 (?:HUSB|WIFE|CHIL) @.+@$/gm) || []).forEach((line) => assert.match(record(ged, line.split(" ")[2]), /1 FAM[CS] @F\d+@/));
});

test("an earlier version can be looked at", async () => {
  const folder = path.join(root, "live", "saga", "history", "20260101T000000Z-r1");
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "saga.ged"), "0 HEAD\n0 @I0001@ INDI\n1 NAME Older Ann\n0 TRLR\n");
  fs.writeFileSync(path.join(folder, "saga.xray.json"), "{}");
  fs.writeFileSync(path.join(folder, "state.json"), JSON.stringify({ series_name: "The Saga", snapshot_book: 1, snapshot_chapter: 1 }));
  const { versions } = await call("GET", "/api/live/history?series_slug=saga");
  const version = await call("GET", `/api/live/history/version?series_slug=saga&id=${versions.at(-1).id}`);
  assert.match(version.ged, /Older Ann/);
  assert.deepEqual(version.state, { series_name: "The Saga", book_index: 1, chapter_index: 1 });
  assert.equal((await call("GET", "/api/live/history/version?series_slug=saga&id=../../companion")).status, 404);
});

test("one copy of the library a day, seven at most, and only when something was written", () => {
  const { backups } = require("../model/backups");
  const folder = path.join(root, "copies");
  const store = new Store(path.join(root, "copied.sqlite"));
  const copies = backups(folder);
  const day = (number) => new Date(Date.UTC(2027, 0, number, 9));
  const write = () => store.make((add) => add("entity", { scope_kind: "series", scope_id: "saga" }));
  const make = (number) => copies.makeDaily(store, () => ({ series_slug: "saga", book_index: 1, chapter_index: number }), day(number));
  write();
  assert.equal(make(1), "day-2027-01-01");
  write();
  assert.equal(make(1), null, "one a day");
  assert.equal(make(2), "day-2027-01-02");
  assert.equal(make(3), null, "nothing new");
  for (let number = 4; number <= 12; number += 1) {
    write();
    make(number);
  }
  assert.deepEqual(copies.list().map(({ chapter_index }) => chapter_index), [12, 11, 10, 9, 8, 7, 6]);
  assert.equal(fs.readdirSync(folder).length, 14);
  assert.equal(copies.open("day-2027-01-06").tables.entity.length, 5);
  assert.equal(copies.open("day-2027-01-02"), null);
  assert.equal(copies.open("../copied"), null);
  store.close();
});

test("a copy of the library is listed, and shows what it held", async () => {
  const { backups } = require("../model/backups");
  const store = new Store(path.join(root, "library.sqlite"));
  backups(path.join(root, "backups")).makeDaily(store, () => ({ series_slug: "saga", series_name: "The Saga", book_index: 1, chapter_index: 1, chapter_pct: 1, people: 2 }), new Date(Date.UTC(2099, 0, 1)));
  store.close();
  const [first] = (await call("GET", "/api/live/history?series_slug=saga")).versions;
  assert.deepEqual([first.id, first.chapter_index, first.people], ["day-2099-01-01", 1, 2]);
  const version = await call("GET", `/api/live/history/version?series_slug=saga&id=${first.id}`);
  assert.match(version.ged, /1 NAME Ann/);
  assert.ok(!JSON.stringify(version).includes("Late Tom"));
  assert.deepEqual(version.state, { series_name: "The Saga", book_index: 1, chapter_index: 1 });
});

test("the tablet is told to stop its files only once the rows say all they said", async () => {
  assert.equal((await call("GET", "/api/live/rows")).package, false);
  const { DatabaseSync } = require("node:sqlite");
  const { Store: Library } = require("../model/store");
  const bare = `${root}-bare`;
  fs.cpSync(root, bare, { recursive: true });
  const db = new DatabaseSync(path.join(bare, "library.sqlite"));
  db.exec("DELETE FROM housekeeping WHERE key = 'named'");
  db.close();
  new Library(path.join(bare, "library.sqlite")).close();
  const other = spawn(process.execPath, ["server.js"], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, PORT: "3991", COMPANION_DATA_DIR: bare, COMPANION_LIBRARY_DIR: path.join(root, "books"), COMPANION_TOKEN: "test-token", COMPANION_PAGE_FROM_ROWS: "1" },
    stdio: "ignore",
  });
  try {
    let answer = null;
    for (let i = 0; !answer && i < 50; i += 1) {
      answer = await fetch("http://127.0.0.1:3991/api/live/rows?token=test-token").then((res) => res.json()).catch(() => new Promise((resolve) => setTimeout(resolve, 100)));
    }
    assert.ok(answer.held.length);
    assert.equal("package" in answer, false);
  } finally {
    other.kill();
    await new Promise((resolve) => other.once("exit", resolve));
    fs.rmSync(bare, { recursive: true, force: true });
  }
});

test("without any file of the tablet, all of it still works", async () => {
  fs.rmSync(path.join(root, "live", "saga", "current"), { recursive: true });
  const turned = await turn({ chapter_pct: 0.8, page_people: ["@I0002@"] });
  assert.equal(turned.status, 200);
  assert.deepEqual(turned.state.read_people, { event: "1|5|2|1316-05-03|Dusk", ids: ["@I0002@"] });
  assert.equal((await save({ kind: "person", person: "@I0001@", fields: { occupation: "weaver" } })).status, 200);
  assert.match(record((await bundle()).ged, "@I0001@"), /1 OCCU weaver/);
  // A new chapter waits for the tablet, until its rows have come
  assert.equal((await turn({ chapter_index: 9, chapter_pct: 0 })).state.snapshot_pending, true);
  const { own, held } = await call("GET", "/api/live/rows");
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(path.join(root, "library.sqlite"), { readOnly: true });
  const names = ["series", "book", "story", "chapter", "reading", "kin_word", "housekeeping"];
  const current = Object.fromEntries(names.map((name) => {
    const columns = db.prepare(`SELECT name FROM pragma_table_info('${name}')`).all().map((one) => one.name);
    return [name, { columns, rows: db.prepare(`SELECT * FROM ${name}`).all().map((row) => columns.map((column) => row[column])) }];
  }));
  db.close();
  const { device, number } = held[0];
  const sent = await call("POST", "/api/live/rows", { format: 1, schema: 2, from: device, transfer: "t", part: 1, last: true, restart: [], after: { [device]: number }, upto: { [device]: number }, count: { [device]: 0 }, has: { [own]: 0 }, current, rows: {} });
  assert.equal(sent.status, 200, sent.error);
  assert.equal((await state()).snapshot_pending, false);
});
