const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const { promisify } = require("util");
const crypto = require("crypto");
const zlib = require("zlib");

const { assets, sendText } = require("./assets.js");
const GedPatch = require("./public/ged-patch.js");
const execFileAsync = promisify(execFile);
const app = express();
const PORT = Number(process.env.PORT || 3000) || 3000;
const PUBLIC_DIR = path.join(__dirname, "public");
const site = assets(PUBLIC_DIR);

const TABLET_ROOTS = [
  "/sdcard/koreader/",
  "/storage/emulated/0/koreader/",
  "/sdcard/Download/",
  "/sdcard/downloads/",
  "/storage/emulated/0/Download/",
  "/storage/emulated/0/downloads/",
];

app.use(cors());
app.use(express.json({ limit: "20mb" }));

const DATA_DIR = process.env.COMPANION_DATA_DIR || path.join(__dirname, "data");
const COMPANION_FILE = path.join(DATA_DIR, "companion.json");
/** The hand-made books. Docker mounts the project's own folder here, so edits outlive the container. */
const LIBRARY_DIR = path.resolve(process.env.COMPANION_LIBRARY_DIR || path.join(__dirname, "public", "ged"));

/** A path inside the library, or null when it would lead out of it. */
function libraryPath(relative) {
  const target = path.resolve(LIBRARY_DIR, String(relative || "").replace(/^[\\/]+/, ""));
  return target.startsWith(LIBRARY_DIR + path.sep) ? target : null;
}

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function randomToken() {
  return require("crypto").randomBytes(24).toString("hex");
}

function loadCompanionConfig() {
  ensureDataDir();
  if (process.env.COMPANION_TOKEN) {
    return { token: String(process.env.COMPANION_TOKEN).trim() };
  }
  try {
    const existing = JSON.parse(fs.readFileSync(COMPANION_FILE, "utf8"));
    if (existing && existing.token) return existing;
  } catch (_) {
    // Create a private token the first time the server starts.
  }
  const created = { token: randomToken(), created_at: new Date().toISOString() };
  fs.writeFileSync(COMPANION_FILE, JSON.stringify(created, null, 2));
  return created;
}

const companionConfig = loadCompanionConfig();

function tokenFromRequest(req) {
  const header = String(req.headers.authorization || "");
  const bearer = header.replace(/^Bearer\s+/i, "").trim();
  return bearer || String(req.query.token || "").trim();
}

function tokenMatches(given) {
  const expected = companionConfig.token || "";
  if (!given || !expected || given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i += 1) {
    diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

function requireToken(req, res) {
  if (tokenMatches(tokenFromRequest(req))) return true;
  res.status(401).json({ error: "invalid_token" });
  return false;
}

function safeSlug(slug) {
  const clean = String(slug || "series").replace(/[^a-z0-9_-]/gi, "_").slice(0, 80);
  return clean || "series";
}

/** Where a series is kept. Only a snapshot creates the folder. */
function seriesDir(slug) {
  return path.join(DATA_DIR, "live", safeSlug(slug));
}

function readJson(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (_) {
    return fallback;
  }
}

/**
 * Edits made on the website that the plugin has not taken in yet. Its snapshots do
 * not contain them, so they are replayed on each one until it acknowledges them.
 */
function editsPath(dir, slug) {
  return path.join(dir, `${slug}.edits.json`);
}

function pendingEdits(dir, slug) {
  const saved = readJson(editsPath(dir, slug), []);
  return Array.isArray(saved) ? saved : [];
}

/** Written next to the file, then swapped in: a reader never sees half a file. */
function saveFile(filePath, text) {
  const temporary = `${filePath}.tmp`;
  fs.writeFileSync(temporary, text);
  fs.renameSync(temporary, filePath);
}

function saveState(dir, state) {
  saveFile(path.join(dir, "state.json"), JSON.stringify(state, null, 2));
  saveFile(path.join(DATA_DIR, "live", "latest.json"), JSON.stringify(state));
}

/**
 * The family tree and the sheets are one version in two files, in current/<version>/. Both are
 * written to a new folder; state.json then names it (`files`), in the same step as the new
 * revision. Whenever the server stops, state.json points to a complete pair.
 */
const PAIR_NAME = /^r\d+-[a-z0-9]+$/;

function pairNames(dir) {
  try {
    return fs.readdirSync(path.join(dir, "current")).filter((name) => PAIR_NAME.test(name));
  } catch (_) {
    return [];
  }
}

/** The folder of the current pair. Before it had its own, it was in the folder of the series. */
function pairDir(dir, state) {
  const names = pairNames(dir);
  if (names.includes(state?.files)) return path.join(dir, "current", state.files);
  // state.json was lost: the newest pair is better than none
  const written = (name) => parseInt(name.split("-")[1], 36);
  if (!state?.files && !state?.revision && names.length) {
    return path.join(dir, "current", names.sort((a, b) => written(a) - written(b)).pop());
  }
  return dir;
}

/** @returns {{ged: string|null, sidecar: object|null}} */
function readPair(dir, slug, state) {
  const folder = pairDir(dir, state);
  let ged = null;
  try {
    ged = fs.readFileSync(path.join(folder, `${slug}.ged`), "utf8");
  } catch (_) {
    // No snapshot yet
  }
  return { ged, sidecar: readJson(path.join(folder, `${slug}.xray.json`), null) };
}

/** @returns {string} the name to put in state.files: until then, the previous pair stays current */
function savePair(dir, slug, revision, { ged, sidecar }) {
  const parent = path.join(dir, "current");
  const name = `r${revision}-${Date.now().toString(36)}`;
  const temporary = path.join(parent, `${name}.tmp`);
  fs.mkdirSync(temporary, { recursive: true });
  // Flushed to the disk first, so that a power cut cannot leave the name without the content
  fs.writeFileSync(path.join(temporary, `${slug}.ged`), ged, { flush: true });
  fs.writeFileSync(path.join(temporary, `${slug}.xray.json`), JSON.stringify(sidecar, null, 2), { flush: true });
  fs.renameSync(temporary, path.join(parent, name));
  return name;
}

/** Once state.json names the new pair, the others are of no use: history/ keeps the versions. */
function dropOldPairs(dir, slug, files) {
  if (!pairNames(dir).includes(files)) return;
  const parent = path.join(dir, "current");
  try {
    fs.readdirSync(parent)
      .filter((name) => name !== files && PAIR_NAME.test(name.replace(/\.tmp$/, "")))
      .forEach((name) => fs.rmSync(path.join(parent, name), { recursive: true, force: true }));
    [`${slug}.ged`, `${slug}.xray.json`].forEach((name) => fs.rmSync(path.join(dir, name), { force: true }));
  } catch (error) {
    console.error("Could not remove an old pair of files:", error.message);
  }
}

/**
 * The same sidecar always gives the same text: the plugin stamps each one with the time it
 * was sent, and writes keys and link labels in no fixed order.
 */
function sidecarFingerprint(sidecar) {
  const sorted = (value) => {
    if (Array.isArray(value)) return value.map(sorted);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]));
  };
  const { exported_at, ...content } = sidecar || {};
  const plain = sorted(content);
  if (Array.isArray(plain.pair_labels)) {
    plain.pair_labels = plain.pair_labels.map((label) => JSON.stringify(label)).sort();
  }
  return JSON.stringify(plain);
}

/** Edits the plugin received but could not apply. Kept until the reader dismisses them. */
function rejectedPath(dir, slug) {
  return path.join(dir, `${slug}.rejected.json`);
}

function rejectedEdits(dir, slug) {
  const saved = readJson(rejectedPath(dir, slug), []);
  return Array.isArray(saved) ? saved : [];
}

/** When each series' tablet last called, by slug. Polls are too frequent to save each one. */
const tabletSeen = new Map();

function withTablet(state) {
  return { ...state, tablet_seen_at: tabletSeen.get(state.series_slug) || state.tablet_seen_at || null };
}

function noteTablet(slug) {
  tabletSeen.set(slug, new Date().toISOString());
  return tabletSeen.get(slug);
}

const HISTORY_SIZE = 10;
const HISTORY_INTERVAL_MS = 60 * 60 * 1000;
const HISTORY_NAME = /^\d{8}T\d{6}Z-r\d+$/;

/** Names of the kept versions, oldest first. */
function historyNames(dir) {
  try {
    const revision = (name) => Number(name.split("-r")[1]);
    return fs
      .readdirSync(path.join(dir, "history"))
      .filter((name) => HISTORY_NAME.test(name))
      .sort((a, b) => a.slice(0, 16).localeCompare(b.slice(0, 16)) || revision(a) - revision(b));
  } catch (_) {
    return [];
  }
}

function countPeople(ged) {
  return (String(ged || "").match(/^\s*0\s+@[^@]+@\s+INDI\b/gm) || []).length;
}

/**
 * Keep the files about to be replaced, in history/<time>-r<revision>/. Reading changes them
 * every few minutes, so one an hour is enough; when many people disappear at once, the
 * fuller version is always kept.
 * @returns {boolean} false when the version should have been kept and could not be
 */
function archiveVersion(dir, slug, state, nextGed, { always = false } = {}) {
  try {
    const folder = pairDir(dir, state);
    const people = countPeople(readPair(dir, slug, state).ged);
    if (!people) return true;
    const history = path.join(dir, "history");
    fs.mkdirSync(history, { recursive: true });
    const newest = historyNames(dir).pop();
    const recent =
      newest && Date.now() - fs.statSync(path.join(history, newest)).mtimeMs < HISTORY_INTERVAL_MS;
    if (!always && recent && countPeople(nextGed) >= people * 0.9) return true;

    const stamp = new Date().toISOString().replace(/[-:]|\.\d+/g, "");
    const target = path.join(history, `${stamp}-r${Number(state.revision || 0)}`);
    const temporary = `${target}.tmp`;
    fs.rmSync(temporary, { recursive: true, force: true });
    fs.mkdirSync(temporary);
    [[folder, `${slug}.ged`], [folder, `${slug}.xray.json`], [dir, "state.json"]].forEach(([from, name]) => {
      if (fs.existsSync(path.join(from, name))) fs.copyFileSync(path.join(from, name), path.join(temporary, name));
    });
    fs.renameSync(temporary, target);
    historyNames(dir).slice(0, -HISTORY_SIZE).forEach((name) => {
      fs.rmSync(path.join(history, name), { recursive: true, force: true });
    });
    return true;
  } catch (error) {
    // Losing one copy must not stop the tablet from syncing
    console.error("Could not keep the previous version:", error.message);
    return false;
  }
}

function withEdits(ged, sidecar, edits) {
  if (!edits.length) return { ged, sidecar, complete: true };
  const doc = GedPatch.parse(ged);
  const complete = GedPatch.applyEdits(doc, sidecar, edits);
  return { ged: GedPatch.stringify(doc), sidecar, complete };
}

/** Why the tablet refused an edit. After a change on both sides, it names the fields it kept and their values. */
function refusal(item) {
  const out = { reason: item.reason || "error" };
  if (Array.isArray(item.fields)) out.refused_fields = item.fields.map(String).slice(0, 30);
  if (item.values && typeof item.values === "object") out.tablet_values = item.values;
  return out;
}

const listOf = (value) => (Array.isArray(value) ? value : value && typeof value === "object" ? Object.values(value) : []);

/** Names the event the reader is at: the last one that the sheets hold for the chapter. */
function readingEvent(sidecar, book, chapter) {
  const volume = listOf(sidecar?.books).find((item) => Number(item?.index) === book);
  const entry = listOf(volume?.chapters).find((item) => Number(item?.chapter_index) === chapter);
  const moments = listOf(entry?.narrative?.moments);
  const last = moments[moments.length - 1];
  return [book, chapter, moments.length, last?.at || "", typeof last?.label === "string" ? last.label : ""].join("|");
}

const READ_PEOPLE_MAX = 12;

/**
 * The people named on the pages read since the current event began, the latest last. They only
 * complete the people of the event: another event or chapter starts again with an empty list.
 * `page_people` is missing when the tablet has not searched the text, which changes nothing.
 * `page_people_gone`: those whose last name on the page the reader has just taken away.
 */
function readPeople(previous, sidecar, book, chapter, { page_people: named, page_people_gone: gone }) {
  const event = readingEvent(sidecar, book, chapter);
  const before = previous.read_people?.event === event ? listOf(previous.read_people.ids) : [];
  const page = Array.isArray(named)
    ? named.filter((id) => typeof id === "string" && /^@?[A-Za-z0-9_-]{1,40}@?$/.test(id))
    : [];
  const ids = [...new Set([...before.filter((id) => !page.includes(id) && !listOf(gone).includes(id)), ...page])].slice(-READ_PEOPLE_MAX);
  return { event, ids };
}

app.post("/api/live/sync", (req, res) => {
  if (!requireToken(req, res)) return;
  const body = req.body || {};
  const series = String(body.series_slug || body.series_name || "").trim();
  if (!series) {
    // The page follows the last series that spoke: a nameless one would blank it
    console.warn("Refused a message without a series name");
    return res.status(422).json({ error: "missing_series" });
  }
  const slug = safeSlug(series);
  const dir = seriesDir(slug);
  const gedName = `${slug}.ged`;
  const sideName = `${slug}.xray.json`;
  const previous = readJson(path.join(dir, "state.json"), { revision: 0 });
  const current = readPair(dir, slug, previous);
  const mode = String(body.mode || "snapshot");
  const seenAt = noteTablet(slug);

  if (mode === "position") {
    if (current.ged === null && !rowsHold({ series_slug: slug, book_index: Number(body.book_index || previous.book_index || 0) })) {
      return res.status(409).json({ error: "need_snapshot" });
    }
    const bookIndex = Number(body.book_index || previous.book_index || 0);
    const chapterIndex = Number(body.chapter_index ?? previous.chapter_index ?? 0);
    // The chapter the files were made for; before that was recorded, the last known position.
    const held = previous.snapshot_at
      ? { book: previous.snapshot_book, chapter: previous.snapshot_chapter }
      : { book: previous.book_index, chapter: previous.chapter_index };
    const state = {
      ...previous,
      format: "xray-character-map-bundle",
      series_slug: slug,
      series_name: body.series_name || previous.series_name || slug,
      tablet_seen_at: seenAt,
      book_index: Number(body.book_index || previous.book_index || 0),
      chapter_index: body.chapter_index == null || body.chapter_index === ""
        ? Number(previous.chapter_index || 0)
        : Number(body.chapter_index),
      page: Number(body.page || 0),
      ch_start_page: Number(body.ch_start_page || previous.ch_start_page || 0) || null,
      ch_end_page: Number(body.ch_end_page || previous.ch_end_page || 0) || null,
      chapter_pct:
        body.chapter_pct == null || body.chapter_pct === ""
          ? previous.chapter_pct ?? null
          : Number(body.chapter_pct),
      book_title: body.book_title || previous.book_title || "",
      ged: gedName,
      sidecar: sideName,
      revision: Number(previous.revision || 0),
      position_updated_at: new Date().toISOString(),
      updated_at: previous.updated_at || new Date().toISOString(),
      read_people: previous.read_people,
      snapshot_pending:
        !previous.restored &&
        (Boolean(body.snapshot_pending) ||
          bookIndex !== Number(held.book || 0) ||
          chapterIndex !== Number(held.chapter ?? 0)),
    };
    // The people named start again with each event, as the page shows it
    const shown = tryPageFromRows(dir, slug, state)?.sidecar || current.sidecar;
    state.read_people = readPeople(previous, shown, bookIndex, chapterIndex, body);
    saveState(dir, state);
    return res.json({ ok: true, mode: "position", state, rows_waiting: hasNews() });
  }

  if (!body.ged || typeof body.ged !== "string") {
    return res.status(400).json({ error: "missing_ged" });
  }
  // A new book may start with nobody in it, but a tree with people never becomes empty
  if (!countPeople(body.ged) && countPeople(current.ged)) {
    console.warn(`Refused an empty snapshot for ${slug}`);
    return res.status(422).json({ error: "empty_snapshot" });
  }
  fs.mkdirSync(dir, { recursive: true });
  const queued = pendingEdits(dir, slug);
  const applied = Number(body.applied_edits || 0);
  const pending = queued.filter((edit) => Number(edit.id) > applied);
  const next = withEdits(body.ged, body.sidecar || {}, pending);
  // The reader put an earlier version back: the tablet's data waits until they resume
  const restored = previous.restored || null;
  const unchanged =
    Boolean(restored) ||
    (current.ged === next.ged && sidecarFingerprint(current.sidecar) === sidecarFingerprint(next.sidecar));
  const failed = new Map(
    (Array.isArray(body.failed_edits) ? body.failed_edits : []).map((item) => [Number(item.id), item])
  );
  const refused = queued.filter((edit) => Number(edit.id) <= applied && failed.has(Number(edit.id)));
  const rejected = rejectedEdits(dir, slug);
  if (refused.length) {
    refused.forEach((edit) =>
      rejected.push({ ...edit, ...refusal(failed.get(Number(edit.id))), rejected_at: seenAt })
    );
    saveFile(rejectedPath(dir, slug), JSON.stringify(rejected.slice(-50), null, 2));
  }
  if (pending.length !== queued.length) {
    saveFile(editsPath(dir, slug), JSON.stringify(pending, null, 2));
  }
  const revision = Number(previous.revision || 0) + (unchanged ? 0 : 1);
  let { files } = previous;
  if (!unchanged) {
    archiveVersion(dir, slug, previous, next.ged);
    files = savePair(dir, slug, revision, next);
  }
  const state = {
    format: "xray-character-map-bundle",
    series_slug: slug,
    series_name: body.series_name || slug,
    book_index: Number(body.book_index || 0),
    chapter_index: Number(body.chapter_index ?? 0),
    page: Number(body.page || 0),
    ch_start_page: Number(body.ch_start_page || 0) || null,
    ch_end_page: Number(body.ch_end_page || 0) || null,
    chapter_pct:
      body.chapter_pct == null || body.chapter_pct === ""
        ? null
        : Number(body.chapter_pct),
    book_title: body.book_title || "",
    ged: gedName,
    sidecar: sideName,
    files,
    revision,
    updated_at: unchanged
      ? previous.updated_at || new Date().toISOString()
      : new Date().toISOString(),
    position_updated_at: new Date().toISOString(),
    // What the files hold, and when the tablet last confirmed it, changed or not.
    snapshot_at: restored ? previous.snapshot_at : seenAt,
    snapshot_book: Number((restored ? previous.snapshot_book : body.book_index) || 0),
    snapshot_chapter: Number((restored ? previous.snapshot_chapter : body.chapter_index) ?? 0),
    restored,
    show_place: previous.show_place || null,
    read_people: readPeople(
      previous,
      unchanged ? current.sidecar : next.sidecar,
      Number(body.book_index || 0),
      Number(body.chapter_index ?? 0),
      body
    ),
    tablet_seen_at: seenAt,
    sync_requested_at: null,
    snapshot_pending: false,
    pending_edits: pending.length,
    rejected_edits: Math.min(rejected.length, 50),
  };
  saveState(dir, state);
  dropOldPairs(dir, slug, files);
  res.json({ ok: true, mode: "snapshot", state, rows_waiting: hasNews() });
});

app.post("/api/live/write-ged-chapter", (req, res) => {
  if (!requireToken(req, res)) return;
  const body = req.body || {};
  const filePath = body.path || "";
  const ged = body.ged || "";
  if (!filePath || !ged) {
    return res.status(400).json({ error: "missing_path_or_ged" });
  }
  const target = libraryPath(filePath);
  if (!target) {
    return res.status(403).json({ error: "path_outside_ged" });
  }
  if (!target.endsWith(".ged")) {
    return res.status(400).json({ error: "not_a_ged_file" });
  }
  try {
    saveFile(target, ged);
    res.json({ ok: true, path: filePath });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/live/edit", (req, res) => {
  if (!requireToken(req, res)) return;
  const body = req.body || {};
  const slug = safeSlug(body.series_slug || body.series_name || "series");
  const dir = seriesDir(slug);
  const gedName = `${slug}.ged`;
  const sideName = `${slug}.xray.json`;
  const { version, version_synced, version_source, version_at, has_unsynced_edits, ...previous } =
    readJson(path.join(dir, "state.json"), { revision: 0 }); // counters of older versions are dropped
  if (!Array.isArray(body.edits) || !body.edits.length) {
    return res.status(400).json({ error: "nothing_to_edit" });
  }
  if (tryPageFromRows(dir, slug, previous)) {
    const { writePageEdits } = require("./model/edits.js");
    const place = placeOf(made.tables, previous); // what the page shows
    return withLibrary(res, (store) => {
      writePageEdits(store, place, body.edits);
      return { ok: true, state: previous };
    });
  }
  const current = readPair(dir, slug, previous);
  if (current.ged === null) return res.status(400).json({ error: "nothing_to_edit" });
  const queued = pendingEdits(dir, slug);
  const next = withEdits(current.ged, current.sidecar || {}, body.edits);
  if (!next.complete) return res.status(409).json({ error: "missing_person" });
  // Clock-based, so ids keep growing even if this file is ever lost
  let id = Math.max(Date.now(), ...queued.map((edit) => Number(edit.id) + 1));
  body.edits.forEach((edit) => queued.push({ ...edit, id: id++ }));
  saveFile(editsPath(dir, slug), JSON.stringify(queued, null, 2));

  archiveVersion(dir, slug, previous, next.ged);
  const revision = Number(previous.revision || 0) + 1;
  const files = savePair(dir, slug, revision, next);
  const state = {
    ...previous,
    format: "xray-character-map-bundle",
    series_slug: slug,
    series_name: body.series_name || previous.series_name || slug,
    ged: gedName,
    sidecar: sideName,
    files,
    revision,
    updated_at: new Date().toISOString(),
    pending_edits: queued.length,
  };
  saveState(dir, state);
  dropOldPairs(dir, slug, files);
  res.json({ ok: true, state });
});

/**
 * The server cannot call the tablet. It leaves a note instead, which the plugin finds in the
 * next answer it gets, and clears by sending a snapshot.
 */
app.post("/api/live/request-sync", (req, res) => {
  if (!requireToken(req, res)) return;
  const slug = safeSlug((req.body || {}).series_slug);
  const dir = path.join(DATA_DIR, "live", slug);
  const state = readJson(path.join(dir, "state.json"), null);
  if (!state) return res.status(404).json({ error: "no_state" });
  state.sync_requested_at = new Date().toISOString();
  saveState(dir, state);
  res.json({ ok: true, state: withTablet(state) });
});

app.get("/api/live/edits", (req, res) => {
  if (!requireToken(req, res)) return;
  const slug = safeSlug(req.query.series_slug);
  const dir = path.join(DATA_DIR, "live", slug);
  res.json({ pending: pendingEdits(dir, slug), rejected: rejectedEdits(dir, slug) });
});

app.post("/api/live/edits/dismiss", (req, res) => {
  if (!requireToken(req, res)) return;
  const slug = safeSlug((req.body || {}).series_slug);
  const dir = path.join(DATA_DIR, "live", slug);
  const state = readJson(path.join(dir, "state.json"), null);
  if (!state) return res.status(404).json({ error: "no_state" });
  // One entry, or the whole list
  const ids = Array.isArray(req.body.ids) ? req.body.ids.map(Number) : null;
  const left = ids ? rejectedEdits(dir, slug).filter((edit) => !ids.includes(Number(edit.id))) : [];
  if (left.length) saveFile(rejectedPath(dir, slug), JSON.stringify(left, null, 2));
  else if (fs.existsSync(rejectedPath(dir, slug))) fs.unlinkSync(rejectedPath(dir, slug));
  state.rejected_edits = left.length;
  saveState(dir, state);
  res.json({ ok: true });
});

/** The versions a series can go back to, newest first. */
app.get("/api/live/history", (req, res) => {
  if (!requireToken(req, res)) return;
  const slug = safeSlug(req.query.series_slug);
  const dir = seriesDir(slug);
  const versions = historyNames(dir).reverse().map((id) => {
    const folder = path.join(dir, "history", id);
    const state = readJson(path.join(folder, "state.json"), {});
    let people = 0;
    try {
      people = countPeople(fs.readFileSync(path.join(folder, `${slug}.ged`), "utf8"));
    } catch (_) {
      // Listed with nobody in it, which the restore refuses
    }
    return {
      id,
      saved_at: state.snapshot_at || state.updated_at || null,
      book_index: Number(state.snapshot_book ?? state.book_index ?? 0),
      chapter_index: Number(state.snapshot_chapter ?? state.chapter_index ?? 0),
      people,
    };
  });
  const daily = dailyCopies.list().filter((copy) => copy.series_slug === slug).map(({ id, saved_at, book_index, chapter_index, people }) => ({ id, saved_at, book_index, chapter_index, people }));
  res.json({ versions: [...daily, ...versions] });
});

/**
 * Put an earlier version back. The tablet would replace it at its next snapshot, so its data
 * is set aside until the reader resumes. Edits it has not confirmed are kept.
 */
app.post("/api/live/history/restore", (req, res) => {
  if (!requireToken(req, res)) return;
  const slug = safeSlug((req.body || {}).series_slug);
  const dir = seriesDir(slug);
  const id = String((req.body || {}).id || "");
  const previous = readJson(path.join(dir, "state.json"), null);
  if (!previous || !historyNames(dir).includes(id)) return res.status(404).json({ error: "no_version" });
  const folder = path.join(dir, "history", id);
  let ged = "";
  try {
    ged = fs.readFileSync(path.join(folder, `${slug}.ged`), "utf8");
  } catch (_) {
    // Refused below
  }
  if (!countPeople(ged)) return res.status(422).json({ error: "empty_version" });
  const saved = readJson(path.join(folder, "state.json"), {});
  const next = withEdits(ged, readJson(path.join(folder, `${slug}.xray.json`), {}), pendingEdits(dir, slug));
  if (!archiveVersion(dir, slug, previous, next.ged, { always: true })) {
    return res.status(500).json({ error: "current_version_not_saved" });
  }
  const revision = Number(previous.revision || 0) + 1;
  const files = savePair(dir, slug, revision, next);
  const now = new Date().toISOString();
  const savedAt = saved.snapshot_at || saved.updated_at || null;
  const state = {
    ...previous,
    files,
    revision,
    updated_at: now,
    snapshot_at: savedAt || now,
    snapshot_book: Number(saved.snapshot_book ?? saved.book_index ?? 0),
    snapshot_chapter: Number(saved.snapshot_chapter ?? saved.chapter_index ?? 0),
    snapshot_pending: false,
    sync_requested_at: null,
    restored: { id, saved_at: savedAt, at: now },
  };
  saveState(dir, state);
  dropOldPairs(dir, slug, files);
  res.json({ ok: true, state: withTablet(state) });
});

/** Follow the tablet again, and ask it for everything it has. */
app.post("/api/live/history/resume", (req, res) => {
  if (!requireToken(req, res)) return;
  const dir = seriesDir(safeSlug((req.body || {}).series_slug));
  const state = readJson(path.join(dir, "state.json"), null);
  if (!state) return res.status(404).json({ error: "no_state" });
  state.restored = null;
  state.sync_requested_at = new Date().toISOString();
  saveState(dir, state);
  res.json({ ok: true, state: withTablet(state) });
});

app.get("/api/live/sync/updated", (req, res) => {
  if (!requireToken(req, res)) return;
  const slug = safeSlug(req.query.series_slug || req.query.series_name || "series");
  const dir = seriesDir(slug);
  const state = readJson(path.join(dir, "state.json"), null);
  if (!state) return res.status(404).json({ error: "no_state" });
  if (req.query.edits_only === "1") {
    noteTablet(slug); // only the plugin asks this
    return res.json({
      sync_requested: Boolean(state.sync_requested_at),
      ok: true,
      series_slug: slug,
      revision: Number(state.revision || 0),
      edits: pendingEdits(dir, slug),
    });
  }
  const { ged, sidecar } = readPair(dir, slug, state);
  if (ged === null) return res.status(404).json({ error: "no_ged" });
  const contentHash = crypto.createHash("sha256").update(ged + JSON.stringify(sidecar)).digest("hex");
  res.json({ ok: true, series_slug: slug, ged, sidecar, revision: Number(state.revision || 0), content_hash: contentHash });
});

/** When a page last asked for the state: tells the tablet whether one is open. */
let pageSeenAt = 0;
const PAGE_OPEN_MS = 15000;

/** The place of a request, with only the fields the map uses, or null when it cannot be shown. */
function readPlace(raw) {
  if (!raw || typeof raw !== "object") return null;
  const text = (value, max) => (typeof value === "string" ? value.trim().slice(0, max) : "");
  const number = (value) => (value === null || value === undefined || value === "" ? NaN : Number(value));
  const place = {
    name: text(raw.name, 200),
    aliases: (Array.isArray(raw.aliases) ? raw.aliases : []).slice(0, 50).map((alias) => text(alias, 200)).filter(Boolean),
    description: text(raw.description, 4000),
    lat: number(raw.lat),
    lon: number(raw.lon),
    geo_accuracy_km: Math.max(0, number(raw.geo_accuracy_km) || 0),
    geo_status: text(raw.geo_status, 40),
    wikipedia_title: text(raw.wikipedia_title, 300),
    wikipedia_url: text(raw.wikipedia_url, 1000),
    wikipedia_lang: text(raw.wikipedia_lang, 20),
  };
  return place.name && Math.abs(place.lat) <= 90 && Math.abs(place.lon) <= 180 ? place : null;
}

/** The reader asked on the tablet to see a place on the map: the open page finds it in the state. */
app.post("/api/live/show-place", (req, res) => {
  if (!requireToken(req, res)) return;
  const body = req.body || {};
  const dir = seriesDir(body.series_slug || body.series_name);
  const state = readJson(path.join(dir, "state.json"), null);
  if (!state) return res.status(404).json({ error: "no_state" });
  const place = readPlace(body.place);
  if (!place) return res.status(400).json({ error: "bad_place" });
  const now = Date.now();
  state.show_place = { ...place, id: now, at: new Date(now).toISOString() };
  saveState(dir, state);
  res.json({ ok: true, page_open: now - pageSeenAt < PAGE_OPEN_MS });
});

app.get("/api/live/state", (req, res) => {
  if (!requireToken(req, res)) return;
  pageSeenAt = Date.now();
  const latest = readJson(path.join(DATA_DIR, "live", "latest.json"), null);
  if (!latest) return res.json({ state: null });
  const state = withTablet(readJson(path.join(seriesDir(latest.series_slug), "state.json"), latest));
  // Its age by this clock: the page may be on a device whose clock is wrong
  if (state.show_place) state.show_place.age_ms = Date.now() - Number(state.show_place.id);
  const page = tryPageFromRows(seriesDir(latest.series_slug), latest.series_slug, state);
  if (page) Object.assign(state, { revision: page.revision, from_rows: true });
  res.json({ state });
});

/** The family tree and the sheets of one revision, together: two requests could straddle an update. */
app.get("/api/live/bundle", (req, res) => {
  if (!requireToken(req, res)) return;
  const slug = safeSlug(req.query.series_slug);
  const dir = seriesDir(slug);
  const state = readJson(path.join(dir, "state.json"), null);
  res.setHeader("Cache-Control", "no-store");
  const made = tryPageFromRows(dir, slug, state);
  if (made) return sendText(req, res, "application/json", made.text, (made.packed ||= zlib.gzipSync(made.text)));
  const { ged, sidecar } = readPair(dir, slug, state);
  if (!state || ged === null) return res.status(404).json({ error: "missing" });
  return sendText(req, res, "application/json", JSON.stringify({ revision: Number(state.revision || 0), ged, sidecar }));
});

/** The family tree for other programs, at the place of the reader or at the end of a chapter reached. */
app.get("/api/live/export.ged", (req, res) => {
  if (!requireToken(req, res)) return;
  const slug = safeSlug(req.query.series_slug);
  const state = readJson(path.join(seriesDir(slug), "state.json"), null);
  if (!state || !rowsHold(state)) return res.status(404).json({ error: "missing" });
  const here = { book: Number(state.book_index), chapter: Number(state.chapter_index) };
  const book = Number(req.query.book || here.book);
  const chapter = Number(req.query.chapter ?? here.chapter);
  if (book > here.book || (book === here.book && chapter > here.chapter)) return res.status(403).json({ error: "not_reached" });
  const isHere = book === here.book && chapter === here.chapter;
  const place = placeOf(rowsNow(), isHere ? state : { ...state, book_index: book, chapter_index: chapter, chapter_pct: 1 });
  if (!place) return res.status(404).json({ error: "missing" });
  const { View } = require("./model/view.js");
  const { pageOf } = require("./model/page.js");
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${slug}-${book}-${chapter}.ged"`);
  res.send(pageOf(new View(rowsNow(), place)).ged);
});

/** One earlier version, to look at. */
app.get("/api/live/history/version", (req, res) => {
  if (!requireToken(req, res)) return;
  const slug = safeSlug(req.query.series_slug);
  const dir = seriesDir(slug);
  const id = String(req.query.id || "");
  const copy = dailyCopies.open(id);
  const place = copy && placeOf(copy.tables, copy.state);
  if (place) {
    const { View } = require("./model/view.js");
    const { pageOf } = require("./model/page.js");
    const { series_name, book_index, chapter_index } = copy.state;
    return sendText(req, res, "application/json", JSON.stringify({ ...pageOf(new View(copy.tables, place)), state: { series_name, book_index, chapter_index } }));
  }
  if (!historyNames(dir).includes(id)) return res.status(404).json({ error: "no_version" });
  const folder = path.join(dir, "history", id);
  const { series_name, book_index, chapter_index, snapshot_book, snapshot_chapter } = readJson(path.join(folder, "state.json"), {});
  res.setHeader("Cache-Control", "no-store");
  res.json({
    ged: fs.readFileSync(path.join(folder, `${slug}.ged`), "utf8"),
    sidecar: readJson(path.join(folder, `${slug}.xray.json`), null),
    state: { series_name, book_index: snapshot_book ?? book_index, chapter_index: snapshot_chapter ?? chapter_index },
  });
});

/**
 * The rows of the tablet's library, kept beside the files the page reads. No page uses them yet, and
 * none may receive them as they are: they hold chapters the reader has not reached.
 */
let library = null;
function openLibrary() {
  if (!library) {
    const { Store } = require("./model/store.js");
    library = new Store(path.join(DATA_DIR, "library.sqlite"));
  }
  return library;
}

/** Whatever goes wrong here, the tablet and the page go on with the files. */
function withLibrary(res, use) {
  try {
    res.json(use(openLibrary()));
  } catch (error) {
    const status = error.status || 500;
    const code = error.status ? error.code : "library_unavailable";
    console.warn(`Rows of the library refused: ${code}`);
    res.status(status).json({ error: code, ...(status === 409 && { held: library.held() }) });
  }
}

app.get("/api/live/rows", (req, res) => {
  if (!requireToken(req, res)) return;
  withLibrary(res, (store) => ({ ...store.answer(), ...(isPackageOver() && { package: false }) }));
});

app.post("/api/live/rows", (req, res) => {
  if (!requireToken(req, res)) return;
  withLibrary(res, (store) => {
    const answer = store.receive(req.body);
    if (answer.held) noteRowsReceived();
    return { ok: true, ...answer };
  });
});

/**
 * Whether the tablet can stop making its files: the page uses the rows, and they say the two things
 * that only the files said before, whom a chapter names and where in it its moments are. Without this
 * the chapter being read would be almost empty. Should the rows be lost, the files come back.
 */
function isPackageOver() {
  const state = readJson(path.join(DATA_DIR, "live", "latest.json"), null);
  if (!state || !rowsHold(state)) return false;
  const { housekeeping, event } = rowsNow();
  return housekeeping.some((row) => row.key === "named") && event.some((row) => row.part_of && row.known_at < 1);
}

/** The rows are all the page needs: what it waited for from the tablet has come. */
function noteRowsReceived() {
  if (!PAGE_FROM_ROWS) return;
  const { slug, state } = latestState();
  if (!state || !rowsHold(state)) return;
  saveState(seriesDir(slug), {
    ...state,
    snapshot_at: new Date().toISOString(),
    snapshot_book: state.book_index,
    snapshot_chapter: state.chapter_index,
    snapshot_pending: false,
    sync_requested_at: null,
  });
}

/** What the website wrote and the tablet does not hold yet. */
app.post("/api/live/rows/news", (req, res) => {
  if (!requireToken(req, res)) return;
  withLibrary(res, (store) => store.news(req.body));
});

/** Tells the tablet, in the answers it gets anyway, that there is something to ask for. */
function hasNews() {
  try {
    return openLibrary().isWaited;
  } catch (_) {
    return false; // the page and the package never depend on the library
  }
}

/**
 * Step E: the page is made from the rows, and edits are rows. Off until it is decided: the page then
 * reads the files of the tablet.
 */
const PAGE_FROM_ROWS = process.env.COMPANION_PAGE_FROM_ROWS === "1";

/** Where the reader is. Null when the rows do not hold this book. */
function placeOf(tables, state) {
  const volume = tables.book.find((one) => one.series_id === state.series_slug && Number(one.series_number) === Number(state.book_index));
  const story = volume && tables.story.find((one) => one.book_id === volume.id);
  return story ? { story: story.id, chapter: Number(state.chapter_index), at: shareRead(state) } : null;
}

function shareRead({ chapter_pct: share, page, ch_start_page: from, ch_end_page: to }) {
  const read = Number.isFinite(share) ? share : from && to > from ? (page - from) / (to - from) : 0;
  return read >= 0.95 ? 1 : Math.max(0, read); // the last page of a chapter ends it
}

/** The tables, read again only when something was written. */
function rowsNow() {
  const store = openLibrary();
  if (made.changes !== store.changes) made = { key: "", tables: store.tables(), changes: store.changes, page: null };
  return made.tables;
}

const { backups } = require("./model/backups.js");
const dailyCopies = backups(path.join(DATA_DIR, "backups"));

/** A failure here is said, and stops nothing. */
function backUpLibrary() {
  if (!PAGE_FROM_ROWS) return;
  try {
    const { slug, state } = latestState();
    if (!state || !rowsHold(state)) return;
    const page = tryPageFromRows(seriesDir(slug), slug, state);
    const { series_name, book_index, chapter_index, chapter_pct } = state;
    dailyCopies.makeDaily(openLibrary(), () => ({ series_slug: slug, series_name, book_index, chapter_index, chapter_pct, people: page ? countPeople(JSON.parse(page.text).ged) : 0 }));
  } catch (error) {
    console.error(`No copy of the library today: ${error.code || error.message}`);
  }
}

/** The series that spoke last, and where its reader is. */
function latestState() {
  const { series_slug: slug } = readJson(path.join(DATA_DIR, "live", "latest.json"), {});
  return { slug, state: slug ? readJson(path.join(seriesDir(slug), "state.json"), null) : null };
}

/** Whether the page can do without the files of the tablet for this book. */
function rowsHold(state) {
  try {
    return PAGE_FROM_ROWS && Boolean(placeOf(rowsNow(), state));
  } catch (_) {
    return false;
  }
}

/**
 * The last point of the chapter where something was told, at or before the reader's. Most pages turned
 * tell nothing new: the page is then the same, and is not made again.
 */
function lastPlaceTold({ story, chapter, at }) {
  const points = (made.points ||= new Map());
  const key = `${story}|${chapter}`;
  if (!points.has(key)) {
    const told = Object.values(made.tables).flatMap((rows) => rows.filter((row) => row.known_story === story && row.known_chapter === chapter).map((row) => row.known_at));
    points.set(key, [...new Set([0, ...told])].sort((a, b) => a - b));
  }
  return points.get(key).filter((point) => point <= at).at(-1);
}

let made = { key: "", tables: null, changes: -1, page: null };
/**
 * What the page shows, from the rows: its revision, its sidecar, and all of it as text. Null when they do not hold this
 * book yet: the page then reads the files.
 */
function pageFromRows(dir, slug, state) {
  const here = placeOf(rowsNow(), state);
  if (!here) return null;
  const place = { ...here, at: lastPlaceTold(here) };
  const key = JSON.stringify([slug, state.files, place]);
  if (made.key === key) return made.page;
  const { View } = require("./model/view.js");
  const { pageOf } = require("./model/page.js");
  // Only from an older tablet: newer ones say all of it in their rows
  const { sidecar } = readPair(dir, slug, state);
  const chapters = new Map(listOf(sidecar?.books).flatMap((book) => listOf(book.chapters).map((one) => [`${book.index}:${one.chapter_index}`, one])));
  const fromTablet = (book, chapter, isLocked) => {
    const { named, named_places, narrative } = chapters.get(`${book}:${chapter}`) || {};
    return { ...(named && { named }), ...(named_places && { named_places }), ...(isLocked && narrative && { narrative }) };
  };
  const page = pageOf(new View(made.tables, place), { fromTablet });
  page.sidecar.exported_at = sidecar?.exported_at || null;
  const revision = `rows-${crypto.createHash("sha1").update(JSON.stringify(page)).digest("hex").slice(0, 16)}`;
  made.key = key;
  made.page = { revision, sidecar: page.sidecar, text: JSON.stringify({ revision, ...page }) };
  return made.page;
}

/** Never stops the page: without the rows it goes on with the files. */
function tryPageFromRows(dir, slug, state) {
  // Edits of the old list go to the tablet first: one edit is never written both ways
  if (!PAGE_FROM_ROWS || !state || pendingEdits(dir, slug).length) return null;
  try {
    return pageFromRows(dir, slug, state);
  } catch (error) {
    console.error(`The page could not be made from the rows: ${error.code || error.name}`);
    return null;
  }
}

function getGedFiles(dir, fileList = []) {
  const files = fs.readdirSync(dir);
  files.forEach((file) => {
    const filePath = path.join(dir, file);
    const stat = fs.statSync(filePath);
    if (stat.isDirectory()) {
      getGedFiles(filePath, fileList);
    } else if (file.endsWith(".ged")) {
      fileList.push(`/ged/${path.relative(LIBRARY_DIR, filePath).split(path.sep).join("/")}`);
    }
  });
  return fileList;
}

function adbSerial() {
  return String(process.env.KOREADER_ADB_SERIAL || "").trim();
}

function adbArgs(extra) {
  const serial = adbSerial();
  return serial ? ["-s", serial, ...extra] : extra;
}

async function runAdb(extra, { timeout = 20000, encoding = "utf8" } = {}) {
  const { stdout, stderr } = await execFileAsync("adb", adbArgs(extra), {
    timeout,
    encoding,
    maxBuffer: 20 * 1024 * 1024,
  });
  return { stdout: stdout || "", stderr: stderr || "" };
}

function isAllowedTabletPath(filePath) {
  const p = String(filePath || "");
  if (!p.startsWith("/") || p.includes("\0") || p.includes("..")) return false;
  if (!/\.(ged|xray\.json)$/i.test(p)) return false;
  return TABLET_ROOTS.some((root) => p.startsWith(root));
}

async function listAdbDevices() {
  try {
    const { stdout } = await runAdb(["devices", "-l"], { timeout: 8000 });
    return stdout
      .split("\n")
      .slice(1)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [serial, state, ...rest] = line.split(/\s+/);
        return { serial, state, detail: rest.join(" ") };
      })
      .filter((d) => d.serial && d.state === "device");
  } catch (error) {
    return [];
  }
}

async function pickDevice() {
  const devices = await listAdbDevices();
  const wanted = adbSerial();
  if (wanted) {
    return devices.find((d) => d.serial === wanted) || null;
  }
  return devices[0] || null;
}

async function findTabletFiles(device) {
  const serial = device.serial;
  const roots = [
    "/sdcard/koreader/settings/xray",
    "/storage/emulated/0/koreader/settings/xray",
    "/sdcard/Download",
    "/sdcard/downloads",
    "/storage/emulated/0/Download",
  ];
  const found = new Map();
  const canonical = (filePath) =>
    String(filePath || "").replace(/^\/storage\/emulated\/0\//, "/sdcard/");
  for (const root of roots) {
    try {
      const { stdout } = await execFileAsync(
        "adb",
        ["-s", serial, "shell", `find '${root}' -type f \\( -name '*.ged' -o -name '*.xray.json' \\) 2>/dev/null`],
        { timeout: 20000, encoding: "utf8", maxBuffer: 5 * 1024 * 1024 }
      );
      String(stdout || "")
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => isAllowedTabletPath(line))
        .forEach((line) => {
          const key = canonical(line);
          if (!found.has(key) || line.startsWith("/sdcard/")) found.set(key, line.startsWith("/sdcard/") ? line : key);
        });
    } catch (_) {
      // Missing directory or find unsupported: skip this root.
    }
  }
  return [...found.values()].sort();
}

function sidecarPathForGed(gedPath) {
  return String(gedPath || "").replace(/\.ged$/i, ".xray.json");
}

async function readTabletFile(device, filePath) {
  const { stdout } = await execFileAsync(
    "adb",
    ["-s", device.serial, "exec-out", "cat", filePath],
    { timeout: 20000, encoding: "buffer", maxBuffer: 20 * 1024 * 1024 }
  );
  return stdout;
}

app.get("/ged", (req, res) => {
  try {
    const gedFiles = getGedFiles(LIBRARY_DIR);
    res.json(gedFiles);
  } catch (err) {
    res.status(500).send("Unable to scan directory");
  }
});

app.get("/ged/*", (req, res) => {
  const rel = req.params[0];
  const filePath = [rel, rel.replace(/^ged\//, "")]
    .map(libraryPath)
    .find((p) => p && fs.existsSync(p) && fs.statSync(p).isFile());
  if (!filePath) {
    return res.status(404).send("File not found");
  }
  res.sendFile(filePath);
});

app.get("/api/koreader/status", async (req, res) => {
  const devices = await listAdbDevices();
  const device = await pickDevice();
  res.json({
    helper: true,
    adb: devices.length > 0,
    device: device
      ? { serial: device.serial, detail: device.detail }
      : null,
    devices: devices.map((d) => ({ serial: d.serial, detail: d.detail })),
  });
});

app.get("/api/koreader/files", async (req, res) => {
  const device = await pickDevice();
  if (!device) {
    return res.status(503).json({
      error: "no_device",
      files: [],
    });
  }
  try {
    const paths = await findTabletFiles(device);
    const sidecars = new Set(paths.filter((p) => p.toLowerCase().endsWith(".xray.json")));
    const files = paths
      .filter((p) => p.toLowerCase().endsWith(".ged"))
      .map((gedPath) => {
        const sidecar = sidecarPathForGed(gedPath);
        return {
          path: gedPath,
          name: path.posix.basename(gedPath),
          sidecar: sidecars.has(sidecar) ? sidecar : null,
          exportKind: /\/xray\/series\/[^/]+\.ged$/i.test(gedPath)
            ? "xray-export"
            : "ged",
        };
      });
    res.json({
      device: { serial: device.serial, detail: device.detail },
      files,
    });
  } catch (error) {
    res.status(500).json({ error: error.message || "adb_list_failed", files: [] });
  }
});

app.get("/api/koreader/file", async (req, res) => {
  const filePath = String(req.query.path || "");
  if (!isAllowedTabletPath(filePath)) {
    return res.status(400).json({ error: "invalid_path" });
  }
  const device = await pickDevice();
  if (!device) {
    return res.status(503).json({ error: "no_device" });
  }
  try {
    const buf = await readTabletFile(device, filePath);
    if (!buf || !buf.length) {
      return res.status(404).json({ error: "empty_or_missing" });
    }
    if (filePath.toLowerCase().endsWith(".json")) {
      res.type("application/json");
    } else {
      res.type("text/plain; charset=utf-8");
    }
    res.send(buf);
  } catch (error) {
    res.status(404).json({ error: error.message || "adb_read_failed" });
  }
});

app.get("/api/app/version", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ version: site.version() });
});

app.use(site.serve);
// Fonts and pictures of the libraries never change under their address
app.use("/vendor", express.static(path.join(PUBLIC_DIR, "vendor"), { maxAge: "1y", immutable: true }));
app.use(express.static(PUBLIC_DIR));

// Looked at each hour, so that a server that is never restarted makes its copy too
backUpLibrary();
setInterval(backUpLibrary, 60 * 60 * 1000).unref();

app.listen(PORT, "0.0.0.0", () => {
  const os = require("os");
  const nets = os.networkInterfaces();
  const lan = [];
  for (const list of Object.values(nets)) {
    for (const net of list || []) {
      if (net.family === "IPv4" && !net.internal) lan.push(net.address);
    }
  }
  console.log(`Server running on http://localhost:${PORT}`);
  console.log(`KOReader import: http://localhost:${PORT}/?source=koreader`);
  console.log(`Live companion token: loaded (${companionConfig.token ? "set" : "missing"}, hidden)`);
  console.log(`Live companion: http://localhost:${PORT}/?source=koreader&live=1`);
  lan.forEach((ip) => {
    console.log(`LAN (phone/other devices): http://${ip}:${PORT}/?source=koreader&live=1`);
  });
});
