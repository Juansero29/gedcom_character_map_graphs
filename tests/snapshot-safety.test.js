// Run with: node --test tests/snapshot-safety.test.js
// Starts its own server on another port with a temporary folder: data/ is never touched.
const test = require("node:test");
const assert = require("node:assert");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PORT = 3987;
const data = fs.mkdtempSync(path.join(os.tmpdir(), "xray-companion-test-"));
const live = path.join(data, "live");
let server;

const tree = (count) =>
  ["0 HEAD", ...Array.from({ length: count }, (_, i) => `0 @I${i + 1}@ INDI\n1 NAME Person ${i + 1} //`), "0 TRLR", ""].join("\n");

async function call(url, body) {
  const res = await fetch(`http://127.0.0.1:${PORT}${url}`, {
    method: body ? "POST" : "GET",
    headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}
const send = (count, extra) =>
  call("/api/live/sync", { mode: "snapshot", series_slug: "saga", series_name: "Saga", book_index: 1, chapter_index: 1, ged: tree(count), sidecar: {}, ...extra });
const stored = () => {
  const { files } = JSON.parse(fs.readFileSync(path.join(live, "saga", "state.json"), "utf8"));
  return fs.readFileSync(path.join(live, "saga", "current", files, "saga.ged"), "utf8");
};
const history = () => {
  const dir = path.join(live, "saga", "history");
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
};
const ageHistory = () => {
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  history().forEach((name) => fs.utimesSync(path.join(live, "saga", "history", name), old, old));
};

test.before(async () => {
  server = spawn(process.execPath, ["server.js"], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, PORT: String(PORT), COMPANION_DATA_DIR: data, COMPANION_TOKEN: "test-token" },
    stdio: "ignore",
  });
  for (let i = 0; i < 50; i += 1) {
    try {
      await call("/api/live/state");
      return;
    } catch (_) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error("the test server did not start");
});

test.after(async () => {
  const stopped = new Promise((resolve) => server.once("exit", resolve));
  server.kill();
  await stopped;
  fs.rmSync(data, { recursive: true, force: true });
});

test("a new book may start with nobody in it", async () => {
  assert.equal((await send(0)).status, 200);
  assert.equal((await send(20)).status, 200);
});

test("an empty snapshot never replaces a tree with people", async () => {
  const answer = await send(0);
  assert.equal(answer.status, 422);
  assert.equal(answer.data.error, "empty_snapshot");
  assert.equal(stored(), tree(20));
});

test("a message without a series name is refused and changes nothing", async () => {
  for (const mode of ["snapshot", "position"]) {
    assert.equal((await send(0, { mode, series_slug: "", series_name: "" })).status, 422);
  }
  assert.equal((await call("/api/live/state")).data.state.series_slug, "saga");
  assert.ok(!fs.existsSync(path.join(live, "series")));
});

test("asking about an unknown series creates no folder", async () => {
  await call("/api/live/sync/updated?series_slug=ghost&edits_only=1");
  await call("/api/live/history?series_slug=ghost");
  await call("/api/live/history/restore", { series_slug: "ghost", id: "20200101T000000Z-r1" });
  await call("/api/live/bundle?series_slug=ghost");
  assert.equal((await call("/api/live/edit", { series_slug: "ghost", ged: tree(3) })).status, 400);
  assert.ok(!fs.existsSync(path.join(live, "ghost")));
});

test("the previous version is kept, once an hour", async () => {
  assert.equal((await send(21)).status, 200);
  assert.equal(history().length, 1);
  await send(22);
  assert.equal(history().length, 1, "a second change within the hour keeps no new copy");
  const copy = fs.readFileSync(path.join(live, "saga", "history", history()[0], "saga.ged"), "utf8");
  assert.equal(copy, tree(20));
});

test("the fuller version is always kept when many people disappear", async () => {
  await send(5);
  assert.equal(history().length, 2);
  const copy = fs.readFileSync(path.join(live, "saga", "history", history()[1], "saga.ged"), "utf8");
  assert.equal(copy, tree(22));
});

test("only the last ten versions stay", async () => {
  for (let count = 30; count < 42; count += 1) {
    ageHistory();
    await send(count);
  }
  assert.equal(history().length, 10);
  assert.ok(!history().some((name) => name.endsWith(".tmp")));
});

test("an edit on the website does not count as a sync with the tablet", async () => {
  const before = (await call("/api/live/state")).data.state;
  const answer = await call("/api/live/edit", { series_slug: "saga", edits: [{ kind: "person", person: "@I1@", fields: { occupation: "Tester" } }] });
  assert.equal(answer.status, 200);
  const after = answer.data.state;
  assert.equal(after.position_updated_at, before.position_updated_at);
  assert.equal(after.revision, before.revision + 1);
  assert.equal(after.pending_edits, 1);
});

// —— Going back to an earlier version ——————————————————————————————————

const sagaState = async () => (await call("/api/live/state")).data.state;
const people = () => (stored().match(/ INDI/g) || []).length;

test("lists the earlier versions, newest first", async () => {
  const { versions } = (await call("/api/live/history?series_slug=saga")).data;
  assert.equal(versions.length, 10);
  assert.ok(versions[0].people > versions[9].people);
  assert.ok(versions.every((version) => version.people > 0));
  assert.deepEqual((await call("/api/live/history?series_slug=ghost")).data.versions, []);
});

test("restoring saves the current version, keeps waiting edits and pauses the tablet", async () => {
  const { versions } = (await call("/api/live/history?series_slug=saga")).data;
  const target = versions[4];
  const before = await sagaState();
  const current = stored();
  assert.ok(current.includes("1 OCCU Tester"), "an edit is waiting");

  const answer = await call("/api/live/history/restore", { series_slug: "saga", id: target.id });
  assert.equal(answer.status, 200);
  assert.equal(people(), target.people);
  assert.ok(stored().includes("1 OCCU Tester"), "the waiting edit is still there");
  assert.equal(answer.data.state.revision, before.revision + 1);
  assert.equal(answer.data.state.restored.id, target.id);
  const newest = (await call("/api/live/history?series_slug=saga")).data.versions[0].id;
  assert.equal(fs.readFileSync(path.join(live, "saga", "history", newest, "saga.ged"), "utf8"), current);

  // The tablet goes on sending: its position counts, its data waits
  assert.equal((await send(60, { chapter_index: 7 })).status, 200);
  assert.equal(people(), target.people);
  const during = await sagaState();
  assert.equal(during.chapter_index, 7);
  assert.equal(during.revision, answer.data.state.revision);
  assert.equal(during.snapshot_pending, false);
  await send(0, { mode: "position", chapter_index: 8 });
  assert.equal((await sagaState()).snapshot_pending, false);
  assert.equal((await sagaState()).restored.id, target.id);
});

test("resuming asks the tablet for everything and follows it again", async () => {
  const answer = await call("/api/live/history/resume", { series_slug: "saga" });
  assert.equal(answer.data.state.restored, null);
  assert.equal((await call("/api/live/sync/updated?series_slug=saga&edits_only=1")).data.sync_requested, true);
  await send(61);
  assert.equal(people(), 61);
  assert.equal((await sagaState()).restored, null);
});

test("refuses unknown versions and paths", async () => {
  for (const id of ["", "20200101T000000Z-r1", "../saga", "20200101T000000Z-r1/../../saga"]) {
    assert.equal((await call("/api/live/history/restore", { series_slug: "saga", id })).status, 404);
  }
  assert.equal(people(), 61);
});

test("a whole family tree can no longer replace the live one", async () => {
  assert.equal((await call("/api/live/edit", { series_slug: "saga", ged: tree(2), sidecar: {} })).status, 400);
  assert.equal(people(), 61);
});
