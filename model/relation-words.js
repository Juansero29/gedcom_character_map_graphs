"use strict";

// What a link is called on the page. The library keeps every word the chapters used for it, each with
// the place where it was said; the reader sees two short ones at most, the last ones said: a link
// changes as the story goes on. The same idea as xray_relation_text.lua of the plugin, without its
// lists of words.

const KinTerms = require("../public/kin-terms.js");
const { compareText, fold } = require("./text");

const SHOWN = 2;
const LONGEST = 30; // letters of one word or phrase

const split = (text) => String(text ?? "").split(/[/,;]/).map((part) => part.replace(/\s+/g, " ").trim()).filter(Boolean);
const wordsIn = (text) => new Set(fold(text).match(/[\p{L}\p{N}]+/gu) || []);
const isWithin = (small, large) => [...small].every((word) => large.has(word));

/** Cut between two words, and not after an "of the". */
function cut(text) {
  if (text.length <= LONGEST) return text;
  const words = text.split(" ");
  while (words.length > 1 && (words.join(" ").length > LONGEST || words.at(-1).length <= 3)) words.pop();
  return words.join(" ");
}

/** "Allies" and "ally" end together. */
const single = (word) => fold(word).split(" ").map((part) => part.replace(/ies$/, "y").replace(/[sx]$/, "")).join(" ");

/**
 * The words of two people that the story has ended, as `single` writes them. A part of nature "ended"
 * ends its word from its place on; the same word said again later holds again. A family tie never ends,
 * nor a word the reader chose.
 * @param {object[]} parts those of every tie between the two
 */
function endedWords(view, parts) {
  const lasting = new Set(parts.filter((part) => part.nature === "kept").map((part) => single(part.word_from)));
  const state = new Map();
  [...parts]
    .sort((a, b) => view.comparePlace(a, b) || compareText(a.made_on, b.made_on) || a.number - b.number)
    .forEach((part) => split(part.word_from).forEach((word) => state.set(single(word), part.nature === "ended" && !KinTerms.isKinWord(word))));
  return new Set([...state].filter(([word, isOver]) => isOver && !lasting.has(word)).map(([word]) => word));
}

/** The same for each pair of people, asked by the ids of both. */
function endedBetween(view) {
  const key = (a, b) => [a, b].sort(compareText).join("|");
  const pairs = view.once("ended words", () => {
    const parts = new Map();
    view.links("tie").filter((link) => link.part_of).forEach((part) => {
      const pair = key(part.from_id, part.to_id);
      parts.set(pair, [...(parts.get(pair) || []), part]);
    });
    return new Map([...parts].map(([pair, list]) => [pair, endedWords(view, list)]));
  });
  return (a, b) => pairs.get(key(a, b)) || new Set();
}

/** What is left of a text said of two people, once the words that ended are out. */
const stillTrue = (text, ended) => split(text).filter((word) => !ended.has(single(word))).join(" / ");

/**
 * @param {import("./view").View} view
 * @param {{text: string, row: object}[]} said the words of a link, and the row that says each: `nature` is
 *   "kept" for one the reader chose, "undated" when nobody knows where it was said
 */
function shortWords(view, said) {
  const all = said.flatMap(({ text, row }) => split(text).map((word) => ({ word, row, isKin: KinTerms.isKinWord(word) })));
  const chosen = all.filter(({ row }) => row.nature === "kept");
  const isUndated = ({ row }) => row.nature === "undated";
  // A word that nobody can date may tell what comes later. A family tie was there from the start
  const told = all.some((one) => !isUndated(one)) ? all.filter((one) => !isUndated(one) || one.isKin) : all;
  const later = (a, b) => (view.comparePlace(a.row, b.row) < 0 ? b.row : a.row);

  const kept = [];
  [...chosen, ...told].forEach((one) => {
    // "Ally" and "political ally" say one thing: the shorter says it, where it was last said
    const words = wordsIn(one.word);
    const same = kept.find((other) => isWithin(words, wordsIn(other.word)) || isWithin(wordsIn(other.word), words));
    if (!same) return void kept.push({ ...one });
    if (one.word.length < same.word.length && same.row.nature !== "kept") same.word = one.word;
    if (!isUndated(one)) same.row = same.row.nature === "kept" ? same.row : isUndated(same) ? one.row : later(same, one);
  });

  const rank = (one) => (one.row.nature === "kept" ? 0 : one.isKin ? 1 : 2);
  const order = new Map(kept.map((one, i) => [one, i]));
  return [...kept]
    .sort((a, b) => rank(a) - rank(b) || view.comparePlace(b.row, a.row) || order.get(a) - order.get(b))
    .slice(0, SHOWN)
    .sort((a, b) => view.comparePlace(a.row, b.row) || order.get(a) - order.get(b))
    .map(({ word }) => cut(word))
    .join(" / ");
}

/**
 * What the first person of a tie is to the second. Its parts say each word apart; the tie sums them up.
 * Empty when the story has ended all of it.
 */
function wordsOf(view, { link, parts }) {
  return shortWords(view, heldWords(view, { link, parts }));
}

/** Every word that still holds, also those the page has no room for, each with the row that says it. */
function heldWords(view, { link, parts }) {
  const ended = endedWords(view, parts);
  const detailed = parts
    .filter((part) => part.nature !== "ended")
    .flatMap((row) => split(row.word_from).map((text) => ({ text, row })))
    .filter(({ text }) => !ended.has(single(text)));
  const inParts = new Set(detailed.map(({ text }) => fold(text)));
  const rest = split(link.word_from || link.word_both).filter((word) => !inParts.has(fold(word)) && !ended.has(single(word)));
  return [...rest.map((text) => ({ text, row: link })), ...detailed];
}

const isSameWord = (a, b) => single(a) === single(b);

/** Whether a word the page shows stands for this one of the library: cut short, or said for both. */
const standsFor = (shown, word) => isSameWord(shown, word) || isSameWord(shown, cut(word)) || isWithin(wordsIn(shown), wordsIn(word));

/** What the second person is in return, when one row says both; null when it does not, or no longer. */
function wordBack(view, tie) {
  const { link } = tie;
  if (!link.word_to) return null;
  const left = stillTrue(link.word_to, endedBetween(view)(link.from_id, link.to_id));
  // It ended, and nobody says what the second is now: what the first is holds for both
  return left ? shortWords(view, [{ text: left, row: link }]) : wordsOf(view, tie) || null;
}

module.exports = { split, shortWords, wordsOf, wordBack, heldWords, isSameWord, standsFor, endedBetween, stillTrue };
