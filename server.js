const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const { promisify } = require("util");
const crypto = require("crypto");

const GedPatch = require("./public/ged-patch.js");
const execFileAsync = promisify(execFile);
const app = express();
const PORT = Number(process.env.PORT || 3000) || 3000;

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

const DATA_DIR = path.join(__dirname, "data");
const COMPANION_FILE = path.join(DATA_DIR, "companion.json");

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

function seriesDir(slug) {
  const dir = path.join(DATA_DIR, "live", safeSlug(slug));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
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

function withEdits(ged, sidecar, edits) {
  if (!edits.length) return { ged, sidecar, complete: true };
  const doc = GedPatch.parse(ged);
  const complete = GedPatch.applyEdits(doc, sidecar, edits);
  return { ged: GedPatch.stringify(doc), sidecar, complete };
}

app.post("/api/live/sync", (req, res) => {
  if (!requireToken(req, res)) return;
  const body = req.body || {};
  const slug = safeSlug(body.series_slug || body.series_name || "series");
  const dir = seriesDir(slug);
  const gedName = `${slug}.ged`;
  const sideName = `${slug}.xray.json`;
  const gedPath = path.join(dir, gedName);
  const previous = readJson(path.join(dir, "state.json"), { revision: 0 });
  const mode = String(body.mode || "snapshot");

  if (mode === "position") {
    if (!fs.existsSync(gedPath)) {
      return res.status(409).json({ error: "need_snapshot" });
    }
    const state = {
      ...previous,
      format: "xray-character-map-bundle",
      series_slug: slug,
      series_name: body.series_name || previous.series_name || slug,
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
      snapshot_pending:
        Boolean(body.snapshot_pending) ||
        Number(body.book_index || previous.book_index || 0) !==
          Number(previous.book_index || 0) ||
        Number(body.chapter_index ?? previous.chapter_index ?? 0) !==
          Number(previous.chapter_index ?? 0),
    };
    fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify(state, null, 2));
    fs.writeFileSync(path.join(DATA_DIR, "live", "latest.json"), JSON.stringify(state));
    return res.json({ ok: true, mode: "position", state });
  }

  if (!body.ged || typeof body.ged !== "string") {
    return res.status(400).json({ error: "missing_ged" });
  }
  const sidePath = path.join(dir, sideName);
  const queued = pendingEdits(dir, slug);
  const applied = Number(body.applied_edits || 0);
  const pending = queued.filter((edit) => Number(edit.id) > applied);
  const next = withEdits(body.ged, body.sidecar || {}, pending);
  const nextSide = JSON.stringify(next.sidecar, null, 2);
  const previousGed = fs.existsSync(gedPath) ? fs.readFileSync(gedPath, "utf8") : null;
  const previousSide = fs.existsSync(sidePath) ? fs.readFileSync(sidePath, "utf8") : null;
  const unchanged = previousGed === next.ged && previousSide === nextSide;
  if (pending.length !== queued.length) {
    fs.writeFileSync(editsPath(dir, slug), JSON.stringify(pending, null, 2));
  }
  if (!unchanged) {
    fs.writeFileSync(gedPath, next.ged);
    fs.writeFileSync(sidePath, nextSide);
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
    revision: unchanged
      ? Number(previous.revision || 0)
      : Number(previous.revision || 0) + 1,
    updated_at: unchanged
      ? previous.updated_at || new Date().toISOString()
      : new Date().toISOString(),
    position_updated_at: new Date().toISOString(),
    snapshot_pending: false,
    pending_edits: pending.length,
    has_unsynced_edits: pending.length > 0,
    conflict: false,
  };
  fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify(state, null, 2));
  fs.writeFileSync(path.join(DATA_DIR, "live", "latest.json"), JSON.stringify(state));
  res.json({ ok: true, mode: "snapshot", state });
});

app.post("/api/live/write-ged-chapter", (req, res) => {
  if (!requireToken(req, res)) return;
  const body = req.body || {};
  const filePath = body.path || "";
  const ged = body.ged || "";
  if (!filePath || !ged) {
    return res.status(400).json({ error: "missing_path_or_ged" });
  }
  const gedDir = path.resolve(__dirname, "public", "ged");
  const target = path.resolve(gedDir, filePath.replace(/^\/+/, ""));
  if (!target.startsWith(gedDir + path.sep) && target !== gedDir) {
    return res.status(403).json({ error: "path_outside_ged" });
  }
  if (!target.endsWith(".ged")) {
    return res.status(400).json({ error: "not_a_ged_file" });
  }
  try {
    fs.writeFileSync(target, ged, "utf8");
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
  const gedPath = path.join(dir, gedName);
  const sidePath = path.join(dir, sideName);
  const queued = pendingEdits(dir, slug);
  if (Array.isArray(body.edits)) {
    if (!body.edits.length || !fs.existsSync(gedPath)) {
      return res.status(400).json({ error: "nothing_to_edit" });
    }
    const next = withEdits(fs.readFileSync(gedPath, "utf8"), readJson(sidePath, {}), body.edits);
    if (!next.complete) return res.status(409).json({ error: "missing_person" });
    // Clock-based, so ids keep growing even if this file is ever lost
    let id = Math.max(Date.now(), ...queued.map((edit) => Number(edit.id) + 1));
    body.edits.forEach((edit) => queued.push({ ...edit, id: id++ }));
    fs.writeFileSync(editsPath(dir, slug), JSON.stringify(queued, null, 2));
    body.ged = next.ged;
    body.sidecar = next.sidecar;
  }
  if (!body.ged || typeof body.ged !== "string") {
    return res.status(400).json({ error: "missing_ged" });
  }
  const previous = readJson(path.join(dir, "state.json"), { revision: 0, version: 0, version_synced: 0 });
  const nextSide = JSON.stringify(body.sidecar || {}, null, 2);
  fs.writeFileSync(gedPath, body.ged);
  fs.writeFileSync(sidePath, nextSide);
  const newVersion = Number(previous.version || 0) + 1;
  const state = {
    ...previous,
    format: "xray-character-map-bundle",
    series_slug: slug,
    series_name: body.series_name || previous.series_name || slug,
    ged: gedName,
    sidecar: sideName,
    revision: Number(previous.revision || 0) + 1,
    version: newVersion,
    version_source: "companion",
    version_at: new Date().toISOString(),
    version_synced: previous.version_synced || 0,
    updated_at: new Date().toISOString(),
    position_updated_at: new Date().toISOString(),
    snapshot_pending: false,
    has_unsynced_edits: true,
    pending_edits: queued.length,
  };
  fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify(state, null, 2));
  fs.writeFileSync(path.join(DATA_DIR, "live", "latest.json"), JSON.stringify(state));
  res.json({ ok: true, state });
});

app.get("/api/live/edit/status", (req, res) => {
  if (!requireToken(req, res)) return;
  const slug = safeSlug(req.query.series_slug || req.query.series_name || "series");
  const dir = seriesDir(slug);
  const state = readJson(path.join(dir, "state.json"), null);
  if (!state) return res.json({ has_unsynced_edits: false, version: 0, version_synced: 0 });
  res.json({
    has_unsynced_edits: Boolean(state.has_unsynced_edits),
    version: Number(state.version || 0),
    version_synced: Number(state.version_synced || 0),
    version_source: state.version_source || null,
    version_at: state.version_at || null,
  });
});

app.get("/api/live/sync/updated", (req, res) => {
  if (!requireToken(req, res)) return;
  const slug = safeSlug(req.query.series_slug || req.query.series_name || "series");
  const dir = seriesDir(slug);
  const state = readJson(path.join(dir, "state.json"), null);
  if (!state) return res.status(404).json({ error: "no_state" });
  if (req.query.edits_only === "1") {
    return res.json({
      ok: true,
      series_slug: slug,
      revision: Number(state.revision || 0),
      edits: pendingEdits(dir, slug),
    });
  }
  const gedPath = path.join(dir, state.ged || `${slug}.ged`);
  const sidePath = path.join(dir, state.sidecar || `${slug}.xray.json`);
  if (!fs.existsSync(gedPath)) return res.status(404).json({ error: "no_ged" });
  const gedText = fs.readFileSync(gedPath, "utf8");
  const sideText = fs.existsSync(sidePath) ? fs.readFileSync(sidePath, "utf8") : "";
  const contentHash = crypto.createHash("sha256").update(gedText + sideText).digest("hex");
  res.json({
    ok: true,
    series_slug: slug,
    ged: gedText,
    sidecar: sideText ? JSON.parse(sideText) : null,
    version: Number(state.version || 0),
    revision: Number(state.revision || 0),
    content_hash: contentHash,
    version_source: state.version_source || null,
    version_at: state.version_at || null,
  });
});

app.post("/api/live/resolve", (req, res) => {
  if (!requireToken(req, res)) return;
  const body = req.body || {};
  const slug = safeSlug(body.series_slug || body.series_name || "series");
  const dir = seriesDir(slug);
  const state = readJson(path.join(dir, "state.json"), null);
  if (!state) return res.status(404).json({ error: "no_state" });
  const resolution = body.resolution;
  if (resolution === "companion") {
    // Keep companion version: mark as synced
    state.conflict = false;
    state.has_unsynced_edits = false;
    state.version_synced = Number(state.version || 0);
    state.version_source = "companion";
    state.resolved_at = new Date().toISOString();
    state.resolved_by = "companion";
  } else if (resolution === "plugin") {
    // Keep plugin version: accept plugin's, discard companion edits
    state.conflict = false;
    state.has_unsynced_edits = false;
    state.version_synced = Number(state.version || 0);
    state.version_source = "plugin";
    state.resolved_at = new Date().toISOString();
    state.resolved_by = "plugin";
  } else {
    return res.status(400).json({ error: "invalid_resolution" });
  }
  fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify(state, null, 2));
  fs.writeFileSync(path.join(DATA_DIR, "live", "latest.json"), JSON.stringify(state));
  res.json({ ok: true, state });
});

app.get("/api/live/state", (req, res) => {
  if (!requireToken(req, res)) return;
  const latest = readJson(path.join(DATA_DIR, "live", "latest.json"), null);
  if (!latest) return res.json({ state: null });
  const fresh = readJson(path.join(seriesDir(latest.series_slug), "state.json"), latest);
  res.json({ state: fresh });
});

app.get("/api/live/sync/updated", (req, res) => {
  if (!requireToken(req, res)) return;
  const slug = safeSlug(req.query.series_slug || req.query.series || "");
  const dir = seriesDir(slug);
  const state = readJson(path.join(dir, "state.json"), null);
  if (!state) return res.status(404).json({ error: "not_found" });
  const gedPath = path.join(dir, state.ged || `${slug}.ged`);
  const sidePath = path.join(dir, state.sidecar || `${slug}.xray.json`);
  if (!fs.existsSync(gedPath)) return res.status(404).json({ error: "missing_ged" });
  const ged = fs.readFileSync(gedPath, "utf8");
  let sidecar = null;
  let sidecarRaw = null;
  if (fs.existsSync(sidePath)) {
    sidecarRaw = fs.readFileSync(sidePath);
    try {
      sidecar = JSON.parse(sidecarRaw.toString("utf8"));
    } catch (_) {
      sidecar = null;
    }
  }
  const hash = require("crypto").createHash("sha256");
  hash.update(ged, "utf8");
  if (sidecarRaw) hash.update(sidecarRaw);
  res.json({
    ok: true,
    series_slug: slug,
    ged,
    sidecar,
    version: Number(state.revision || 0),
    revision: Number(state.revision || 0),
    content_hash: `sha256:${hash.digest("hex")}`,
    version_source: state.version_source || "companion",
    version_at: state.updated_at || new Date().toISOString(),
  });
});

app.get("/api/live/file", (req, res) => {
  if (!requireToken(req, res)) return;
  const slug = safeSlug(req.query.series || "");
  const name = path.basename(String(req.query.name || ""));
  if (!name || (name !== `${slug}.ged` && name !== `${slug}.xray.json`)) {
    return res.status(400).json({ error: "invalid_name" });
  }
  const filePath = path.join(seriesDir(slug), name);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: "missing" });
  const body = fs.readFileSync(filePath);
  if (name.endsWith(".json")) res.type("application/json");
  else res.type("text/plain; charset=utf-8");
  res.setHeader("Content-Length", String(body.length));
  res.setHeader("Cache-Control", "no-store");
  res.send(body);
});

function getGedFiles(dir, fileList = []) {
  const files = fs.readdirSync(dir);
  files.forEach((file) => {
    const filePath = path.join(dir, file);
    const stat = fs.statSync(filePath);
    if (stat.isDirectory()) {
      getGedFiles(filePath, fileList);
    } else if (file.endsWith(".ged")) {
      fileList.push(filePath.replace(path.join(__dirname, "public"), ""));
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

app.post("/api/live/push-to-device", async (req, res) => {
  if (!requireToken(req, res)) return;
  const body = req.body || {};
  const slug = safeSlug(body.series_slug || body.series_name || "series");
  const dir = seriesDir(slug);
  const state = readJson(path.join(dir, "state.json"), null);
  if (!state) return res.status(404).json({ error: "no_state" });
  const gedPath = path.join(dir, state.ged || `${slug}.ged`);
  const sidePath = path.join(dir, state.sidecar || `${slug}.xray.json`);
  if (!fs.existsSync(gedPath)) return res.status(404).json({ error: "no_ged" });

  const device = await pickDevice();
  if (!device) return res.status(404).json({ error: "no_device" });

  const tabletFiles = await findTabletFiles(device);
  if (!tabletFiles.length) return res.status(404).json({ error: "no_tablet_files" });

  // Push to the first matching tablet file
  const targetGed = tabletFiles[0];
  const targetSide = sidecarPathForGed(targetGed);
  const gedBuf = fs.readFileSync(gedPath);
  const sideBuf = fs.existsSync(sidePath) ? fs.readFileSync(sidePath) : Buffer.from("{}");

  // Write via adb push (temp file approach)
  const tmpGed = path.join(DATA_DIR, "live", `push_${Date.now()}.ged`);
  const tmpSide = path.join(DATA_DIR, "live", `push_${Date.now()}.xray.json`);
  fs.writeFileSync(tmpGed, gedBuf);
  fs.writeFileSync(tmpSide, sideBuf);

  try {
    await execFileAsync("adb", ["-s", device.serial, "push", tmpGed, targetGed], { timeout: 30000 });
    await execFileAsync("adb", ["-s", device.serial, "push", tmpSide, targetSide], { timeout: 30000 });
    res.json({ ok: true, device: device.serial, target: targetGed });
  } catch (err) {
    res.status(500).json({ error: err.message });
  } finally {
    try { fs.unlinkSync(tmpGed); } catch (_) {}
    try { fs.unlinkSync(tmpSide); } catch (_) {}
  }
});

app.get("/ged", (req, res) => {
  const gedDir = path.join(__dirname, "public", "ged");
  try {
    const gedFiles = getGedFiles(gedDir);
    res.json(gedFiles);
  } catch (err) {
    res.status(500).send("Unable to scan directory");
  }
});

app.get("/ged/*", (req, res) => {
  const rel = req.params[0];
  const candidates = [
    path.join(__dirname, "public", rel),
    path.join(__dirname, "public", "ged", rel),
  ];
  const filePath = candidates.find((p) => fs.existsSync(p));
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

function appAssetVersion() {
  const root = path.join(__dirname, "public");
  const names = ["index.html", "graph.js", "i18n.js", "styles.css", "places-map.js"];
  const hash = require("crypto").createHash("sha1");
  names.forEach((name) => {
    try {
      const stat = fs.statSync(path.join(root, name));
      hash.update(`${name}:${stat.mtimeMs}:${stat.size}\n`);
    } catch (_) {
      hash.update(`${name}:missing\n`);
    }
  });
  return hash.digest("hex").slice(0, 16);
}

app.get("/api/app/version", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ version: appAssetVersion() });
});

app.use(
  express.static("public", {
    setHeaders(res, filePath) {
      if (/\.(?:html|js|css|webmanifest)$/i.test(filePath)) {
        res.setHeader("Cache-Control", "no-cache");
      }
    },
  })
);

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
