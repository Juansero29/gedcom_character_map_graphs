"use strict";

// The files of the page: sent compressed, and kept by the browser until they change. Their address in
// index.html carries a mark of their content, so that nobody has to raise a version by hand.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".webmanifest": "application/manifest+json" };
const FILE = /^(?:vendor\/(?:[\w-][\w.-]*\/)+)?[\w-][\w.-]*$/; // no "..", nor hidden files
const A_YEAR = "public, max-age=31536000, immutable";

/** Sends a text, compressed when the browser takes it. `packed` is the same text, compressed already. */
function sendText(req, res, type, text, packed = null) {
  res.setHeader("Content-Type", `${type}; charset=utf-8`);
  res.setHeader("Vary", "Accept-Encoding");
  if (!/\bgzip\b/.test(req.headers["accept-encoding"] || "")) return res.end(text);
  res.setHeader("Content-Encoding", "gzip");
  return res.end(packed || zlib.gzipSync(text));
}

/** @param {string} root the folder of the page */
function assets(root) {
  const kept = new Map(); // name -> { stamp, text, packed, mark }

  /** Read again only when it has changed. Null when there is no such file. */
  function read(name) {
    let stat;
    try {
      stat = fs.statSync(path.join(root, name));
    } catch (_) {
      return null;
    }
    const stamp = `${stat.mtimeMs}:${stat.size}`;
    const old = kept.get(name);
    if (old?.stamp === stamp) return old;
    const text = fs.readFileSync(path.join(root, name));
    const file = { stamp, text, packed: zlib.gzipSync(text), mark: crypto.createHash("sha1").update(text).digest("hex").slice(0, 12) };
    kept.set(name, file);
    return file;
  }

  const names = () => fs.readdirSync(root).filter((name) => /\.(?:js|css)$/.test(name)).sort();
  // A local file of index.html, here or among the libraries of public/vendor
  const LINK = /((?:src|href)=")([\w./-]+\.(?:js|css))(?:\?v=[^"]*)?"/g;

  /** index.html, with the mark of each file it asks for. */
  function page() {
    const source = read("index.html");
    if (!source) return null;
    return source.text.toString("utf8").replace(LINK, (whole, before, name) => {
      const file = FILE.test(name) ? read(name) : null;
      return file ? `${before}${name}?v=${file.mark}"` : whole;
    });
  }

  /** Changes when any file of the page does, and never otherwise. */
  function version() {
    const hash = crypto.createHash("sha1");
    ["index.html", ...names()].forEach((name) => hash.update(`${name}:${read(name)?.mark}\n`));
    return hash.digest("hex").slice(0, 16);
  }

  function serve(req, res, next) {
    if (req.method !== "GET") return next();
    const name = req.path === "/" ? "index.html" : req.path.slice(1);
    const type = TYPES[path.extname(name)];
    if (!type || !FILE.test(name)) return next();
    if (name === "index.html") {
      const text = page();
      if (!text) return next();
      res.setHeader("Cache-Control", "no-cache");
      return sendText(req, res, type, text);
    }
    const file = read(name);
    if (!file) return next();
    const etag = `"${file.mark}"`;
    // Kept for good only under the address that says which content it is
    res.setHeader("Cache-Control", req.query.v === file.mark ? A_YEAR : "no-cache");
    res.setHeader("ETag", etag);
    if (req.headers["if-none-match"] === etag) return res.status(304).end();
    return sendText(req, res, type, file.text, file.packed);
  }

  return { serve, version };
}

module.exports = { assets, sendText };
