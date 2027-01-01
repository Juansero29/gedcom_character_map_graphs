"use strict";

// One copy of the library a day, for an accident: a damaged file, a bad update. They can be looked at
// from the sync window. Putting one back by hand works too, but the tablet then sends again whatever
// came after it: that is the use of it, not going back in time.

const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { Store } = require("./store");

const KEPT = 7;
const NAME = /^day-\d{4}-\d{2}-\d{2}$/;

/** @param {string} folder where the copies are: `day-2027-01-31.sqlite`, and what it shows in a `.json` */
function backups(folder) {
  const fileOf = (id, kind) => path.join(folder, `${id}.${kind}`);

  /** The newest first. One without its description was not finished, and does not count. */
  function names() {
    if (!fs.existsSync(folder)) return [];
    return fs.readdirSync(folder).filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5)).filter((id) => NAME.test(id) && fs.existsSync(fileOf(id, "sqlite"))).sort().reverse();
  }

  const about = (id) => JSON.parse(fs.readFileSync(fileOf(id, "json"), "utf8"));
  const list = () => names().map((id) => ({ id, ...about(id) }));

  /**
   * Makes the copy of today, unless there is one or nothing was written since the last.
   * @param {Store} store
   * @param {() => object} describe where the reader was, to show the copy as it was then
   * @returns {string|null} the id of the copy made
   */
  function makeDaily(store, describe, now = new Date()) {
    const id = `day-${now.toISOString().slice(0, 10)}`;
    const [last] = names();
    const mark = store.mark();
    if (last && (last >= id || about(last).mark === mark)) return null;
    fs.mkdirSync(folder, { recursive: true });
    const unfinished = fileOf(id, "tmp");
    fs.rmSync(unfinished, { force: true });
    store.copyTo(unfinished);
    // A copy that cannot be read back never takes the place of a good one
    const copy = new DatabaseSync(unfinished, { readOnly: true });
    const isSound = copy.prepare("PRAGMA quick_check(1)").get().quick_check === "ok";
    copy.close();
    if (!isSound) throw new Error("the copy of the library is damaged");
    fs.renameSync(unfinished, fileOf(id, "sqlite"));
    fs.writeFileSync(fileOf(id, "json"), JSON.stringify({ ...describe(), mark, saved_at: now.toISOString() }));
    names().slice(KEPT).forEach((old) => ["json", "sqlite"].forEach((kind) => fs.rmSync(fileOf(old, kind), { force: true })));
    return id;
  }

  /** The rows of a copy, and where the reader was. Null when there is no such copy. */
  function open(id) {
    return names().includes(id) ? { tables: Store.tablesOf(fileOf(id, "sqlite")), state: about(id) } : null;
  }

  return { list, makeDaily, open };
}

module.exports = { backups };
