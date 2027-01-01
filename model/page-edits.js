"use strict";

// The edits of the page, in the words of edits.js. The page knows people by their numbers, and a link
// by what it says; the rows have their own ids. See public/ged-patch.js for what the page sends.

const { fold } = require("./text");
const { Refused } = require("./store");
const { PageIds } = require("./page");
const { wordsOf, wordBack } = require("./relation-words");
const { treeAt } = require("./tree");

const FAMILY = {
  parent: (view, me, other) => view.links("parent").filter((row) => row.from_id === me && row.to_id === other),
  child: (view, me, other) => view.links("parent").filter((row) => row.from_id === other && row.to_id === me),
  spouse: (view, me, other) => view.links("union").filter((row) => isPair(row, me, other)),
  sibling: (view, me, other) => view.links("kin").filter((row) => row.degree === "sibling" && isPair(row, me, other)),
};
const isPair = (row, a, b) => (row.from_id === a && row.to_id === b) || (row.from_id === b && row.to_id === a);
const isSame = (a, b) => fold(String(a ?? "").replace(/\s+/g, " ")) === fold(String(b ?? "").replace(/\s+/g, " "));

/** The rows behind a link of the page. One line of its list may stand for a tie on each side. */
function rowsOfLink(view, me, other, { role, rela, otherRela }) {
  if (FAMILY[role]) return FAMILY[role](view, me, other);
  const says = (from, to, word) => (tie) =>
    word != null &&
    ((tie.link.from_id === from && tie.link.to_id === to && isSame(wordsOf(view, tie), word)) ||
      (tie.link.from_id === to && tie.link.to_id === from && isSame(wordBack(view, tie), word)));
  const { ties } = treeAt(view);
  const found = [...ties.filter(says(me, other, rela)), ...ties.filter(says(other, me, otherRela))];
  return [...new Set(found.map(({ link }) => link))];
}

/** Life events come back without the ids of their rows: the same ones are kept, the others changed in order. */
function withEventIds(view, person, events) {
  const text = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
  const key = (event) => JSON.stringify([event.type, event.date, event.place, event.note, event.quote].map(text));
  const left = view.lifeEvents(person).map((row) => ({
    id: row.id,
    key: key({ type: row.title, date: row.date, place: row.place, note: row.summary, quote: text(row.passage).replace(/"/g, "'") }),
  }));
  const take = (index) => (index < 0 ? undefined : left.splice(index, 1)[0].id);
  const kept = events.map((event) => take(left.findIndex((row) => row.key === key(event))));
  return events.map((event, i) => ({ ...event, type: event.type || event.value, id: kept[i] || take(left.length ? 0 : -1) }));
}

/**
 * Makes the translator of one save. People made in it are known to what follows.
 * @returns {{toRows: (view, edit, next) => object[], made: (edit, id) => void}}
 */
function translator() {
  const fresh = new Map();
  const entity = (view, id) => {
    const found = fresh.get(id) || new PageIds(view).entityOf(id);
    if (!found) throw new Refused("missing_person");
    return found;
  };

  /** Edits for edits.js. `next` is the edit that follows: to change a link, the page takes it out and adds it again. */
  function toRows(view, edit, next) {
    if (edit.kind === "person") {
      if (edit.create) return [{ ...edit, person: undefined }];
      const person = entity(view, edit.person);
      const { events } = edit.fields;
      return [{ ...edit, person, fields: { ...edit.fields, ...(events && { events: withEventIds(view, person, events) }) } }];
    }
    if (edit.kind === "delete") return [{ kind: "delete", person: entity(view, edit.person) }];
    if (edit.kind !== "relation") throw new Refused("bad_form", 400);

    const ends = { me: entity(view, edit.me), other: entity(view, edit.other) };
    if (edit.action === "add") return [{ ...edit, ...ends }];
    const added = isChange(edit, next) && next;
    const change = added || edit;
    if (change.from && edit.role === "other" && change.role === "other") {
      const { from, myRole = "", theirRole = "", note, quote } = change;
      return [{ kind: "relation", action: "turn", me: entity(view, change.me), other: entity(view, change.other), from, myRole, theirRole, note, quote }];
    }
    const rows = rowsOfLink(view, ends.me, ends.other, edit);
    if (!rows.length) throw new Refused("missing_link");
    const [first, ...others] = rows;
    const out = others.map((row) => ({ kind: "relation", action: "remove", link: row.id }));
    if (!added) return [...out, { kind: "relation", action: "remove", link: first.id }];
    return [...out, { ...added, ...unchangedWords(view, edit, added, first), action: "change", link: first.id, me: entity(view, added.me), other: entity(view, added.other) }];
  }
  return { toRows, made: (edit, id) => fresh.set(edit.person, id) };
}

/** The page shows a tie in short: words the reader left alone keep all that the library knows of them. */
function unchangedWords(view, { me, rela }, added, link) {
  if (added.role !== "other" || link.kind !== "tie" || added.me !== me || !isSame(added.myRole, rela)) return {};
  return { myRole: link.word_from, ...(link.word_to && isSame(added.theirRole, wordBack(view, { link, parts: view.links("tie").filter((part) => part.part_of === link.id) })) && { theirRole: link.word_to }) };
}

/** Whether an edit only makes room for the one that follows. */
function isChange(edit, next) {
  return (
    edit?.kind === "relation" && edit.action === "remove" && next?.kind === "relation" && next.action === "add" &&
    [edit.me, edit.other].sort().join() === [next.me, next.other].sort().join()
  );
}

module.exports = { translator, isChange };
