// Run with: node --test tests/library-edits.test.js
// Starts its own server on another port with temporary folders: your library is never touched.
const test = require("node:test");
const assert = require("node:assert");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const PORT = 3988;
const root = fs.mkdtempSync(path.join(os.tmpdir(), "xray-library-test-"));
const library = path.join(root, "library");
const chapter = path.join(library, "book", "chapter-1.ged");
let server;

// fetch() tidies "../" away before sending; a plain request does not
function request(method, url, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port: PORT, method, path: url, headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" } },
      (res) => {
        let text = "";
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () => resolve({ status: res.statusCode, text }));
      }
    );
    req.on("error", reject);
    req.end(body && JSON.stringify(body));
  });
}
const write = (file, ged) => request("POST", "/api/live/write-ged-chapter", { path: file, ged });

test.before(async () => {
  fs.mkdirSync(path.dirname(chapter), { recursive: true });
  fs.writeFileSync(chapter, "0 HEAD\n0 TRLR\n");
  fs.writeFileSync(path.join(root, "secret.json"), "secret");
  server = spawn(process.execPath, ["server.js"], {
    cwd: path.join(__dirname, ".."),
    env: {
      ...process.env,
      PORT: String(PORT),
      COMPANION_DATA_DIR: path.join(root, "data"),
      COMPANION_LIBRARY_DIR: library,
      COMPANION_TOKEN: "test-token",
    },
    stdio: "ignore",
  });
  for (let i = 0; i < 50; i += 1) {
    try {
      await request("GET", "/ged");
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
  fs.rmSync(root, { recursive: true, force: true });
});

test("lists and serves the library", async () => {
  assert.deepEqual(JSON.parse((await request("GET", "/ged")).text), ["/ged/book/chapter-1.ged"]);
  assert.equal((await request("GET", "/ged/book/chapter-1.ged")).status, 200);
});

test("an edit is written to the library folder and served back", async () => {
  const edited = "0 HEAD\n0 @I1@ INDI\n1 NAME Zoé //\n0 TRLR\n";
  assert.equal((await write("book/chapter-1.ged", edited)).status, 200);
  assert.equal(fs.readFileSync(chapter, "utf8"), edited);
  assert.equal((await request("GET", "/ged/book/chapter-1.ged")).text, edited);
  assert.deepEqual(fs.readdirSync(path.dirname(chapter)), ["chapter-1.ged"]);
});

test("never serves a file outside the library", async () => {
  for (const url of ["/ged/..%2fsecret.json", "/ged/../secret.json", "/ged/book%2f..%2f..%2fsecret.json", "/ged/ged%2f..%2f..%2fsecret.json", "/ged/..%5csecret.json"]) {
    const answer = await request("GET", url);
    assert.notEqual(answer.status, 200, url);
    assert.notEqual(answer.text, "secret", url);
  }
});

test("never writes outside the library", async () => {
  assert.equal((await write("../stolen.ged", "0 HEAD\n")).status, 403);
  assert.ok(!fs.existsSync(path.join(root, "stolen.ged")));
});
