"use strict";

// The family tree at one place, made from the links that stand there. Families are not stored: they
// are the children of the same parents, put together here. The same rules as Tree.at of the plugin.

const { compareText } = require("./text");

/** A tie may be said in several words, each with its own place: rows that are part of the first one. */
function tiesOf(view) {
  const ties = view.links("tie");
  return ties.filter((link) => !link.part_of).map((link) => ({ link, parts: ties.filter((part) => part.part_of === link.id) }));
}

/**
 * @param {import("./view").View} view
 * @returns {{families: {parents: string[], children: string[]}[], ties: {link: object, parts: object[]}[], words: object[]}}
 */
function treeAt(view) {
  const families = new Map();
  const family = (...parents) => {
    const key = JSON.stringify(parents.sort(compareText));
    if (!families.has(key)) families.set(key, { parents, children: [] });
    return families.get(key);
  };
  const connect = (map, from, to) => {
    if (!map.has(from)) map.set(from, new Set());
    map.get(from).add(to);
  };

  const married = new Map();
  view.links("union").forEach(({ from_id: a, to_id: b }) => {
    connect(married, a, b);
    connect(married, b, a);
    family(a, b);
  });

  const parentsOf = new Map();
  view.links("parent").forEach(({ from_id: child, to_id: parent }) => connect(parentsOf, child, parent));
  [...parentsOf.keys()].sort(compareText).forEach((child) => {
    const parents = [...parentsOf.get(child)].sort(compareText);
    const paired = new Set();
    parents.forEach((a, i) =>
      parents.slice(i + 1).forEach((b) => {
        if (!married.get(a)?.has(b)) return;
        paired.add(a).add(b);
        family(a, b).children.push(child);
      })
    );
    // Having a child together does not make a couple
    parents.filter((parent) => !paired.has(parent)).forEach((parent) => family(parent).children.push(child));
  });

  // Brothers and sisters: everybody such links hold together, with or without a known parent
  const groupOf = new Map();
  view.links("kin").forEach(({ degree, from_id: a, to_id: b }) => {
    if (degree !== "sibling") return;
    const group = new Set([...(groupOf.get(a) || [a]), ...(groupOf.get(b) || [b])]);
    group.forEach((id) => groupOf.set(id, group));
  });
  const siblings = [...new Set(groupOf.values())].map((group) => ({ parents: [], children: [...group].sort(compareText) }));

  return {
    families: [...families.values(), ...siblings],
    ties: tiesOf(view),
    words: view.links("word"),
  };
}

module.exports = { treeAt, tiesOf };
