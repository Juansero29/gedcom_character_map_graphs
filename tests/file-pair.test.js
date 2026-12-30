// The family tree and the sheets are always of the same update.
// Run with: node --test tests/file-pair.test.js
const test = require("node:test");
const assert = require("node:assert");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PORT = 3985;
const data = fs.mkdtempSync(path.join(os.tmpdir(), "xray-pair-test-"));
const dir = path.join(data, "live", "saga");
let server;

const tree = (mark) => `0 HEAD\n0 @I1@ INDI\n1 NAME Eudes //\n1 OCCU ${mark}\n0 TRLR\n`;
const sheets = (mark) => ({ format: "xray-character-map-sidecar", people: { I1: { name: "Eudes", occupation: mark } } });
async function call(url, body) {
  const res = await fetch(`http://127.0.0.1:${PORT}${url}`, {
    method: body ? "POST" : "GET",
    headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}
const send = (mark, extra) =>
  call("/api/live/sync", { mode: "snapshot", series_slug: "saga", series_name: "Saga", book_index: 1, chapter_index: 1, ged: tree(mark), sidecar: sheets(mark), ...extra });
const read = async () => {
  const { data: got } = await call("/api/live/bundle?series_slug=saga");
  return { revision: got.revision, tree: /1 OCCU (.*)/.exec(got.ged)[1], sheet: got.sidecar.people.I1.occupation };
};
const state = () => JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8"));
const pairs = () => fs.readdirSync(path.join(dir, "current"));

async function start() {
  server = spawn(process.execPath, ["server.js"], {
    cwd: path.join(__dirname, ".."), stdio: "ignore",
    env: { ...process.env, PORT: String(PORT), COMPANION_DATA_DIR: data, COMPANION_TOKEN: "test-token" },
  });
  for (let i = 0; i < 50; i += 1) {
    try { return await call("/api/live/state"); } catch (_) { await new Promise((resolve) => setTimeout(resolve, 100)); }
  }
  throw new Error("the test server did not start");
}
async function stop() {
  const stopped = new Promise((resolve) => server.once("exit", resolve));
  server.kill();
  await stopped;
}

test.before(async () => {
  // As the previous version left it: both files in the folder of the series
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "saga.ged"), tree("old"));
  fs.writeFileSync(path.join(dir, "saga.xray.json"), JSON.stringify(sheets("old")));
  const saved = { series_slug: "saga", series_name: "Saga", revision: 7, ged: "saga.ged", sidecar: "saga.xray.json", updated_at: new Date().toISOString() };
  fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify(saved));
  fs.writeFileSync(path.join(data, "live", "latest.json"), JSON.stringify(saved));
  await start();
});
test.after(async () => {
  await stop();
  fs.rmSync(data, { recursive: true, force: true });
});

test("the files of the previous version are read, then moved to a pair", async () => {
  assert.deepEqual(await read(), { revision: 7, tree: "old", sheet: "old" });
  assert.equal((await call("/api/live/sync", { mode: "position", series_slug: "saga", book_index: 1, chapter_index: 1, page: 3 })).status, 200);
  await send("one");
  assert.deepEqual(await read(), { revision: 8, tree: "one", sheet: "one" });
  assert.deepEqual(pairs(), [state().files]);
  assert.equal(fs.existsSync(path.join(dir, "saga.ged")), false);
  const kept = fs.readdirSync(path.join(dir, "history"));
  assert.match(fs.readFileSync(path.join(dir, "history", kept[0], "saga.ged"), "utf8"), /OCCU old/);
});

test("the same content again writes nothing", async () => {
  const before = state().files;
  await send("one");
  assert.equal(state().files, before);
  assert.equal(state().revision, 8);
});

test("an edit and a restored version are pairs too", async () => {
  await call("/api/live/edit", { series_slug: "saga", edits: [{ kind: "person", person: "@I1@", fields: { occupation: "edited" } }] });
  assert.deepEqual(await read(), { revision: 9, tree: "edited", sheet: "edited" });
  const { data: { versions } } = await call("/api/live/history?series_slug=saga");
  const answer = await call("/api/live/history/restore", { series_slug: "saga", id: versions.at(-1).id });
  assert.equal(answer.status, 200);
  const got = await read();
  assert.equal(got.tree, got.sheet);
  await call("/api/live/history/resume", { series_slug: "saga" });
  const { data: { edits } } = await call("/api/live/sync/updated?series_slug=saga&edits_only=1");
  await send("two", { applied_edits: edits.at(-1).id });
  assert.equal((await read()).tree, "two");
  assert.equal(pairs().length, 1);
});

test("a stop before the end of a save leaves the previous pair", async () => {
  await stop();
  const { files, revision } = state();
  // The new pair was written, or half of it, but state.json does not name it yet
  fs.mkdirSync(path.join(dir, "current", `r${revision + 1}-zzzzzzzz`));
  fs.writeFileSync(path.join(dir, "current", `r${revision + 1}-zzzzzzzz`, "saga.ged"), tree("half"));
  fs.mkdirSync(path.join(dir, "current", "r99-aaaa.tmp"));
  await start();
  assert.deepEqual(await read(), { revision, tree: "two", sheet: "two" });
  await send("three");
  assert.deepEqual(await read(), { revision: revision + 1, tree: "three", sheet: "three" });
  assert.notEqual(state().files, files);
  assert.equal(pairs().length, 1, "what the stop left behind is gone");
});

test("the newest pair is found again without state.json", async () => {
  fs.unlinkSync(path.join(dir, "state.json"));
  await send("three");
  assert.equal((await read()).tree, "three");
  assert.equal(pairs().length, 1);
});

test("reading during updates never mixes two of them", async () => {
  let writing = true;
  const seen = new Set();
  const reader = async () => {
    while (writing) {
      const got = await read();
      assert.equal(got.tree, got.sheet);
      seen.add(got.revision);
    }
  };
  const readers = [reader(), reader(), reader()];
  for (let i = 0; i < 60; i += 1) await send(`n${i}`);
  writing = false;
  await Promise.all(readers);
  assert.ok(seen.size > 5, `only ${seen.size} revisions were read`);
  assert.equal(pairs().length, 1);
});
