// Run with: node --test tests/show-place.test.js
// Starts its own server on another port with temporary folders: your data is never touched.
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PORT = 3984;
const root = fs.mkdtempSync(path.join(os.tmpdir(), "xray-show-place-test-"));
let server;

async function call(method, url, body, token = "test-token") {
  const res = await fetch(`http://127.0.0.1:${PORT}${url}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}
const show = (place, slug = "saga") => call("POST", "/api/live/show-place", { series_slug: slug, place });
const state = async () => (await call("GET", "/api/live/state")).body.state;
const town = { name: "Northmarch", aliases: ["The March"], lat: 48.5, lon: 2.25, geo_accuracy_km: 3 };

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

const ged = "0 HEAD\n0 @I1@ INDI\n1 NAME Edric\n0 TRLR\n";
const sync = (more) => call("POST", "/api/live/sync", { series_slug: "saga", book_index: 1, chapter_index: 1, ...more });

test("a series that was never sent has no page to show a place on", async () => {
  assert.deepEqual(await show(town), { status: 404, body: { error: "no_state" } });
});

test("the page finds the place in the state, and the tablet learns whether a page is open", async () => {
  await sync({ mode: "snapshot", ged, sidecar: {} });
  const before = JSON.parse(fs.readFileSync(path.join(root, "live", "saga", "state.json"), "utf8"));
  assert.deepEqual((await show(town)).body, { ok: true, page_open: false });
  const seen = await state();
  assert.equal(seen.show_place.name, "Northmarch");
  assert.equal(seen.revision, before.revision);
  assert.ok(seen.show_place.age_ms >= 0 && seen.show_place.age_ms < 5000);
  assert.equal((await show(town)).body.page_open, true);
});

test("a position and a new snapshot keep the request", async () => {
  const { id } = (await state()).show_place;
  await sync({ mode: "position", page: 12 });
  assert.equal((await state()).show_place.id, id);
  await sync({ mode: "snapshot", ged: ged.replace("Edric", "Mira"), sidecar: {} });
  assert.equal((await state()).show_place.id, id);
});

test("refuses a place without a name or real coordinates, and a wrong token", async () => {
  for (const bad of [null, { ...town, name: " " }, { ...town, lat: "north" }, { ...town, lat: null }, { ...town, lon: 200 }]) {
    assert.deepEqual(await show(bad), { status: 400, body: { error: "bad_place" } });
  }
  assert.equal((await call("POST", "/api/live/show-place", { series_slug: "saga", place: town }, "wrong")).status, 401);
});

test("keeps only the fields of a place, as plain text", async () => {
  await show({ ...town, description: "x".repeat(9000), aliases: ["a", 5, {}], extra: "no", geo_status: { a: 1 } });
  const { show_place: place } = await state();
  assert.equal(place.description.length, 4000);
  assert.deepEqual(place.aliases, ["a"]);
  assert.equal(place.geo_status, "");
  assert.ok(!("extra" in place));
});
