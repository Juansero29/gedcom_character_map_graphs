"use strict";

// Every text of the website exists in English, French and Spanish, and none skips the table.
// The data of a book (names, roles, events, words of links) keeps the language of the book.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const PUBLIC = process.env.I18N_PUBLIC_DIR || path.join(__dirname, "..", "public");
const read = (file) => fs.readFileSync(path.join(PUBLIC, file), "utf8");
const LANGS = ["en", "fr", "es"];

let lang = "en";
const page = {
  localStorage: { getItem: () => lang, setItem() {} },
  navigator: { language: "en" },
  document: { documentElement: {}, querySelectorAll: () => [], querySelector: () => null },
};
page.window = page;
vm.createContext(page);
vm.runInContext(read("ged-date.js"), page);
vm.runInContext(read("i18n.js"), page);

function flat(table, prefix = "", out = new Map()) {
  Object.entries(table).forEach(([key, value]) => {
    if (value && typeof value === "object") flat(value, `${prefix}${key}.`, out);
    else out.set(prefix + key, value);
  });
  return out;
}
const tables = Object.fromEntries(LANGS.map((code) => [code, flat(page.I18N.strings[code])]));
const scripts = fs.readdirSync(PUBLIC).filter((file) => file.endsWith(".js") && file !== "i18n.js");
const lineOf = (text, index) => text.slice(0, index).split("\n").length;

test("the three languages have the same texts, with the same blanks to fill", () => {
  const blanks = (text) => [...new Set(String(text).match(/\{\w+\}/g))].sort().join();
  const all = new Set(LANGS.flatMap((code) => [...tables[code].keys()]));
  const wrong = [];
  all.forEach((key) =>
    LANGS.forEach((code) => {
      const text = tables[code].get(key);
      if (typeof text !== "string" || !text.trim()) wrong.push(`${code}: ${key} is missing`);
      else if (blanks(text) !== blanks(tables.en.get(key))) wrong.push(`${code}: ${key} has other blanks`);
    })
  );
  assert.deepEqual(wrong, []);
});

test("every text the page asks for is in the table", () => {
  const prefixes = { "sync-dialog.js": ["syncDlg.", ""], "person-editor.js": ["", "editor."] };
  const wrong = [];
  ["index.html", ...scripts].forEach((file) => {
    const source = read(file);
    for (const m of source.matchAll(/(?:\b(?:t|te)\(\s*|data-i18n(?:-\w+)?=|i18n(?:Aria|Title|Placeholder)? = )["']([\w.]+)["']/g)) {
      const known = (prefixes[file] || [""]).some((prefix) => tables.en.has(prefix + m[1]));
      if (!known) wrong.push(`${file}:${lineOf(source, m.index)} ${m[1]}`);
    }
  });
  assert.deepEqual(wrong, []);
});

test("no text of index.html skips translation", () => {
  const html = read("index.html").replace(/<(script|style|title)\b[\s\S]*?<\/\1>|<!--[\s\S]*?-->/g, (part) => part.replace(/[^\n]/g, " "));
  const same = new Set(["GitHub", "EN", "FR", "ES"]); // names, written alike everywhere
  const wrong = [];
  for (const m of html.matchAll(/<([a-z0-9]+)((?:\s[^<>]*)?)>([^<>]*)/g)) {
    const [, , attributes, text] = m;
    const at = `index.html:${lineOf(html, m.index)}`;
    if (/\p{L}{2}/u.test(text) && !same.has(text.trim()) && !/data-i18n=/.test(attributes)) wrong.push(`${at} ${text.trim()}`);
    [["aria-label", "aria"], ["title", "title"], ["placeholder", "placeholder"]].forEach(([name, short]) => {
      const value = attributes.match(new RegExp(`\\s${name}="([^"]*\\p{L}[^"]*)"`, "u"));
      if (value && !attributes.includes(`data-i18n-${short}=`)) wrong.push(`${at} ${name}="${value[1]}"`);
    });
  }
  assert.deepEqual(wrong, []);
});

test("no script writes a text of its own on the page", () => {
  const written = [
    /\.(?:title|textContent|innerText|placeholder|ariaLabel)\s*=\s*["'`]\p{L}{2}[^"'`]*/gu,
    /\s(?:title|aria-label|placeholder|alt)="\p{L}{2}[^"$]*"/gu,
    /setAttribute\(\s*["'](?:title|aria-label|placeholder)["'],\s*["'`]\p{L}{2}[^"'`]*/gu,
    /(?:alert|confirm)\(\s*["'`]\p{L}{2}[^"'`]*/gu,
    /new Error\(["'`](?!HTTP )\p{L}{2}[^"'`]*["'`]\)(?!, \{ code)/gu, // an error with a code gets its text elsewhere
  ];
  const wrong = [];
  scripts.forEach((file) => {
    const source = read(file);
    written.forEach((pattern) => {
      for (const m of source.matchAll(pattern)) wrong.push(`${file}:${lineOf(source, m.index)} ${m[0].trim()}`);
    });
  });
  assert.deepEqual(wrong, []);
});

test("the headings of the notes follow the language of the page", () => {
  const source = read("graph.js");
  const block = source.match(/const NOTE_HEADINGS = \{([\s\S]*?)\};/);
  assert.ok(block, "NOTE_HEADINGS is in graph.js");
  const keys = [...block[1].matchAll(/: "(\w+)"/g)].map((m) => m[1]);
  assert.equal(keys.length, 6);
  keys.forEach((key) => assert.ok(tables.en.has(key), key));
});

test("dates are written in the language of the page", () => {
  const dates = ["FROM 1300 TO 1310", "ABT 1293", "BET 1300 AND 1305", "5 MAY 1316"];
  const expected = {
    en: ["from 1300 to 1310", "about 1293", "between 1300 and 1305", "5 May 1316"],
    fr: ["de 1300 à 1310", "vers 1293", "entre 1300 et 1305", "5 mai 1316"],
    es: ["desde 1300 hasta 1310", "hacia 1293", "entre 1300 y 1305", "5 may. 1316"],
  };
  LANGS.forEach((code) => {
    lang = code;
    assert.deepEqual(dates.map((date) => page.formatGedDate(date)), expected[code]);
  });
  lang = "en";
});

test("the installed app has a description per language and is otherwise the same", () => {
  const apps = ["manifest.webmanifest", "manifest.fr.webmanifest", "manifest.es.webmanifest"].map((file) => JSON.parse(read(file)));
  assert.equal(new Set(apps.map((app) => app.description)).size, 3);
  apps.forEach((app) => assert.deepEqual({ ...app, description: "" }, { ...apps[0], description: "" }));
});
