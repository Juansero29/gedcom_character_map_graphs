const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const { promisify } = require("util");

const execFileAsync = promisify(execFile);
const app = express();
const PORT = 3000;

const TABLET_ROOTS = [
  "/sdcard/koreader/",
  "/storage/emulated/0/koreader/",
  "/sdcard/Download/",
  "/sdcard/downloads/",
  "/storage/emulated/0/Download/",
  "/storage/emulated/0/downloads/",
];

app.use(cors());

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

app.use(express.static("public"));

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
  lan.forEach((ip) => {
    console.log(`LAN (phone/other devices): http://${ip}:${PORT}`);
  });
});
