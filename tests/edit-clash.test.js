// Run with: node --test tests/edit-clash.test.js
const test = require("node:test");
const assert = require("node:assert");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const EditClash = require("../public/edit-clash.js");

const values = (over) => ({ name: "Eudes", sex: "M", aliases: [], occupation: "Comte", birthDate: "", birthPlace: "", dead: false,
  deathPlace: "", lead: "Un baron.", opinions: "", quotes: [], firstMentions: [], events: [], book: 4, chapter: 1, ...over });

test("an edit carries what the page showed, for the changed details only", () => {
  const base = EditClash.shown({ occupation: "Duc", traits: { opinions: "x", description: "y" }, birth: { date: "1295", place: "" } }, values(), {});
  assert.deepEqual(base, { occupation: "Comte", traits: { opinions: null, description: "Un baron." }, birth: false });
});

test("a clash is a detail that changed on the tablet and differs from the new value", () => {
  const fields = { occupation: "Duc", traits: { opinions: "Pour." } };
  const base = EditClash.shown(fields, values(), {});
  const now = (over) => EditClash.shown(fields, values(over), {});
  assert.deepEqual(EditClash.find(fields, base, now()), []);
  assert.deepEqual(EditClash.find(fields, base, now({ occupation: "Duc" })), [], "both made the same change");
  assert.deepEqual(EditClash.find(fields, base, now({ name: "Autre" })), [], "another detail changed");
  assert.deepEqual(EditClash.find(fields, base, now({ opinions: "Contre." })), [{ field: "traits.opinions", mine: "Pour.", theirs: "Contre." }]);
});

test("a death without a date is not the same as being alive", () => {
  const fields = { death: { date: "1350", place: "" } };
  const base = EditClash.shown(fields, values(), {});
  const now = EditClash.shown(fields, values({ dead: true }), {});
  assert.equal(EditClash.find(fields, base, now).length, 1);
});

test("only the refused details are sent again", () => {
  const fields = { occupation: "Duc", name: "Eudes IV", traits: { opinions: "Pour.", role: "Duc" } };
  assert.deepEqual(EditClash.pick(fields, ["occupation", "traits.opinions"]), { occupation: "Duc", traits: { opinions: "Pour." } });
  assert.deepEqual(EditClash.pick(fields), fields);
});

test("the server keeps both values until the reader chooses", async (t) => {
  const PORT = 3986;
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "xray-clash-test-"));
  const server = spawn(process.execPath, ["server.js"], {
    cwd: path.join(__dirname, ".."), stdio: "ignore",
    env: { ...process.env, PORT: String(PORT), COMPANION_DATA_DIR: data, COMPANION_TOKEN: "test-token" },
  });
  t.after(async () => {
    const stopped = new Promise((resolve) => server.once("exit", resolve));
    server.kill();
    await stopped;
    fs.rmSync(data, { recursive: true, force: true });
  });
  const call = async (url, body) => {
    const res = await fetch(`http://127.0.0.1:${PORT}${url}`, { method: body ? "POST" : "GET",
      headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
    return res.json();
  };
  for (let i = 0; i < 50; i += 1) {
    try { await call("/api/live/state"); break; } catch (_) { await new Promise((resolve) => setTimeout(resolve, 100)); }
  }
  const ged = "0 HEAD\n0 @I1@ INDI\n1 NAME Eudes //\n1 OCCU Comte\n0 TRLR\n";
  const send = (extra) => call("/api/live/sync", { mode: "snapshot", series_slug: "saga", series_name: "Saga", book_index: 1, chapter_index: 1, ged, sidecar: {}, ...extra });
  const lists = () => call("/api/live/edits?series_slug=saga");
  const edit = (fields, extra) => call("/api/live/edit", { series_slug: "saga", edits: [{ kind: "person", person: "@I1@", create: false, fields, ...extra }] });
  await send();
  await edit({ occupation: "Duc" }, { base: { occupation: "Comte" }, base_exported_at: "2026-12-30T10:00:00Z" });
  await edit({ sex: "M" });
  let { pending } = await lists();
  assert.deepEqual(pending[0].base, { occupation: "Comte" }, "the tablet receives the old value");

  await send({ applied_edits: pending[1].id, failed_edits: [
    { id: pending[0].id, reason: "changed_on_tablet", fields: ["occupation"], values: { occupation: "Marquis" } },
    { id: pending[1].id, reason: "refused" }] });
  let { rejected } = await lists();
  assert.equal(rejected.length, 2);
  assert.deepEqual(rejected[0].refused_fields, ["occupation"]);
  assert.equal(rejected[0].tablet_values.occupation, "Marquis");

  await call("/api/live/edits/dismiss", { series_slug: "saga", ids: [rejected[0].id] });
  ({ rejected } = await lists());
  assert.equal(rejected.length, 1);
  assert.equal((await call("/api/live/state")).state.rejected_edits, 1);
  await call("/api/live/edits/dismiss", { series_slug: "saga" });
  assert.equal((await lists()).rejected.length, 0);
});
