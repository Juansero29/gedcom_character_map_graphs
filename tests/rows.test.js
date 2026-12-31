"use strict";

// Run with: node --test tests/rows.test.js
// The rows of the tablet's library: taken whole or not at all, and never shown to a page.
// Temporary folders and a server on another port: your data is never touched.

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { Store } = require("../model/store");
const { View } = require("../model/view");
const schema = require("../model/store-schema.json");
const { cases } = require("./model-cases.json");

const PORT = 3989;
const root = fs.mkdtempSync(path.join(os.tmpdir(), "xray-rows-test-"));
const tableOf = new Map(schema.tables.map((table) => [table.name, table]));
const isKept = (table, column) => !(table === "name" && column === "key");
const columnsOf = (table) => tableOf.get(table).columns.map(({ name }) => name).filter((column) => isKept(table, column));
const packed = (table, rows) => ({ columns: columnsOf(table), rows: rows.map((row) => columnsOf(table).map((column) => row[column] ?? null)) });
const ADDED = schema.tables.filter(({ rows }) => rows === "added").map(({ name }) => name);
const CURRENT = schema.tables.filter(({ rows, name }) => rows === "current" && name !== "device").map(({ name }) => name);

/** A library as the tablet sends it, cut in parts of `size` rows. */
function transfer(tables, { size = 1000, from = "tablet", after = 0, restart = [], id = `t-${Math.random()}` } = {}) {
  const all = ADDED.flatMap((table) => (tables[table] || []).filter((row) => row.number > after).map((row) => [table, row]));
  const upto = Math.max(after, ...ADDED.flatMap((table) => (tables[table] || []).map((row) => row.number)));
  const cuts = [];
  for (let i = 0; i === 0 || i < all.length; i += size) cuts.push(all.slice(i, i + size));
  return cuts.map((cut, i) => ({
    format: 1, schema: schema.version, from, transfer: id, part: i + 1, last: i === cuts.length - 1, restart,
    after: { [from]: after }, upto: { [from]: upto }, count: { [from]: all.length },
    ...(i === 0 && { current: Object.fromEntries(CURRENT.map((table) => [table, packed(table, tables[table] || [])])) }),
    rows: Object.fromEntries(
      [...new Set(cut.map(([table]) => table))].map((table) => [table, packed(table, cut.filter(([name]) => name === table).map(([, row]) => row))])
    ),
  }));
}

const small = () => ({
  book: [{ id: "b1", title: "One" }],
  story: [{ id: "s1", book_id: "b1", number: 1 }],
  entity: [{ id: "tablet:1", made_on: "tablet", number: 1, made_at: 100, scope_kind: "story", scope_id: "s1" }],
  name: [
    { id: "tablet:2", made_on: "tablet", number: 2, made_at: 100, entity_id: "tablet:1", text: "Ann", kind: "main", known_story: "s1", known_chapter: 1, known_at: 0.25, source: "ai" },
  ],
  replaces: [{ id: "tablet:3", made_on: "tablet", number: 3, made_at: 101, new_id: "tablet:2", old_id: "tablet:9" }],
});
const fact = (number, made_at = 200) => ({
  id: `tablet:${number}`, made_on: "tablet", number, made_at, entity_id: "tablet:1", field: "role", value: "12", known_story: "s1", known_chapter: 1, known_at: 0, source: "ai",
});

let files = 0;
function open(t, file = path.join(root, `library-${(files += 1)}.sqlite`)) {
  const store = new Store(file);
  t.after(() => store.db.isOpen && store.close());
  store.file = file;
  return store;
}
const send = (store, parts) => parts.map((part) => store.receive(JSON.parse(JSON.stringify(part)))).at(-1);
const refused = (code) => (error) => error.code === code;
/** Everything held, to compare before and after. */
const everything = (store) => JSON.stringify([store.held(), store.tables()]);
const plain = (tables, table) =>
  (tables[table] || []).map((row) => Object.fromEntries(columnsOf(table).filter((column) => row[column] != null).map((column) => [column, row[column]])))
    .sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));

test("every row of the shared cases comes back as it was, in small parts", (t) => {
  cases.forEach(({ name, rows, questions }) => {
    const devices = [...new Set(ADDED.flatMap((table) => (rows[table] || []).map((row) => row.made_on)))];
    const store = open(t);
    const parts = transfer(rows, { size: 7, from: devices[0] });
    ["after", "upto", "count"].forEach((field) =>
      parts.forEach((part) => {
        part[field] = Object.fromEntries(devices.map((device) => {
          const numbers = ADDED.flatMap((table) => (rows[table] || []).filter((row) => row.made_on === device).map((row) => row.number));
          return [device, { after: 0, upto: Math.max(...numbers), count: numbers.length }[field]];
        }));
      })
    );
    send(store, parts);
    const back = store.tables();
    [...CURRENT, ...ADDED].forEach((table) => assert.deepEqual(plain(back, table), plain(rows, table), `${name}: ${table}`));
    const { at } = questions[0];
    assert.deepEqual(new View(back, at).entities(), new View(rows, at).entities());
  });
});

test("then only what is new is sent, and the present state is replaced", (t) => {
  const store = open(t);
  assert.deepEqual(store.answer(), { format: 1, schema: schema.version, own: store.own, held: [] });
  assert.match(store.own, /^site-[0-9a-f]{12}$/);
  assert.deepEqual(send(store, transfer(small())).held, [{ device: "tablet", number: 3, made_at: 101 }]);
  const later = { ...small(), book: [{ id: "b1", title: "New title" }], fact: [fact(4)] };
  assert.deepEqual(send(store, transfer(later, { after: 3 })).held, [{ device: "tablet", number: 4, made_at: 200 }]);
  assert.equal(store.tables().book[0].title, "New title");
  assert.strictEqual(store.tables().fact[0].value, "12");
  // No new row at all
  send(store, transfer({ ...later, book: [{ id: "b1", title: "Again" }] }, { after: 4 }));
  assert.equal(store.tables().book[0].title, "Again");
  assert.equal(store.tables().fact.length, 1);
});

test("nothing is written before the last part, nor when a part is missing", (t) => {
  const store = open(t);
  const parts = transfer({ ...small(), fact: [fact(4), fact(5)] }, { size: 1 });
  const empty = everything(store);
  parts.slice(0, -1).forEach((part) => store.receive(part));
  assert.equal(everything(store), empty);
  store.receive(parts[0]);
  assert.throws(() => store.receive(parts[2]), refused("missing_part"));
  assert.throws(() => store.receive(parts[1]), refused("missing_part"), "a broken transfer starts again from its first part");
  // Another transfer takes the place of one left unfinished
  store.receive(parts[0]);
  send(store, transfer(small()));
  assert.throws(() => store.receive(parts[1]), refused("missing_part"));
});

test("a transfer that is wrong leaves everything as it was", (t) => {
  const store = open(t);
  send(store, transfer(small()));
  const before = everything(store);
  const wrong = (code, change, tables = { ...small(), fact: [fact(4), fact(5)] }, options = { after: 3 }) => {
    const parts = transfer(tables, options);
    change(parts[0]);
    assert.throws(() => send(store, parts), refused(code), code);
    assert.equal(everything(store), before, code);
  };
  wrong("incomplete", (part) => (part.count.tablet = 3));
  wrong("incomplete", (part) => part.rows.fact.rows.pop());
  wrong("not_what_is_held", (part) => (part.after.tablet = 2));
  const ofPhone = { after: { phone: 0 }, upto: { phone: 0 }, count: { phone: 0 }, rows: {} };
  wrong("other_device", (part) => Object.assign(part, { from: "phone" }, ofPhone));
  wrong("other_device", (part) => Object.assign(part, { from: "phone", restart: ["tablet"] }, ofPhone));
  wrong("other_version", (part) => (part.schema += 1));
  wrong("unknown_table", (part) => (part.rows["fact; DROP TABLE name"] = part.rows.fact));
  wrong("unknown_table", (part) => (part.rows.device = { columns: ["id"], rows: [] }));
  wrong("unknown_column", (part) => (part.rows.fact.columns[0] = "id\" --"));
  wrong("bad_form", (part) => part.rows.fact.rows[0].pop());
  wrong("bad_form", (part) => (part.rows.fact.rows[0][0] = { a: 1 }));
  wrong("bad_form", (part) => delete part.current);
  wrong("bad_rows", (part) => (part.rows.fact.rows[1] = part.rows.fact.rows[0])); // twice the same id
  wrong("bad_rows", () => {}, { ...small(), fact: [{ ...fact(4), known_at: 7 }] }); // a rule of the table
  wrong("bad_rows", () => {}, { ...small(), fact: [{ ...fact(4), known_story: null }] }); // no place: a spoiler
  wrong("bad_rows", () => {}, { ...small(), fact: [{ ...fact(4), id: "tablet:40" }] });
});

test("an older copy put back on the tablet takes the place of what is held", (t) => {
  const store = open(t);
  send(store, transfer({ ...small(), fact: [fact(4), fact(5)] }));
  send(store, transfer({ ...small(), fact: [fact(4, 999)] }, { restart: ["tablet"] }));
  assert.deepEqual(store.held(), [{ device: "tablet", number: 4, made_at: 999 }]);
  assert.equal(store.tables().fact.length, 1);
});

test("the same library under a new name is accepted, whether its copy is recent or old", (t) => {
  const renamed = (tables, change) => {
    const [part] = transfer(tables, change.options);
    part.from = "tablet-2";
    ["after", "upto", "count"].forEach((field) => (part[field]["tablet-2"] = field === "after" ? 0 : 1));
    part.rows.fact = packed("fact", [...(tables.fact || []).filter((row) => row.number > part.after.tablet), { ...fact(1), id: "tablet-2:1", made_on: "tablet-2" }]);
    return [part];
  };
  // The copy holds all that was sent; or it is older, and its device has to start again
  [{ options: { after: 5 }, fact: [fact(4), fact(5)] }, { options: { restart: ["tablet"] }, fact: [fact(4)] }].forEach((change) => {
    const store = open(t);
    send(store, transfer({ ...small(), fact: [fact(4), fact(5)] }));
    send(store, renamed({ ...small(), fact: change.fact }, change));
    assert.deepEqual(store.held().map(({ device, number }) => [device, number]), [["tablet", change.fact.length + 3], ["tablet-2", 1]]);
    assert.equal(store.tables().fact.length, change.fact.length + 1);
    // From now on it is the one that sends; a library that holds nothing of it is still refused
    const before = everything(store);
    const [other] = transfer(small());
    Object.assign(other, { from: "phone", restart: ["tablet", "tablet-2"], after: { phone: 0 }, upto: { phone: 0 }, count: { phone: 0 }, rows: {} });
    assert.throws(() => store.receive(other), refused("other_device"));
    assert.equal(everything(store), before);
  });
});

test("the file is read again after a restart, and set aside when the tables have changed", (t) => {
  const store = open(t);
  send(store, transfer(small()));
  const before = everything(store);
  store.close();
  const again = open(t, store.file);
  assert.equal(everything(again), before);
  again.db.exec("PRAGMA user_version = 1");
  again.close();
  assert.deepEqual(open(t, store.file).held(), []);
  assert.ok(fs.existsSync(`${store.file}.version-1`));
});

// —— The way back: rows made on the website ——

const known = { known_story: "s1", known_chapter: 1, known_at: 0, source: "reader" };
const role = (value) => ({ entity_id: "tablet:1", field: "role", value, ...known });

/** What the plugin does, in short: it takes the news first, then gives its own rows. */
class Tablet {
  constructor(tables = small(), name = "tablet") {
    this.name = name;
    this.rows = new Map(ADDED.flatMap((table) => (tables[table] || []).map((row) => [row.id, { table, row }])));
    this.current = Object.fromEntries(CURRENT.map((table) => [table, packed(table, tables[table] || [])]));
  }
  held() {
    const last = new Map();
    this.rows.forEach(({ row }) => (last.get(row.made_on)?.number || 0) < row.number && last.set(row.made_on, row));
    return [...last].map(([device, { number, made_at }]) => ({ device, number, made_at }));
  }
  add(table, row, replaced = []) {
    const number = (this.held().find(({ device }) => device === this.name)?.number || 0) + 1;
    const id = `${this.name}:${number}`;
    this.rows.set(id, { table, row: { ...row, id, made_on: this.name, number, made_at: 7 } });
    replaced.forEach((old) => this.add("replaces", { new_id: id, old_id: old }));
    return id;
  }
  take(store) {
    const news = JSON.parse(JSON.stringify(store.news({ format: 1, schema: schema.version, from: this.name, held: this.held() })));
    Object.entries(news.rows).forEach(([table, { columns, rows }]) =>
      rows.forEach((values) => {
        const row = Object.fromEntries(columns.map((column, i) => [column, values[i]]));
        if (!this.rows.has(row.id)) this.rows.set(row.id, { table, row });
      })
    );
    return news;
  }
  parts(store, size = 1000) {
    const { own, held } = store.answer();
    const mine = this.held().filter(({ device }) => device !== own);
    const there = new Map(held.map((one) => [one.device, one]));
    const isOther = ({ device, number }) => number > 0 && this.rows.get(`${device}:${number}`)?.row.made_at !== there.get(device)?.made_at;
    const restart = mine.filter(({ device }) => there.has(device) && isOther(there.get(device))).map(({ device }) => device);
    const after = Object.fromEntries(mine.map(({ device }) => [device, restart.includes(device) ? 0 : there.get(device)?.number || 0]));
    const news = [...this.rows.values()].filter(({ row }) => row.made_on !== own && row.number > after[row.made_on]);
    const cuts = [];
    for (let i = 0; i === 0 || i < news.length; i += size) cuts.push(news.slice(i, i + size));
    const id = `t-${Math.random()}`;
    return cuts.map((cut, i) => ({
      format: 1, schema: schema.version, from: this.name, transfer: id, part: i + 1, last: i === cuts.length - 1, restart, after,
      upto: Object.fromEntries(mine.map(({ device, number }) => [device, number])),
      count: Object.fromEntries(mine.map(({ device }) => [device, news.filter(({ row }) => row.made_on === device).length])),
      ...(i === 0 && { current: this.current, has: { [own]: this.held().find(({ device }) => device === own)?.number || 0 } }),
      rows: Object.fromEntries([...new Set(cut.map(({ table }) => table))].map((table) => [table, packed(table, cut.filter((one) => one.table === table).map(({ row }) => row))])),
    }));
  }
  give(store, size) {
    return send(store, this.parts(store, size));
  }
  tables() {
    return Object.fromEntries(ADDED.map((table) => [table, [...this.rows.values()].filter((one) => one.table === table).map(({ row }) => row)]));
  }
}
const sameRows = (store, tablet) => ADDED.forEach((table) => assert.deepEqual(plain(store.tables(), table), plain(tablet.tables(), table), table));

test("a row made on the website reaches the tablet once, with what it replaces", (t) => {
  const store = open(t);
  const tablet = new Tablet();
  tablet.give(store);
  assert.equal(store.isWaited, false);
  const old = tablet.add("fact", role("banker"));
  tablet.give(store);
  const made = store.make((add) => add("fact", role("notary"), [old]));
  assert.equal(made, `${store.own}:1`);
  assert.equal(store.isWaited, true);
  assert.deepEqual(store.held().map(({ device }) => device), ["tablet"], "its own rows are not among those it asks for");

  assert.deepEqual(tablet.take(store).count, { [store.own]: 2 });
  // The answer was lost: the same is given again, and nothing is doubled
  assert.equal(store.isWaited, true);
  assert.deepEqual(tablet.take(store).count, {});
  assert.equal(tablet.rows.get(made).row.value, "notary");
  tablet.give(store);
  assert.equal(store.isWaited, false);
  sameRows(store, tablet);
  const place = { story: "s1", chapter: 1, at: 1 };
  assert.equal(new View(store.tables(), place).valueOf("tablet:1", "role"), "notary");
  assert.equal(new View({ ...store.tables(), ...tablet.tables() }, place).valueOf("tablet:1", "role"), "notary");
});

test("a row made while the tablet sends is neither lost nor dropped", (t) => {
  const store = open(t);
  const tablet = new Tablet();
  tablet.give(store);
  store.make((add) => add("fact", role("one")));
  tablet.take(store);
  const parts = tablet.parts(store, 1);
  store.make((add) => add("fact", role("two")));
  send(store, parts);
  assert.equal(store.isWaited, true);
  tablet.take(store);
  tablet.give(store);
  sameRows(store, tablet);
});

test("a change of the website that breaks a rule writes nothing", (t) => {
  const store = open(t);
  new Tablet().give(store);
  const before = everything(store);
  assert.throws(() => store.make((add) => [add("fact", role("fine")), add("fact", { ...role("bad"), known_at: 3 })]), refused("bad_rows"));
  assert.throws(() => store.make((add) => add("book", { id: "b9", title: "x" })), refused("unknown_table"));
  assert.throws(() => store.make((add) => add("fact", { ...role("x"), other: 1 })), refused("unknown_column"));
  assert.equal(everything(store), before);
  assert.equal(store.make((add) => add("fact", role("first"))), `${store.own}:1`, "no number is lost");
});

test("the tablet cannot write, drop or send back the rows of the website", (t) => {
  const store = open(t);
  const tablet = new Tablet();
  tablet.give(store);
  store.make((add) => add("fact", role("mine")));
  tablet.take(store);
  const before = everything(store);
  const own = store.own;
  [
    (part) => part.restart.push(own),
    (part) => Object.assign(part, { from: own }),
    (part) => ["after", "upto", "count"].forEach((field) => (part[field][own] = 0)),
  ].forEach((change) => {
    const [part] = tablet.parts(store);
    change(part);
    assert.throws(() => store.receive(part), refused("own_rows"));
  });
  const [part] = tablet.parts(store);
  part.rows = { fact: packed("fact", [{ ...role("forged"), id: `${own}:2`, made_on: own, number: 2, made_at: 1 }]) };
  assert.throws(() => store.receive(part), refused("bad_rows"));
  assert.throws(() => store.news({ format: 1, schema: schema.version, from: "phone", held: [] }), refused("other_device"));
  assert.equal(everything(store), before);
});

test("an older copy of the website's file put back gets its rows from the tablet, under a new name", (t) => {
  const store = open(t);
  const tablet = new Tablet();
  tablet.give(store);
  store.make((add) => add("fact", role("one")));
  store.close();
  const copy = `${store.file}.copy`;
  fs.copyFileSync(store.file, copy);
  const recent = open(t, store.file);
  recent.make((add) => add("fact", role("two")));
  tablet.take(recent);
  const back = open(t, copy);
  const [oldName, newerRows] = [back.own, tablet.rows.size];
  assert.deepEqual(tablet.take(back).rows, {});
  assert.notEqual(back.own, oldName);
  tablet.give(back);
  assert.equal(tablet.rows.size, newerRows);
  sameRows(back, tablet);
  assert.equal(back.make((add) => add("fact", role("three"))), `${back.own}:1`);
  tablet.take(back);
  sameRows(back, tablet);
});

test("an older copy put back, then an edit before the tablet comes: nothing is lost and nothing blocks", (t) => {
  const store = open(t);
  const tablet = new Tablet();
  tablet.give(store);
  store.make((add) => add("fact", role("one")));
  store.close();
  const copy = fs.readFileSync(store.file);
  const recent = open(t, store.file);
  const oldName = recent.own;
  recent.make((add) => add("fact", role("two")));
  tablet.take(recent);
  recent.close();
  fs.writeFileSync(store.file, copy);

  const back = open(t, store.file);
  assert.notEqual(back.own, oldName, "noticed when it is opened");
  assert.equal(back.make((add) => add("fact", role("three"))), `${back.own}:1`);
  tablet.take(back);
  tablet.give(back);
  sameRows(back, tablet);
  assert.deepEqual(plain(back.tables(), "fact").map((row) => row.value).sort(), ["one", "three", "two"]);
  const { own } = back;
  back.close();
  assert.equal(open(t, store.file).own, own, "and only once");
});

test("a library whose note is missing or damaged keeps its name", (t) => {
  const store = open(t);
  store.make((add) => add("entity", { scope_kind: "library", scope_id: "" }));
  const own = store.own;
  store.close();
  ["", "{"].forEach((damaged) => {
    fs.writeFileSync(`${store.file}.last`, damaged);
    const again = open(t, store.file);
    assert.equal(again.own, own);
    again.close();
  });
  fs.unlinkSync(`${store.file}.last`);
  assert.equal(open(t, store.file).own, own);
});

test("the same number for two different rows of the website is said, and nothing is touched", (t) => {
  const store = open(t);
  const tablet = new Tablet();
  tablet.give(store);
  store.make((add) => add("fact", role("one")));
  tablet.take(store);
  tablet.rows.get(`${store.own}:1`).row.made_at = 5;
  const before = everything(store);
  assert.throws(() => tablet.take(store), refused("own_rows_differ"));
  assert.equal(everything(store), before);
});

test("300 changes on both sides, with breaks and lost answers: both end with the same rows", (t) => {
  let seed = 7;
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const store = open(t);
  const tablet = new Tablet();
  tablet.give(store);
  for (let i = 0; i < 300; i += 1) {
    if (random(2)) tablet.add("fact", role(`tablet ${i}`), random(3) ? [] : ["tablet:2"]);
    else store.make((add) => add("fact", role(`site ${i}`), random(3) ? [] : ["tablet:2"]));
    if (random(10) >= 4) continue;
    const luck = random(4);
    if (luck === 0) store.news({ format: 1, schema: schema.version, from: "tablet", held: tablet.held() }); // the answer is lost
    else tablet.take(store);
    const parts = tablet.parts(store, 1 + random(3));
    parts.slice(0, luck === 1 ? random(parts.length) : parts.length).forEach((part) => store.receive(part));
  }
  tablet.take(store);
  tablet.give(store);
  sameRows(store, tablet);
  assert.equal(store.isWaited, false);
  assert.equal(new Set(tablet.rows.keys()).size, ADDED.reduce((sum, table) => sum + store.tables()[table].length, 0));
});

test("the server: a token is needed, and no page receives the rows", async (t) => {
  const data = path.join(root, "server");
  fs.mkdirSync(data);
  const said = [];
  const server = spawn(process.execPath, ["server.js"], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, PORT: String(PORT), COMPANION_DATA_DIR: data, COMPANION_LIBRARY_DIR: path.join(root, "books"), COMPANION_TOKEN: "test-token" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  [server.stdout, server.stderr].forEach((stream) => stream.on("data", (text) => said.push(String(text))));
  t.after(async () => {
    server.kill();
    if (server.exitCode === null) await new Promise((resolve) => server.once("exit", resolve));
  });
  const call = async (url, body, token = "test-token") => {
    const res = await fetch(`http://127.0.0.1:${PORT}${url}`, {
      method: body ? "POST" : "GET",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });
    return { status: res.status, text: await res.text() };
  };
  for (let i = 0; ; i += 1) {
    try {
      await call("/api/app/version");
      break;
    } catch (error) {
      if (i > 50) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  assert.equal((await call("/api/live/rows", null, "wrong")).status, 401);
  assert.equal((await call("/api/live/rows", { part: 1 }, "wrong")).status, 401);
  assert.equal((await call("/api/live/rows/news", { from: "tablet" }, "wrong")).status, 401);
  const ged = "0 HEAD\n0 @I1@ INDI\n1 NAME Edric\n0 TRLR\n";
  await call("/api/live/sync", { series_slug: "saga", book_index: 1, chapter_index: 1, mode: "snapshot", ged, sidecar: {} });
  const pages = ["/api/live/state", "/api/live/bundle?series_slug=saga", "/api/live/history?series_slug=saga"];
  const read = async () => JSON.stringify(await Promise.all(pages.map((url) => call(url))));
  const before = await read();

  const secret = "Whom nobody has met";
  const tables = small();
  tables.name[0].text = secret;
  const answers = [];
  for (const part of transfer(tables, { size: 2 })) answers.push(await call("/api/live/rows", part));
  assert.deepEqual(answers.map(({ status, text }) => [status, JSON.parse(text)]), [
    [200, { ok: true, received: 1 }],
    [200, { ok: true, held: [{ device: "tablet", number: 3, made_at: 101 }] }],
  ]);
  const late = await call("/api/live/rows", transfer(tables)[0]);
  assert.equal(late.status, 409);
  assert.deepEqual(JSON.parse(late.text), { error: "not_what_is_held", held: [{ device: "tablet", number: 3, made_at: 101 }] });

  assert.equal((await read()).replace(/"tablet_seen[^,}]*/g, ""), before.replace(/"tablet_seen[^,}]*/g, ""));
  const direct = await Promise.all(["/library.sqlite", "/data/library.sqlite", "/model/store.js", "/api/live/rows"].map((url) => call(url)));
  assert.deepEqual(direct.map(({ status }) => status), [404, 404, 404, 200]);
  assert.ok(![...direct, late, ...answers].some(({ text }) => text.includes(secret)));
  assert.ok(!said.join("").includes(secret));

  // A row made on the website is announced with a page turn, and given
  const turn = async () => JSON.parse((await call("/api/live/sync", { series_slug: "saga", mode: "position", book_index: 1, chapter_index: 1, page: 3 })).text);
  assert.equal((await turn()).rows_waiting, false);
  const beside = new Store(path.join(data, "library.sqlite"));
  beside.make((add) => add("fact", role("notary")));
  beside.close();
  assert.equal((await turn()).rows_waiting, true);
  const news = await call("/api/live/rows/news", { format: 1, schema: schema.version, from: "tablet", held: [{ device: "tablet", number: 3, made_at: 101 }] });
  assert.equal(news.status, 200);
  assert.deepEqual(Object.values(JSON.parse(news.text).count), [1]);
});

test.after(() => fs.rmSync(root, { recursive: true, force: true }));
