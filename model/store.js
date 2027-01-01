"use strict";

// The rows of the tablet's library, in one SQLite file: the same tables on both sides. The tablet
// sends what this file does not hold yet, in parts that are written together or not at all. The
// website is a device too: its own rows go back to the tablet, always whole. The exchange is
// described in docs/sync-rows.md and docs/sync-both-ways.md of the plugin.
//
// The rows hold chapters the reader has not reached. Only view.js may read them, and nothing here
// writes their texts in a message or a log.

const crypto = require("node:crypto");
const fs = require("node:fs");
const { DatabaseSync } = require("node:sqlite");
const schema = require("./store-schema.json"); // a copy of the plugin's (a test compares them)

const FORMAT = 1;
const SQLITE_CONSTRAINT = 19; // the result code for a row that breaks a rule of its table
const VERSION = schema.version;
// Made from the text of a name, and may be made again on the tablet: neither sent nor kept
const isKept = (table, column) => !(table === "name" && column === "key");

const quoted = (name) => `"${name}"`;
const TABLES = new Map(
  schema.tables.map((table) => [table.name, { ...table, columns: table.columns.filter(({ name }) => isKept(table.name, name)) }])
);
const ADDED = [...TABLES.values()].filter(({ rows }) => rows === "added").map(({ name }) => name);
// Every other table comes whole. `device` is this side's own account of what it holds.
const CURRENT = [...TABLES.values()].filter(({ rows, name }) => rows === "current" && name !== "device").map(({ name }) => name);

function statements() {
  const out = [];
  TABLES.forEach(({ name, columns, key, indexes }) => {
    const parts = columns.map((column) => `${quoted(column.name)} ${column.sql}`);
    if (key.length > 1) parts.push(`PRIMARY KEY (${key.map(quoted).join(", ")})`);
    out.push(`CREATE TABLE ${quoted(name)} (${parts.join(", ")})`);
    indexes
      .filter((index) => index.every((column) => isKept(name, column)))
      .forEach((index) => out.push(`CREATE INDEX ${quoted(`${name}_${index.join("_")}`)} ON ${quoted(name)} (${index.map(quoted).join(", ")})`));
  });
  return out;
}

// Not shared with the tablet. sender: the device whose present state is held. own: the name of this
// website, and how many of its rows the tablet has.
const PRIVATE = [
  'CREATE TABLE IF NOT EXISTS "sender" ("id" TEXT PRIMARY KEY NOT NULL)',
  'CREATE TABLE IF NOT EXISTS "own" ("id" TEXT PRIMARY KEY NOT NULL, "given" INTEGER NOT NULL DEFAULT 0)',
];
const newName = () => `site-${crypto.randomBytes(6).toString("hex")}`;

/** A transfer that cannot be taken. `status` is that of the answer, `code` a word for the tablet. */
class Refused extends Error {
  constructor(code, status = 409) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

const isPlain = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const isName = (value) => typeof value === "string" && value !== "";

/** The tables of one part, once their form is known to be right. */
function readTables(tables, allowed) {
  if (!isPlain(tables)) throw new Refused("bad_form", 400);
  return Object.entries(tables).map(([name, content]) => {
    if (!allowed.includes(name)) throw new Refused("unknown_table", 400);
    const { columns, rows } = isPlain(content) ? content : {};
    if (!Array.isArray(columns) || !columns.length || !Array.isArray(rows)) throw new Refused("bad_form", 400);
    const known = new Set(TABLES.get(name).columns.map((column) => column.name));
    if (new Set(columns).size !== columns.length || !columns.every((column) => known.has(column))) throw new Refused("unknown_column", 400);
    const isValue = (value) => value === null || typeof value === "string" || Number.isFinite(value);
    if (!rows.every((row) => Array.isArray(row) && row.length === columns.length && row.every(isValue))) throw new Refused("bad_form", 400);
    return { name, columns, rows };
  });
}

const tablesIn = (db) =>
  Object.fromEntries([...TABLES.keys()].filter((name) => name !== "device").map((name) => [name, db.prepare(`SELECT * FROM ${quoted(name)}`).all()]));

class Store {
  constructor(file) {
    this.db = Store.open(file);
    this.waiting = null; // the transfer whose last part has not come
    this.changes = 0; // goes up with each writing, for whoever keeps something made from the rows
    this.noteFile = `${file}.last`;
    this.noticeOldCopy();
  }

  /**
   * The last number used is also written beside the library. When the library holds less, an older
   * copy of it was put back: a new row would then take a number that the tablet knows for another.
   */
  noticeOldCopy() {
    let note = null;
    try {
      note = JSON.parse(fs.readFileSync(this.noteFile, "utf8"));
    } catch (_) {
      // None yet, or unreadable: the tablet still tells when it asks for the news
    }
    if (note && (note.own !== this.own || note.number > this.lastOf(this.own))) this.takeNewName();
    else this.writeNote();
  }

  writeNote() {
    const own = this.own;
    fs.writeFileSync(`${this.noteFile}.tmp`, JSON.stringify({ own, number: this.lastOf(own) }));
    fs.renameSync(`${this.noteFile}.tmp`, this.noteFile);
  }

  /** The rows of the old name are then those of any other device, and the tablet sends what is missing. */
  takeNewName() {
    this.whole(() => {
      this.db.prepare("UPDATE device SET mine = 0 WHERE id = ?").run(this.own);
      this.db.prepare('UPDATE "own" SET id = ?, given = 0').run(newName());
    });
    this.writeNote();
  }

  static open(file) {
    let db = new DatabaseSync(file);
    const version = db.prepare("PRAGMA user_version").get().user_version;
    if (version && version !== VERSION) {
      // Another version of the tables: set aside, and the tablet sends everything again
      db.close();
      fs.renameSync(file, `${file}.version-${version}`);
      db = new DatabaseSync(file);
    }
    if (version !== VERSION) {
      db.exec(["BEGIN", ...statements(), `PRAGMA user_version = ${VERSION}`, "COMMIT"].join(";\n"));
    }
    PRIVATE.forEach((statement) => db.exec(statement));
    if (!db.prepare('SELECT id FROM "own"').get()) db.prepare('INSERT INTO "own" (id) VALUES (?)').run(newName());
    return db;
  }

  get own() {
    return this.db.prepare('SELECT id FROM "own"').get().id;
  }

  /** Whether the website made rows that the tablet has not said it holds. */
  get isWaited() {
    const { id, given } = this.db.prepare('SELECT id, given FROM "own"').get();
    return this.lastOf(id) > given;
  }

  /** The greatest number held of a device; 0 for none. */
  lastOf(device) {
    return this.db.prepare("SELECT received FROM device WHERE id = ?").get(device)?.received || 0;
  }

  madeAt(id) {
    return ADDED.map((table) => this.db.prepare(`SELECT made_at FROM ${quoted(table)} WHERE id = ?`).get(id)).find(Boolean)?.made_at ?? null;
  }

  /** Runs `write` in one transaction. */
  whole(write) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = write();
      this.db.exec("COMMIT");
      this.changes += 1;
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      if (error instanceof Refused) throw error;
      // The message of SQLite is not passed on: it may hold a value
      const breaksRule = (error.errcode & 0xff) === SQLITE_CONSTRAINT;
      throw breaksRule ? new Refused("bad_rows", 400) : new Refused("not_written", 500);
    }
  }

  close() {
    this.db.close();
  }

  /** The greatest number held from each other device, and when that row was made. */
  held() {
    const greatest = this.db.prepare("SELECT id AS device, received AS number FROM device WHERE received > 0 AND id <> ? ORDER BY id").all(this.own);
    return greatest.map(({ device, number }) => ({ device, number, made_at: this.madeAt(`${device}:${number}`) }));
  }

  answer() {
    return { format: FORMAT, schema: VERSION, own: this.own, held: this.held() };
  }

  /**
   * Writes rows of this website, in one transaction.
   * @param {(add: (table: string, row: object, replaced?: string[]) => string) => T} write
   *   `add` gives the id of the row; `replaced` are the ids whose place it takes
   * @returns {T}
   */
  make(write) {
    const made = this.whole(() => {
      const own = this.own;
      const madeAt = Math.floor(Date.now() / 1000);
      let number = this.lastOf(own);
      const add = (table, row, replaced = []) => {
        if (!ADDED.includes(table)) throw new Refused("unknown_table", 400);
        number += 1;
        const full = { ...row, id: `${own}:${number}`, made_on: own, number, made_at: madeAt };
        const columns = Object.keys(full);
        const [content] = readTables({ [table]: { columns, rows: [columns.map((column) => full[column] ?? null)] } }, ADDED);
        this.insert(content);
        replaced.forEach((old) => add("replaces", { new_id: full.id, old_id: old }));
        return full.id;
      };
      const result = write(add);
      this.db.prepare("INSERT OR REPLACE INTO device (id, received, version, mine) VALUES (?, ?, ?, 1)").run(own, number, VERSION);
      return result;
    });
    this.writeNote();
    return made;
  }

  /**
   * The rows of this website that the tablet does not hold, always whole: a row without what it
   * `replaces` would show two values.
   * @param {{format: number, schema: number, from: string, held: object[]}} asked `held` as in answer()
   * @throws {Refused}
   */
  news(asked) {
    if (!isPlain(asked)) throw new Refused("bad_form", 400);
    if (asked.format !== FORMAT || asked.schema !== VERSION) throw new Refused("other_version");
    const isHeld = (one) => isPlain(one) && isName(one.device) && isCount(one.number);
    if (!isName(asked.from) || !Array.isArray(asked.held) || !asked.held.every(isHeld)) throw new Refused("bad_form", 400);
    const sender = this.db.prepare("SELECT id FROM sender").get();
    if (sender && sender.id !== asked.from && !asked.held.some(({ device }) => device === sender.id)) throw new Refused("other_device");

    const own = this.own;
    const there = asked.held.find(({ device }) => device === own);
    const last = this.lastOf(own);
    if (there && there.number > last) {
      // An older copy of this file was put back, with its note: its numbers are used already
      this.takeNewName();
      return { format: FORMAT, schema: VERSION, own: this.own, upto: {}, count: {}, rows: {} };
    }
    // The same number for another row: neither side can tell which to keep
    if (there && there.number > 0 && there.made_at !== this.madeAt(`${own}:${there.number}`)) throw new Refused("own_rows_differ");
    const after = there ? there.number : 0;
    let count = 0;
    const rows = {};
    ADDED.forEach((table) => {
      const columns = TABLES.get(table).columns.map(({ name }) => name);
      const found = this.db.prepare(`SELECT * FROM ${quoted(table)} WHERE made_on = ? AND number > ? ORDER BY number`).all(own, after);
      if (found.length) rows[table] = { columns, rows: found.map((row) => columns.map((column) => row[column])) };
      count += found.length;
    });
    return { format: FORMAT, schema: VERSION, own, upto: count ? { [own]: last } : {}, count: count ? { [own]: count } : {}, rows };
  }

  /**
   * One part of a transfer.
   * @returns {{received: number}|{held: object[]}} `held` once the last part is written
   * @throws {Refused}
   */
  receive(part) {
    if (!isPlain(part)) throw new Refused("bad_form", 400);
    if (part.format !== FORMAT || part.schema !== VERSION) throw new Refused("other_version");
    if (!isName(part.transfer) || !isCount(part.part) || typeof part.last !== "boolean") throw new Refused("bad_form", 400);
    try {
      if (part.part === 1) this.waiting = this.begin(part);
      const transfer = this.waiting;
      if (!transfer || transfer.id !== part.transfer || transfer.parts + 1 !== part.part) throw new Refused("missing_part");
      transfer.rows.push(...readTables(part.rows, ADDED));
      transfer.parts += 1;
      if (!part.last) return { received: transfer.parts };
      this.write(transfer);
      this.waiting = null;
      return { held: this.held() };
    } catch (error) {
      this.waiting = null;
      throw error;
    }
  }

  begin({ transfer: id, from, restart, after, upto, count, current, has = {} }) {
    const devices = isPlain(upto) ? Object.keys(upto) : [];
    const areCounts = [after, upto, count].every((numbers) => isPlain(numbers) && devices.every((device) => isCount(numbers[device])));
    if (!isName(from) || !Array.isArray(restart) || !areCounts) throw new Refused("bad_form", 400);
    // Only this website writes its rows: the tablet must not send them back, nor have them dropped
    const own = this.own;
    if (devices.includes(own) || restart.includes(own) || from === own) throw new Refused("own_rows", 400);
    if (!isPlain(has) || !(has[own] === undefined || isCount(has[own]))) throw new Refused("bad_form", 400);
    // `current` takes the place of everything held: a second tablet, with another library, would erase
    // this one. The same library under a new name (a daily copy put back after a damaged file) still
    // holds rows of the device that sent before. One that holds none is refused, also when it was only
    // made again: the file has to be put aside by hand.
    const sender = this.db.prepare("SELECT id FROM sender").get();
    if (sender && sender.id !== from && !devices.includes(sender.id)) throw new Refused("other_device");
    const tables = readTables(current, CURRENT);
    if (tables.length !== CURRENT.length) throw new Refused("bad_form", 400);
    const held = new Map(this.held().map(({ device, number }) => [device, number]));
    const isNext = devices.every((device) => after[device] === (restart.includes(device) ? 0 : held.get(device) || 0));
    if (!isNext) throw new Refused("not_what_is_held");
    return { id, from, restart, after, upto, count, devices, current: tables, has: has[own], rows: [], parts: 0 };
  }

  insert({ name, columns, rows }) {
    const names = columns.map(quoted).join(", ");
    const statement = this.db.prepare(`INSERT INTO ${quoted(name)} (${names}) VALUES (${columns.map(() => "?").join(", ")})`);
    rows.forEach((row) => statement.run(...row));
  }

  /** Everything of a transfer, or nothing. */
  write({ from, restart, after, upto, count, devices, current, has, rows }) {
    this.whole(() => {
      restart.forEach((device) => {
        ADDED.forEach((table) => this.db.prepare(`DELETE FROM ${quoted(table)} WHERE made_on = ?`).run(device));
        this.db.prepare("DELETE FROM device WHERE id = ?").run(device);
      });
      current.forEach((table) => {
        this.db.exec(`DELETE FROM ${quoted(table.name)}`);
        this.insert(table);
      });
      rows.forEach((table) => {
        const [id, device, number] = ["id", "made_on", "number"].map((column) => table.columns.indexOf(column));
        const isExpected = (row) =>
          devices.includes(row[device]) &&
          row[id] === `${row[device]}:${row[number]}` &&
          row[number] > after[row[device]] &&
          row[number] <= upto[row[device]];
        if (!table.rows.every(isExpected)) throw new Refused("bad_rows", 400);
        this.insert(table);
      });
      devices.forEach((device) => {
        const added = ADDED.reduce(
          (sum, table) =>
            sum + this.db.prepare(`SELECT COUNT(*) AS n FROM ${quoted(table)} WHERE made_on = ? AND number > ?`).get(device, after[device]).n,
          0
        );
        if (added !== count[device]) throw new Refused("incomplete");
        this.db.prepare("INSERT OR REPLACE INTO device (id, received, version) VALUES (?, ?, ?)").run(device, upto[device], VERSION);
      });
      this.db.exec("DELETE FROM sender");
      this.db.prepare("INSERT INTO sender (id) VALUES (?)").run(from);
      if (has !== undefined) this.db.prepare('UPDATE "own" SET given = ?').run(has);
    });
  }

  /** Every row, as view.js takes them. Never to be sent to a browser. */
  tables() {
    return tablesIn(this.db);
  }

  /** The same, of a copy, which is only read. */
  static tablesOf(file) {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      return tablesIn(db);
    } finally {
      db.close();
    }
  }

  /** Changes when rows are added, by whichever device. */
  mark() {
    return this.db.prepare("SELECT id, received FROM device ORDER BY id").all().map(({ id, received }) => `${id}:${received}`).join(" ");
  }

  /** A whole copy in a new file, also while the library is in use. */
  copyTo(file) {
    this.db.prepare("VACUUM INTO ?").run(file);
  }
}

module.exports = { Store, Refused };
