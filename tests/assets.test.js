"use strict";

// Run with: node --test tests/assets.test.js
// The files of the page: compressed, kept by the browser, and never an old one after a change.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const { assets } = require("../assets.js");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "xray-assets-test-"));
const write = (name, text) => fs.writeFileSync(path.join(root, name), text);
const site = assets(root);
let server;
let port;

function get(url, headers = {}) {
  return new Promise((resolve, reject) => {
    http.get({ port, path: url, headers }, (res) => {
      const parts = [];
      res.on("data", (part) => parts.push(part));
      res.on("end", () => {
        const body = Buffer.concat(parts);
        resolve({ status: res.statusCode, headers: res.headers, text: (res.headers["content-encoding"] === "gzip" ? zlib.gunzipSync(body) : body).toString("utf8") });
      });
    }).on("error", reject);
  });
}

test.before(async () => {
  write("index.html", '<link href="styles.css"><script src="app.js?v=old"></script><script src="https://example.org/lib.js"></script><script src="none.js"></script><script src="vendor/lib-1/lib.js"></script>');
  write("app.js", 'say("é");\n'.repeat(200));
  write("styles.css", "body{}");
  fs.mkdirSync(path.join(root, "vendor", "lib-1"), { recursive: true });
  write("vendor/lib-1/lib.js", "library();");
  const app = require("express")();
  app.use(site.serve);
  app.use((_req, res) => res.status(404).end("elsewhere"));
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  port = server.address().port;
});
test.after(() => {
  server.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const addressOf = async (name) => (await get("/")).text.match(new RegExp(`"(${name}\\?v=\\w+)"`))[1];

test("a file is kept for good under its mark, and has a new address once it changes", async () => {
  const first = await addressOf("app.js");
  const sent = await get(`/${first}`, { "accept-encoding": "gzip" });
  assert.equal(sent.headers["content-encoding"], "gzip");
  assert.match(sent.headers["cache-control"], /immutable/);
  assert.equal(sent.text, fs.readFileSync(path.join(root, "app.js"), "utf8"));
  assert.equal((await get(`/${first}`)).text, sent.text, "also for who does not take it compressed");

  const before = site.version();
  assert.equal(site.version(), before);
  write("app.js", "changed();");
  assert.notEqual(await addressOf("app.js"), first);
  assert.notEqual(site.version(), before);
  assert.equal((await get(`/${first}`)).headers["cache-control"], "no-cache", "an old address is not kept with the new text");
  const { headers } = await get("/app.js");
  assert.equal((await get("/app.js", { "if-none-match": headers.etag })).status, 304);
});

test("index.html is always asked again, and other addresses are left alone", async () => {
  const page = await get("/", { "accept-encoding": "gzip" });
  assert.equal(page.headers["cache-control"], "no-cache");
  assert.match(page.text, /src="https:\/\/example\.org\/lib\.js"/);
  assert.match(page.text, /src="none\.js"/);
  for (const url of ["/none.js", "/../server.js", "/%2e%2e/server.js", "/vendor/../../server.js", "/vendor/%2e%2e/%2e%2e/server.js", "/vendor/.hidden.js", "/ged/x.js", "/api/live/state"]) assert.equal((await get(url)).status, 404, url);
});

test("the page needs no other website, and its libraries are there", async () => {
  const lib = await addressOf("vendor/lib-1/lib.js");
  assert.match((await get(`/${lib}`)).headers["cache-control"], /immutable/);

  const real = path.join(__dirname, "..", "public");
  const html = fs.readFileSync(path.join(real, "index.html"), "utf8");
  const asked = [...html.matchAll(/<(?:script|link)[^>]*(?:src|href)="([^"]+)"/g)].map((found) => found[1]);
  assert.deepEqual(asked.filter((url) => /^(?:https?:)?\/\//.test(url)), []);
  asked.forEach((url) => assert.ok(fs.existsSync(path.join(real, url.split("?")[0])), url));
  const styles = ["vendor/fonts/fonts.css", "vendor/fontawesome-6.5.1/css/all.min.css", "vendor/leaflet-1.9.4/leaflet.css"];
  styles.forEach((name) => {
    const css = fs.readFileSync(path.join(real, name), "utf8");
    [...css.matchAll(/url\(["']?([^"')]+\.(?:woff2|png))["']?\)/g)]
      .map((found) => found[1])
      .filter((url) => !/fa-v4compatibility/.test(url)) // old names of icons, which the page does not use
      .forEach((url) => assert.ok(fs.existsSync(path.join(real, path.dirname(name), url)), `${name}: ${url}`));
  });
});
