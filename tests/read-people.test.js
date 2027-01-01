// Run with: node --test tests/read-people.test.js
// Starts its own server on another port with temporary folders: your data is never touched.
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PORT = 3983;
const root = fs.mkdtempSync(path.join(os.tmpdir(), "xray-read-people-test-"));
let server;

async function call(method, url, body) {
  const res = await fetch(`http://127.0.0.1:${PORT}${url}`, {
    method,
    headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
  return res.json();
}
const ged = "0 HEAD\n0 @I1@ INDI\n1 NAME Edric\n0 TRLR\n";
const events = (...labels) => ({
  books: [{ index: 1, chapters: [{ chapter_index: 2, narrative: { moments: labels.map((label, i) => ({ label, at: `1200-01-0${i + 1}` })) } }] }],
});
const send = (more) => call("POST", "/api/live/sync", { series_slug: "saga", book_index: 1, chapter_index: 2, ...more });
const turn = (page_people, more) => send({ mode: "position", page_people, ...more });
const ids = async () => (await call("GET", "/api/live/state")).state.read_people.ids;

test.before(async () => {
  server = spawn(process.execPath, ["server.js"], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, PORT: String(PORT), COMPANION_DATA_DIR: root, COMPANION_LIBRARY_DIR: path.join(root, "library"), COMPANION_TOKEN: "test-token" },
    stdio: "ignore",
  });
  for (let i = 0; i < 50; i += 1) {
    try {
      await call("GET", "/api/app/version");
      return;
    } catch (_) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error("the test server did not start");
});

test.after(async () => {
  server.kill();
  await new Promise((resolve) => server.once("exit", resolve));
  fs.rmSync(root, { recursive: true, force: true });
});

test("adds up the pages of an event, and starts again with the next one", async () => {
  await send({ mode: "snapshot", ged, sidecar: events("Arrival"), page_people: ["@I1@"] });
  await turn(["@I2@", "@I3@"]);
  await turn([]);
  await turn(["@I1@"]);
  assert.deepEqual(await ids(), ["@I2@", "@I3@", "@I1@"]);
  await send({ mode: "snapshot", ged, sidecar: events("Arrival", "Feast"), page_people: ["@I4@"] });
  assert.deepEqual(await ids(), ["@I4@"]);
});

test("somebody whose last name the reader takes away leaves at once", async () => {
  await turn(["@I5@", "@I6@"]);
  await turn(["@I6@"], { page_people_gone: ["@I5@"] });
  assert.deepEqual(await ids(), ["@I4@", "@I6@"]);
  await turn(["@I6@"], { page_people_gone: ["@I6@"] });
  assert.deepEqual(await ids(), ["@I4@", "@I6@"], "still named on the page");
  await turn([], { page_people_gone: ["@I6@"] });
  await turn([], { page_people_gone: "@I4@" });
  assert.deepEqual(await ids(), ["@I4@"], "anything but a list changes nothing");
});

test("a tablet that has not searched the text changes nothing, another chapter starts again", async () => {
  await turn(undefined);
  assert.deepEqual(await ids(), ["@I4@"]);
  await turn(undefined, { chapter_index: 3 });
  assert.deepEqual(await ids(), []);
});

test("keeps the latest names, and only what looks like an id", async () => {
  await turn(["<b>", 5, "@I0@"]);
  await turn(Array.from({ length: 20 }, (_, i) => `@I${100 + i}@`));
  const kept = await ids();
  assert.equal(kept.length, 12);
  assert.equal(kept[11], "@I119@");
  assert.ok(!kept.includes("<b>"));
});
