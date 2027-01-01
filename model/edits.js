"use strict";

// An edit of the reader, written as rows: the table of docs/sync-both-ways.md of the plugin, section 4.
// No page uses this yet; edits go by the list of server.js until the page reads the rows.
//
// Rows are never changed. A row that corrects another takes its place in the book too: otherwise the
// mistake would show again to somebody who looks at an earlier chapter. Only what is new takes the
// place of the reader. For a role, a job or a description the reader chooses: "Corriger partout", or
// "À partir d'ici" (`fromHere`), when the old value was true until then.

const { fold, compareText } = require("./text");
const { data: rules, fixedFields, refusal } = require("./rules");
const { Refused } = require("./store");
const { View } = require("./view");
const { tiesOf } = require("./tree");
const { translator, isChange } = require("./page-edits");
const { split, wordsOf, wordBack, heldWords, isSameWord, standsFor } = require("./relation-words");
const { isKinWord } = require("../public/kin-terms.js");

const LIFE = "life"; // the `note` of an event that belongs to a person, not to the timeline
const PLACE = ["known_story", "known_chapter", "known_at"];
const placeOf = (row) => Object.fromEntries(PLACE.map((column) => [column, row[column]]));
const text = (value) => String(value ?? "").trim();
const isBothWays = (kind) => Boolean(rules.links[kind].both_ways) || kind === "kin";

class Writer {
  constructor(view, add, { fromHere = false } = {}) {
    this.view = view;
    this.add = add;
    this.fromHere = fromHere;
    const { story, chapter, at = 0 } = view.place;
    this.here = { known_story: story, known_chapter: chapter, known_at: at };
  }

  earliest(rows) {
    return placeOf(rows.reduce((first, row) => (this.view.comparePlace(row, first) < 0 ? row : first)));
  }

  /** Taken back at any place, with nothing instead. */
  withdraw(rows) {
    rows.forEach(({ id }) => this.add("decision", { kind: "withdrawn", subject: id, other: "reader", ...this.here }));
  }

  // —— Fields ——

  /**
   * The rows that a new value takes the place of. For what never changes (birth), all those in reach.
   * For what does (role), those that say the value shown, back to where it was first said: an older
   * value was true then. A row of the reader at that same place must go too, or it could win.
   */
  corrected(id, field) {
    const rows = this.view.facts(id, field);
    if (fixedFields.has(field) || !rows.length) return rows;
    const shown = this.view.fact(id, field);
    const others = rows.filter((row) => row.value !== shown.value);
    const isAfterOthers = (row) => others.every((other) => this.view.comparePlace(row, other) >= 0);
    const run = rows.filter((row) => row.value === shown.value && isAfterOthers(row));
    const { known_story: story, known_chapter: chapter, known_at: at } = this.earliest(run);
    const isThere = (row) => row.known_story === story && row.known_chapter === chapter && row.known_at === at;
    return [...run, ...others.filter((row) => row.source === "reader" && isThere(row))];
  }

  /** One value of a field; an empty one takes every value away, or the one before would come back. */
  setField(id, field, value, { isNew = false, place = this.here } = {}) {
    const wanted = text(value);
    if (!wanted) return this.withdraw(this.view.facts(id, field));
    if (this.view.valueOf(id, field) === wanted) return undefined;
    const replaced = isNew ? [] : this.corrected(id, field);
    const row = { entity_id: this.view.one(id), field, value: wanted, source: "reader", ...(replaced.length ? this.earliest(replaced) : place) };
    return this.add("fact", row, replaced.map((old) => old.id));
  }

  /** A field of several values, such as the phrases somebody said. */
  setList(id, field, values) {
    const wanted = new Set(values.map(text).filter(Boolean));
    const rows = this.view.facts(id, field);
    const said = new Set(rows.map((row) => row.value));
    this.withdraw(rows.filter((row) => !wanted.has(row.value)));
    wanted.forEach((value) => {
      if (!said.has(value)) this.add("fact", { entity_id: this.view.one(id), field, value, source: "reader", ...this.here });
    });
  }

  setSex(id, sex) {
    this.setField(id, "sex", sex);
    this.withdraw(this.view.facts(id, "gender")); // the same thing in words, of the language of the scan
  }

  /** `birth`: `{ date, place }`, or false when nothing is known. */
  setBirth(id, birth) {
    const { date, place } = birth || {};
    this.setField(id, "birth_date", date);
    this.setField(id, "birth_place", place);
  }

  /** Dying is news of the story, at the place of the reader. Being alive after all is a correction. */
  setDeath(id, death) {
    const wasDead = ["dead", "deceased"].includes(this.view.valueOf(id, "status"));
    if (!death) this.setField(id, "status", "alive");
    else if (!wasDead) this.setField(id, "status", "dead", { isNew: true });
    const { date, place } = death || {};
    this.setField(id, "death_date", date);
    this.setField(id, "death_place", place);
  }

  // —— Names ——

  nameRows(id) {
    return this.view.rowsOf("name", id);
  }

  /** A name refused or hidden stays so, unless that is taken back when it is wanted again. */
  allow(id, name) {
    this.withdraw(this.nameRows(id).filter((row) => row.kind === "refused" && fold(row.text) === fold(name)));
    this.withdraw(this.view.hiddenNames(id).filter((row) => fold(row.other) === fold(name)));
  }

  /** The old main name stays as another name. */
  setMain(id, name) {
    const wanted = text(name);
    if (!wanted) throw new Refused("name_needed", 400);
    const main = this.view.mainRow(id);
    if (main && main.text === wanted) return;
    this.allow(id, wanted);
    // Of two main names of the reader, the later one would win, or that of the device named last
    const mine = this.nameRows(id).filter((row) => row.kind === "main" && row.source === "reader");
    this.add(
      "name",
      // On the entity that gives the name, which is not always the one that stands for the others
      { entity_id: main ? main.entity_id : this.view.one(id), text: wanted, kind: "main", source: "reader", ...(main ? this.earliest([main, ...mine]) : this.here) },
      mine.map((row) => row.id)
    );
    mine
      .filter((row) => fold(row.text) !== fold(wanted))
      .forEach((row) => this.add("name", { entity_id: row.entity_id, text: row.text, kind: "alias", source: "reader", ...placeOf(row) }));
  }

  /** `names`: all the other names, as the page shows them after the edit. `newMain`: one that became the main name. */
  setAliases(id, names, newMain = "") {
    const wanted = new Map(names.map(text).filter(Boolean).map((name) => [fold(name), name]));
    const [main, ...others] = this.view.shownNames(id); // one that waits to be met is not taken out
    others
      .filter((name) => !wanted.has(fold(name)) && fold(name) !== fold(newMain))
      .forEach((name) => {
        const rows = this.nameRows(id).filter((row) => fold(row.text) === fold(name));
        this.add("name", { entity_id: this.view.one(id), text: name, kind: "refused", source: "reader", ...this.earliest(rows) });
      });
    const shown = new Set([main, ...others].map(fold));
    wanted.forEach((name, key) => {
      if (shown.has(key)) return;
      this.allow(id, name);
      // Hidden until the book uses it, but the reader knows it: then it is theirs, and shows
      const isHidden = this.view.names(id).some((known) => fold(known) === key);
      const isWritten = !isHidden && this.nameRows(id).some((row) => row.kind !== "refused" && fold(row.text) === key);
      if (!isWritten) this.add("name", { entity_id: this.view.one(id), text: name, kind: "alias", source: "reader", ...this.here });
    });
  }

  /** `{ book_index, chapter_index }` as a place. Without a chapter, the start of the volume. */
  placeFrom(gate) {
    const { series_id: series } = this.view.bookOf(this.view.place.story);
    const books = this.view.table("book").filter((book) => series != null && book.series_id === series);
    const number = gate && gate.book_index != null ? Number(gate.book_index) : Math.min(...books.map((book) => Number(book.series_number)));
    const book = books.find((one) => Number(one.series_number) === number) || (!gate && this.view.bookOf(this.view.place.story));
    const story = book && this.view.table("story").find((one) => one.book_id === book.id);
    if (!story) throw new Refused("unknown_book", 400);
    // Only the chapter is known: its end, late rather than early
    if (gate && gate.chapter_index != null) return { known_story: story.id, known_chapter: Number(gate.chapter_index), known_at: 1 };
    const chapters = this.view.table("chapter").filter((one) => one.story_id === story.id).map((one) => one.number);
    return { known_story: story.id, known_chapter: chapters.length ? Math.min(...chapters) : 0, known_at: 0 };
  }

  /**
   * Somebody is known from their first name on, so the names move, and nothing else. Only the first
   * ones when it is earlier: a name revealed later stays where it is.
   */
  setFirstAppearance(id, gate) {
    const place = this.placeFrom(gate);
    const numberOf = (story) => Number(this.view.bookOf(story).series_number) || 0;
    const ahead = numberOf(place.known_story) - numberOf(this.here.known_story);
    const isLater = ahead > 0 || (ahead === 0 && this.view.comparePlace(place, this.here) > 0);
    // Names between here and there move too. A view puts its own story last, so it has to be the later one
    const view = isLater ? new View(this.view.tables, { story: place.known_story, chapter: 0, whole: true }) : this.view;
    const rows = view.rowsOf("name", id).filter((row) => row.kind !== "refused");
    if (!rows.length) return;
    const first = rows.reduce((least, row) => (view.comparePlace(row, least) < 0 ? row : least));
    const isEarlier = view.comparePlace(place, first) < 0;
    const moved = rows.filter((row) => (isEarlier ? view.comparePlace(row, first) === 0 : view.comparePlace(row, place) < 0));
    this.withdraw(moved);
    moved.forEach(({ entity_id, text: name, kind, source, passage, named_as }) =>
      this.add("name", { entity_id, text: name, kind, source, passage, named_as, ...place })
    );
  }

  // —— Life events ——

  /** `events`: all of them after the edit; those that were there carry their `id`. */
  setEvents(id, events) {
    const before = new Map(this.view.lifeEvents(id).map((event) => [event.id, event]));
    const kept = new Set(events.map((event) => event.id).filter(Boolean));
    this.withdraw([...before.values()].filter((event) => !kept.has(event.id)));
    events.forEach((event) => {
      const old = event.id && before.get(event.id);
      if (event.id && !old) throw new Refused("missing_event");
      const row = { title: text(event.type), summary: text(event.note), date: text(event.date), passage: text(event.quote) };
      const where = text(event.place);
      if (old && where === (old.place || "") && Object.keys(row).every((column) => row[column] === (old[column] || ""))) return;
      if (!where && !Object.values(row).some(Boolean)) return;
      const place = old ? placeOf(old) : this.here;
      const filled = Object.fromEntries(Object.entries(row).filter(([, value]) => value));
      const made = this.add("event", { ...filled, note: LIFE, source: "reader", ...place }, old ? [old.id] : []);
      this.add("event_entity", { event_id: made, entity_id: this.view.one(id), role: "who", ...place });
      if (where) this.add("event_entity", { event_id: made, named_as: where, role: "where", ...place });
    });
  }

  // —— People ——

  setFields(id, fields) {
    const has = (key) => Object.hasOwn(fields, key);
    if (has("name")) this.setMain(id, fields.name);
    if (has("aliases")) this.setAliases(id, fields.aliases, fields.name);
    if (has("sex")) this.setSex(id, fields.sex);
    const isNew = this.fromHere;
    if (has("occupation")) this.setField(id, "occupation", fields.occupation, { isNew });
    if (has("birth")) this.setBirth(id, fields.birth);
    if (has("death")) this.setDeath(id, fields.death);
    Object.entries(fields.traits || {}).forEach(([field, value]) => this.setField(id, field, value, { isNew }));
    if (has("quotes")) this.setList(id, "quote", fields.quotes);
    if (has("firstMentions")) this.setList(id, "first_mention", fields.firstMentions);
    if (has("events")) this.setEvents(id, fields.events);
    if (has("visibleFrom")) this.setFirstAppearance(id, fields.visibleFrom);
  }

  createPerson({ name, aliases = [], sex, visibleFrom, ...fields }) {
    if (!text(name)) throw new Refused("name_needed", 400);
    const book = this.view.bookOf(this.view.place.story);
    const scope = book.series_id != null ? { scope_kind: "series", scope_id: book.series_id } : { scope_kind: "book", scope_id: book.id };
    const id = this.add("entity", scope);
    const first = visibleFrom ? this.placeFrom(visibleFrom) : this.here;
    this.add("name", { entity_id: id, text: text(name), kind: "main", source: "reader", ...first });
    this.setField(id, "kind", "person", { place: first });
    if (sex) this.setField(id, "sex", sex, { place: first });
    aliases.map(text).filter((alias) => alias && fold(alias) !== fold(name)).forEach((alias) =>
      this.add("name", { entity_id: id, text: alias, kind: "alias", source: "reader", ...this.here })
    );
    this.setFields(id, fields);
    return id;
  }

  /** `seen`: what this device holds of the others, so that a change it had not seen is noticed. */
  deletePerson(id, seen) {
    this.add("decision", {
      kind: "deleted",
      subject: this.view.one(id),
      other: seen.map(({ device, number }) => `${device}:${number}`).join(" ") || null,
      ...this.earliest(this.nameRows(id)),
    });
  }

  // —— Links ——

  /** The link the page asks for. `role` is what the other one is to `me`. */
  wanted({ me, other, role, myRole, theirRole, note, quote }) {
    const [mine, theirs] = [this.known(me), this.known(other)];
    const ends = {
      parent: { kind: "parent", nature: "birth", from_id: mine, to_id: theirs },
      child: { kind: "parent", nature: "birth", from_id: theirs, to_id: mine },
      spouse: { kind: "union", nature: "marriage", from_id: mine, to_id: theirs },
      sibling: { kind: "kin", degree: "sibling", from_id: mine, to_id: theirs },
      other: { kind: "tie", from_id: mine, to_id: theirs, word_from: text(myRole), word_to: text(theirRole) || null },
    }[role];
    if (!ends || (role === "other" && !ends.word_from)) throw new Refused("bad_form", 400);
    return { ...ends, note: text(note) || null, passage: text(quote) || null };
  }

  known(id) {
    if (!this.view.isKnown(id)) throw new Refused("missing_person");
    return this.view.one(id);
  }

  /** The same link, whichever scan wrote it: taking one row away would leave the other in sight. */
  twins(link) {
    const isSamePair = (one) =>
      (one.from_id === link.from_id && one.to_id === link.to_id) ||
      (isBothWays(link.kind) && one.from_id === link.to_id && one.to_id === link.from_id);
    return this.view
      .links(link.kind)
      .filter((one) => !one.part_of && isSamePair(one) && (one.degree || null) === (link.degree || null))
      .filter((one) => link.kind !== "tie" || (fold(one.word_from) === fold(link.word_from) && fold(one.word_to) === fold(link.word_to)));
  }

  partsOf(links) {
    const ids = new Set(links.map((link) => link.id));
    return this.view.links("tie").filter((part) => ids.has(part.part_of));
  }

  /** The word that unites two people comes from their ties. It goes with the last one. */
  uniting(link, gone) {
    if (link.kind !== "tie") return [];
    const isPair = (one) => [one.from_id, one.to_id].sort(compareText).join() === [link.from_id, link.to_id].sort(compareText).join();
    const isLeft = this.view.links("tie").some((one) => isPair(one) && !gone.some(({ id }) => id === one.id));
    return isLeft ? [] : this.view.links("word").filter(isPair);
  }

  find(id) {
    const link = this.view.links().find((one) => one.id === id);
    if (!link) throw new Refused("missing_link");
    return link;
  }

  addLink(op) {
    const link = this.wanted(op);
    const twins = this.twins(link);
    const isOver = (twin) => !wordsOf(this.view, tiesOf(this.view).find((tie) => tie.link.id === twin.id));
    if (link.kind === "tie" && twins.length && twins.every(isOver)) return this.turnLink(op); // it ended, and holds again
    const reason = refusal(link, this.view) || (twins.length ? "already_there" : null);
    if (reason) throw new Refused(reason);
    return this.add("link", { ...link, source: "reader", ...this.here });
  }

  removeLink(op) {
    const link = this.find(op.link);
    const gone = this.twins(link);
    gone.push(...this.partsOf(gone));
    this.withdraw([...gone, ...this.uniting(link, gone)]);
  }

  changeLink(op) {
    const old = this.find(op.link);
    const link = this.wanted(op);
    const gone = this.twins(old);
    const others = this.view.links(link.kind).filter((one) => !gone.some(({ id }) => id === one.id));
    const reason =
      refusal(link, { kindOf: (id) => this.view.kindOf(id), links: () => others }) ||
      (this.twins(link).some((one) => others.some(({ id }) => id === one.id)) ? "already_there" : null);
    if (reason) throw new Refused(reason);
    const isSame = this.twins(old).length && this.isAlike(old, link);
    // What the page does not show of the link stays with it: an adoption, a date
    const kept = isSame ? Object.fromEntries(["nature", "degree", "since", "until", "label", "said", "word_both"].map((column) => [column, old[column] ?? null])) : {};
    const id = this.add("link", { ...link, ...kept, source: "reader", ...this.earliest(gone) }, gone.map((one) => one.id));
    const parts = this.partsOf(gone);
    this.withdraw(parts);
    if (!isSame) this.withdraw(this.uniting(old, [...gone, ...parts]));
    else {
      parts.forEach((part) => {
        const { id: _, made_on, number, made_at, scan_id, ...columns } = part;
        this.add("link", { ...columns, from_id: link.from_id, to_id: link.to_id, part_of: id });
      });
    }
    return id;
  }

  /** Where a change "from here on" begins: the chapter asked for, or the place of the reader in it. */
  turningPlace(from) {
    const place = from ? this.placeFrom(from) : this.here;
    const isHere = place.known_story === this.here.known_story && place.known_chapter === this.here.known_chapter;
    return isHere || this.view.comparePlace(place, this.here) > 0 ? this.here : place;
  }

  /**
   * What two people are to each other changes with the story: the words that were true hold until
   * `from`, and the new ones from there on. Without words, the link ends there. A family tie stays.
   * @param {{me, other, from, myRole, theirRole, note, quote}} op
   */
  turnLink({ me, other, from, myRole, theirRole, note, quote }) {
    const place = this.turningPlace(from);
    const [mine, theirs] = [this.known(me), this.known(other)];
    const ties = tiesOf(this.view).filter(({ link }) => [link.from_id, link.to_id].sort(compareText).join() === [mine, theirs].sort(compareText).join());
    const isOld = (value, column) => ties.some(({ link, parts }) => [link, ...parts].some((row) => fold(row[column]) === fold(value)));
    const reason = { note: isOld(text(note), "note") ? null : text(note) || null, passage: isOld(text(quote), "passage") ? null : text(quote) || null };
    const wanted = new Map([[mine, split(text(myRole))], [theirs, split(text(theirRole))]]);
    [[mine, theirs], [theirs, mine]].forEach(([one, two]) => this.turnSide(ties, one, two, wanted.get(one), place, reason));
  }

  /** What `one` is to `two` from `place` on. */
  turnSide(ties, one, two, words, place, reason) {
    const own = ties.filter(({ link }) => link.from_id === one);
    if (!own.length) own.push(...this.inReturn(ties, one, two, words));
    const held = own.map((tie) => ({ tie, words: heldWords(this.view, tie), shown: split(wordsOf(this.view, tie)) }));
    const said = held.flatMap((side) => [...side.shown, ...side.words.map(({ text: word }) => word)]);
    const kept = words.filter((word) => said.some((old) => isSameWord(word, old)));
    const fresh = words.filter((word) => !kept.includes(word));
    const over = (word) => !kept.some((shown) => standsFor(shown, word)) && !isKinWord(word);

    held.forEach((side) => {
      const gone = new Map(side.words.filter(({ text: word }) => over(word)).map(({ text: word }) => [fold(word), word]));
      gone.forEach((word) => this.endWord(side.tie, word, place, fresh.length ? {} : reason));
    });

    if (!fresh.length) return;
    const host = own.find(({ link }) => this.view.comparePlace(link, place) <= 0);
    const row = { kind: "tie", from_id: one, to_id: two, source: "reader", ...reason, ...place };
    if (host) fresh.forEach((word) => this.add("link", { ...row, word_from: word, part_of: host.link.id }));
    else this.add("link", { ...row, word_from: words.join(" / ") });
  }

  /** When one row says what both are, the side that changes gets a row of its own, from the same place. */
  inReturn(ties, one, two, words) {
    return ties
      .filter((tie) => tie.link.from_id === two && tie.link.word_to)
      .filter((tie) => split(wordBack(this.view, tie)).sort().join() !== [...words].sort().join())
      .map(({ link }) => {
        const row = { kind: "tie", from_id: one, to_id: two, word_from: link.word_to, note: link.note, passage: link.passage, source: link.source, ...placeOf(link) };
        return { link: { ...row, id: this.add("link", row) }, parts: [] };
      });
  }

  /** A word of a tie holds until `place`. What was said of it later, or for good, no longer counts. */
  endWord({ link, parts }, word, place, reason = {}) {
    const row = { kind: "tie", from_id: link.from_id, to_id: link.to_id, word_from: word, part_of: link.id };
    const saying = parts.filter((part) => part.nature !== "ended" && isSameWord(part.word_from, word));
    const isLater = (part) => this.view.comparePlace(part, place) > 0;
    const lasting = saying.filter((part) => part.nature === "kept");
    this.withdraw([...new Set([...saying.filter(isLater), ...lasting])]);
    lasting.filter((part) => !isLater(part)).forEach((part) => this.add("link", { ...row, source: part.source, ...placeOf(part) }));
    // The tablet ends a word that a part has said before
    if (!saying.length && !isLater(link)) this.add("link", { ...row, source: link.source, ...placeOf(link) });
    this.add("link", { ...row, nature: "ended", source: "reader", ...reason, ...place });
  }

  /** Whether two links say the same of the same people, whatever their reason and quote. */
  isAlike(a, b) {
    return a.kind === b.kind && a.from_id === b.from_id && a.to_id === b.to_id && (a.degree || null) === (b.degree || null) &&
      fold(a.word_from) === fold(b.word_from) && fold(a.word_to) === fold(b.word_to);
  }
}

/**
 * Writes one edit as rows, all or none.
 * People are named by the ids of their entities, links and events by those of their rows.
 * @param {import("./store").Store} store
 * @param {{story: string, chapter: number, at: number}} place what the page was showing
 * @param {object} edit one of
 *   { kind: "person", person, fields }, { kind: "person", create: true, fields }, { kind: "delete", person },
 *   { kind: "relation", action: "add", me, other, role, myRole, theirRole, note, quote },
 *   { kind: "relation", action: "change", link, me, other, role, … }, { kind: "relation", action: "remove", link },
 *   { kind: "relation", action: "turn", me, other, from, myRole, theirRole, … }: a tie that changes with the story
 * @returns {string|undefined} the id of what was made
 * @throws {Refused}
 */
function writeEdit(store, place, edit) {
  return store.make((add) => apply(store, new View(store.tables(), place), add, edit));
}

function apply(store, view, add, edit) {
  const writer = new Writer(view, add, edit);
  if (edit.kind === "person" && edit.create) return writer.createPerson(edit.fields);
  if (edit.kind === "person") return writer.setFields(writer.known(edit.person), edit.fields);
  if (edit.kind === "delete") return writer.deletePerson(writer.known(edit.person), store.held());
  const action = edit.kind === "relation" && { add: "addLink", change: "changeLink", remove: "removeLink", turn: "turnLink" }[edit.action];
  if (!action) throw new Refused("bad_form", 400);
  return writer[action](edit);
}

/**
 * Writes what the page saved at once, all of it or nothing. Each edit sees what the ones before did.
 * @param {object[]} edits in the words of the page, see page-edits.js
 */
function writePageEdits(store, place, edits) {
  const { toRows, made } = translator();
  store.make((add) => {
    for (let i = 0; i < edits.length; i += 1) {
      const isWithNext = isChange(edits[i], edits[i + 1]);
      toRows(new View(store.tables(), place), edits[i], edits[i + 1]).forEach((edit) => {
        const id = apply(store, new View(store.tables(), place), add, edit);
        if (edit.create) made(edits[i], id);
      });
      if (isWithNext) i += 1;
    }
  });
}

module.exports = { writeEdit, writePageEdits };
