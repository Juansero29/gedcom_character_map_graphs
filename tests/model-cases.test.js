"use strict";

// The plugin and the website must follow the same rules about what the reader may know. The plugin
// writes small invented libraries, questions and the right answers in model-cases.json; the code of
// the website answers them here.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { View } = require("../model/view");
const { treeAt } = require("../model/tree");
const rules = require("../model/rules");
const { compareText, fold } = require("../model/text");
const file = require("./model-cases.json");

const byText = (list) => [...list].sort(compareText);
const byId = (list) => [...list].sort((a, b) => compareText(a.id, b.id));
const byRows = (list) => [...list].sort((a, b) => compareText(a.rows.join(), b.rows.join()));
const LINK_COLUMNS = ["id", "kind", "nature", "degree", "word_from", "word_to", "word_both", "since", "until", "part_of"];

function shownLink(view, link) {
  const shown = { from: view.nameOf(link.from_id), to: view.nameOf(link.to_id) };
  LINK_COLUMNS.forEach((column) => {
    if (link[column] != null) shown[column] = link[column];
  });
  return shown;
}

function shownTree(view) {
  const { families, ties, words } = treeAt(view);
  const names = (ids) => byText(ids.map((id) => view.nameOf(id)));
  return {
    families: byText(families.map(({ parents, children }) => `${names(parents).join(" + ")} > ${names(children).join(", ")}`)),
    ties: byText(
      ties.map(({ link, parts }) => {
        const more = parts.length ? ` (${parts.map((part) => part.word_from).join(", ")})` : "";
        return `${view.nameOf(link.from_id)} > ${view.nameOf(link.to_id)}: ${link.word_from || link.word_both}${more}`;
      })
    ),
    words: byText(words.map((link) => `${names([link.from_id, link.to_id]).join(" + ")}: ${link.word_both}`)),
  };
}

/** Lists come back in the order of the view; the caller sorts those whose order means nothing. */
const ANSWERS = {
  known: (view, q) => view.isKnown(q.entity),
  entities: (view, q) => view.entities(q.kind).map((id) => view.nameOf(id)),
  main_name: (view, q) => view.nameOf(q.entity),
  names: (view, q) => view.names(q.entity),
  stands_for: (view, q) => view.one(q.entity),
  one: (view, q) => view.one(q.entity) === view.one(q.other),
  fact: (view, q) => view.fact(q.entity, q.field, q.story)?.value ?? null,
  facts: (view, q) => view.facts(q.entity, q.field).map((row) => row.value),
  by_story: (view, q) => view.factByStory(q.entity, q.field).map((row) => ({ story: row.known_story, value: row.value })),
  links: (view, q) => view.links(q.kind, q.entity).map((link) => shownLink(view, link)),
  events: (view) => view.events().map(({ id, summary }) => ({ id, summary })),
  parts: (view, q) => view.partsOf(q.event).map((row) => row.summary),
  took_part: (view, q) => view.tookPart(q.event, q.role).map((id) => view.nameOf(id)),
  said_in: (view, q) => view.saidIn(q.event, q.role),
  may_link: (view, q) => rules.refusal({ kind: q.kind, from_id: q.from, to_id: q.to, nature: q.nature, degree: q.degree }, view) || "yes",
  tree: shownTree,
  // Somebody deleted has no name any more: the id says who it was
  conflicts: (view) =>
    view.conflicts().map(({ entity, other, ...rest }) => ({
      ...rest,
      entity: view.nameOf(entity) ?? entity,
      ...(other && { other: view.nameOf(other) }),
    })),
};

test("the file of cases is one this test knows how to read", () => {
  assert.equal(file.format, "xray-model-cases");
  assert.equal(file.version, 6);
  assert.deepEqual(file.rules, rules.data);
  assert.equal(file.questions, file.cases.reduce((sum, { questions }) => sum + questions.length, 0));
});

file.cases.forEach(({ name, rows, questions }) => {
  test(`${name}: ${questions.length} questions`, () => {
    questions.forEach((question, index) => {
      const label = `question ${index + 1}: ${JSON.stringify({ ...question, answer: undefined })}`;
      assert.ok(ANSWERS[question.ask], `unknown ${label}`);
      const view = new View(rows, question.at);
      let answer = ANSWERS[question.ask](view, question);
      let expected = question.answer_is_nothing ? null : question.answer;
      if (question.ask === "conflicts") [answer, expected] = [byRows(answer), byRows(expected)];
      else if (question.ordered === false) answer = typeof answer[0] === "string" ? byText(answer) : byId(answer);
      assert.deepEqual(answer, expected, label);
      if (question.row) assert.equal(view.fact(question.entity, question.field, question.story).id, question.row, label);
    });
  });
});

test("names are compared as the plugin does", () => {
  assert.equal(fold(" \tŒUVRE\n"), "œuvre");
  assert.equal(fold("Ada\u00a0"), "ada\u00a0");
  assert.equal(fold("ΣΑΣ"), "σασ");
  assert.equal(fold("İ"), "i");
  assert.ok(compareText("tablet:10", "tablet:9") < 0);
});

const plugin = path.join(__dirname, "..", "..", "xray.koplugin");
const originals = [
  [path.join(plugin, "docs", "model-cases.json"), path.join(__dirname, "model-cases.json")],
  [path.join(plugin, "xray.koplugin", "model_rules.json"), path.join(__dirname, "..", "model", "model_rules.json")],
  [path.join(plugin, "docs", "store-schema.json"), path.join(__dirname, "..", "model", "store-schema.json")],
];
test("the copies are those of the plugin", { skip: !fs.existsSync(originals[0][0]) && "the plugin is not on this computer" }, () => {
  const read = (name) => JSON.parse(fs.readFileSync(name, "utf8"));
  originals.forEach(([original, copy]) => assert.deepEqual(read(copy), read(original), `copy ${path.basename(copy)} again`));
});
