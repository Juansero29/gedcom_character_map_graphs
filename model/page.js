"use strict";

// What the page draws, made from what the reader may know at one place (view.js): a family tree as
// GEDCOM and the rest beside it, as the tablet writes them, so that the page reads both alike.
//
// Everything here comes from a View: nothing the reader has not reached can get out.

const { compareText, fold } = require("./text");
const { treeAt, tiesOf } = require("./tree");
const { View } = require("./view");
const { shortWords, wordsOf, wordBack, endedBetween, stillTrue } = require("./relation-words");

// The labels that graph.js looks for in the notes of a person, in the language of the files
const TRAITS = [
  ["physical_traits", "Traits physiques"],
  ["mental_traits", "Traits mentaux"],
  ["role", "Rôle"],
  ["opinions", "Opinions"],
  ["decisive_actions", "Actions décisives principales"],
];
const CHANGING = ["role", "occupation", "description"];
const pairOf = (a, b) => [a, b].sort(compareText).join("|");
const bare = (id) => String(id).replace(/@/g, "");

/**
 * The ids of the page. The tablet numbers its people ("I0012"), and names them so with each page
 * turned; somebody made on the website goes by the id of the entity until then.
 */
class PageIds {
  constructor(view) {
    this.view = view;
    this.number = new Map();
    this.entity = new Map();
    view.table("housekeeping").filter(({ key }) => key === "person").forEach(({ owner, value }) => {
      const top = view.one(owner);
      const id = `@${String(value).replace(/@/g, "")}@`;
      if (!this.number.has(top) || top === owner) this.number.set(top, id);
      this.entity.set(id, top);
    });
  }

  /** Null for somebody the tablet knows but leaves off the graph, such as a historical figure. */
  of(entity) {
    const top = this.view.one(entity);
    if (this.number.has(top)) return this.number.get(top);
    return top.startsWith("site-") ? `@I-${top.replace(":", "_")}@` : null; // the page knows a person by the "I"
  }

  /** @returns {string|null} the entity behind an id of the page */
  entityOf(id) {
    const wanted = `@${String(id).replace(/@/g, "")}@`;
    if (this.entity.has(wanted)) return this.entity.get(wanted);
    const [, device, number] = wanted.match(/^@I-(site-[0-9a-f]+)_(\d+)@$/) || [];
    return device ? this.view.one(`${device}:${number}`) : null;
  }
}

function numberOfBook(view, story) {
  return Number(view.bookOf(story).series_number) || 1;
}

const gateOf = (view, row) => ({
  book_index: numberOfBook(view, row.known_story),
  chapter_index: row.known_chapter,
  chapter_pct: row.known_at,
});

/** One tag of GEDCOM with its text; more lines follow it one level down. Nothing for an empty text. */
function tag(level, name, text) {
  const [first, ...others] = String(text ?? "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return first ? [`${level} ${name} ${first}`, ...others.map((line) => `${level + 1} CONT ${line}`)] : [];
}
const oneLine = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
const quoted = (text) => (oneLine(text) ? `"${oneLine(text).replace(/"/g, "'")}"` : "");
const evidence = (level, row) => [...tag(level, "NOTE", oneLine(row?.note)), ...tag(level, "QUOT", quoted(row?.passage))];

function personRecord(view, entity, id) {
  const value = (field) => view.valueOf(entity, field) || "";
  const [name, ...others] = view.shownNames(entity);
  const dated = (tagName, date, place, isKnown = date || place) => (isKnown ? [`1 ${tagName}`, ...tag(2, "DATE", date), ...tag(2, "PLAC", place)] : []);
  const gender = fold(value("gender"));
  const sex = value("sex") || (/^(m|masculin|male|masculino)$/.test(gender) ? "M" : /^(f|f[ée]minin|female|femenino)$/.test(gender) ? "F" : "");
  const isDead = view.isToldDead(entity);
  const notes = [
    value("description"),
    ...TRAITS.filter(([field]) => value(field)).map(([field, label]) => `${label} : ${oneLine(value(field))}`),
    value("age") && `Âge : ${value("age")}`,
  ];
  return [
    `0 ${id} INDI`,
    ...tag(1, "NAME", name),
    ...others.flatMap((other) => tag(2, "NICK", oneLine(other))),
    ...tag(1, "SEX", sex),
    ...dated("BIRT", value("birth_date"), value("birth_place")),
    ...(isDead ? dated("DEAT", value("death_date"), value("death_place"), true) : []),
    ...tag(1, "OCCU", oneLine(value("occupation") || value("role"))),
    ...view.facts(entity, "first_mention").flatMap((row) => [...tag(1, "QUOT", quoted(row.value)), "2 TYPE First mention"]),
    ...tag(1, "NOTE", notes.filter(Boolean).join("\n")),
    ...view.facts(entity, "quote").flatMap((row) => tag(1, "QUOT", quoted(row.value))),
    ...view.lifeEvents(entity).flatMap((event) => [
      "1 EVEN",
      ...tag(2, "TYPE", oneLine(event.title)),
      ...tag(2, "DATE", event.date),
      ...tag(2, "PLAC", event.place),
      ...evidence(2, { note: event.summary, passage: event.passage }),
    ]),
  ];
}

/** Why a tie is what it is now. What explained a word that has ended does not explain the next one. */
function reasonNow(view, { link, parts }) {
  const told = [...parts].sort((a, b) => view.comparePlace(a, b));
  const turned = told.filter(({ nature }) => nature === "ended").at(-1);
  const { note = null, passage = null } = told.filter((part) => (part.note || part.passage) && (!turned || view.comparePlace(part, turned) >= 0)).at(-1) || (turned ? {} : link);
  return { note, passage };
}

/** What each tie says here, from both sides: `{ from, to, word, back, link }`, without those that ended. */
function tiesSaid(view, ties) {
  const own = new Map(ties.map((tie) => [`${tie.link.from_id}|${tie.link.to_id}`, tie]));
  return ties.flatMap((tie) => {
    const { from_id: from, to_id: to, word_to: both } = tie.link;
    const word = wordsOf(view, tie);
    if (!word) return []; // the story has ended all of it
    const other = own.get(`${to}|${from}`);
    // The other side may have changed since in its own row
    const back = other?.parts.some(({ nature }) => nature === "ended") ? wordsOf(view, other) || null : wordBack(view, tie);
    const link = { ...tie.link, ...reasonNow(view, tie) };
    // One row says what both are; the page wants a line on each side
    const isAlone = both && !other;
    return [{ from, to, word, back, link }, ...(isAlone ? [{ from: to, to: from, word: back, back: word, link: { ...link, said: null } }] : [])];
  });
}

/**
 * What ties said at earlier places, for the page to go back through the chapters. Only for two people
 * whose tie was told in several chapters.
 * @returns {{a: string, b: string, steps: {book_index, chapter_index, words: string[], back: string[]}[]}[]}
 *   `words`: what the first is to the second, from that chapter on; `back` the other way round
 */
function tieHistory(view, ties, ids) {
  const pairs = new Map();
  ties.forEach(({ link, parts }) => {
    const pair = pairOf(link.from_id, link.to_id);
    pairs.set(pair, [...(pairs.get(pair) || []), link, ...parts]);
  });
  const chapterOf = (row) => `${row.known_story}|${row.known_chapter}`;
  const places = new Map();
  const changing = [...pairs].filter(([, rows]) => new Set(rows.map(chapterOf)).size > 1);
  changing.forEach(([, rows]) => rows.forEach((row) => places.set(chapterOf(row), row)));
  const { story, chapter } = view.place;
  const seen = new Map([...places].map(([key, row]) => {
    const isHere = row.known_story === story && row.known_chapter === chapter;
    const then = isHere ? view : new View(view.tables, { story: row.known_story, chapter: row.known_chapter, at: 1 });
    const said = new Map();
    tiesSaid(then, tiesOf(then)).forEach(({ from, to, word }) => {
      const way = `${view.one(from)}|${view.one(to)}`;
      said.set(way, [...(said.get(way) || []), word]);
    });
    return [key, said];
  }));
  return changing.flatMap(([pair, rows]) => {
    const [one, two] = pair.split("|");
    const [a, b] = [ids.of(one), ids.of(two)];
    if (!a || !b) return [];
    const told = [...new Map([...rows].sort((x, y) => view.comparePlace(x, y)).map((row) => [chapterOf(row), row]))];
    const steps = told.map(([key, row]) => ({
      ...gateOf(view, row),
      words: seen.get(key).get(`${one}|${two}`) || [],
      back: seen.get(key).get(`${two}|${one}`) || [],
    }));
    return [{ a: bare(a), b: bare(b), steps }];
  });
}

/** The ties of each person of the graph, as lines of their record. */
function tieLines(view, ties, ids) {
  const lines = new Map();
  const add = (from, to, word, back, link) => {
    const [me, other] = [ids.of(from), ids.of(to)];
    if (!me || !other) return;
    if (!lines.has(me)) lines.set(me, []);
    const both = link.said || back;
    lines.get(me).push(
      `1 ASSO ${other}`,
      ...tag(2, "RELA", oneLine(word)),
      ...(both ? [...tag(2, "FROM", oneLine(link.said || word)), ...tag(2, "TO", oneLine(back))] : []),
      ...tag(2, "_LABL", oneLine(link.label)),
      ...evidence(2, link)
    );
  };
  tiesSaid(view, ties).forEach(({ from, to, word, back, link }) => add(from, to, word, back, link));
  return lines;
}

function familyRecords(view, families, ids) {
  const unions = new Map(view.links("union").map((row) => [pairOf(row.from_id, row.to_id), row]));
  const births = new Map(view.links("parent").map((row) => [`${row.from_id}|${row.to_id}`, row]));
  const kin = view.links("kin");
  return families.flatMap(({ parents, children }, index) => {
    const isWoman = (id) => view.valueOf(id, "sex") === "F";
    const [husband, wife] = parents.length === 2
      ? isWoman(parents[0]) && !isWoman(parents[1]) ? [parents[1], parents[0]] : parents
      : parents.length && isWoman(parents[0]) ? [null, parents[0]] : [parents[0], null];
    const born = (child) => parents.map((parent) => births.get(`${child}|${parent}`)).filter(Boolean);
    const lines = children.flatMap((child) => {
      const id = ids.of(child);
      if (!id) return [];
      const rows = parents.length ? born(child) : kin.filter((row) => row.from_id === child || row.to_id === child);
      return [`1 CHIL ${id}`, ...evidence(2, rows.find((row) => row.passage) || rows[0])];
    });
    const heads = [["HUSB", husband], ["WIFE", wife]].filter(([, id]) => id && ids.of(id)).map(([name, id]) => `1 ${name} ${ids.of(id)}`);
    return heads.length + lines.length
      ? [`0 @F${index + 1}@ FAM`, ...heads, ...evidence(1, husband && wife && unions.get(pairOf(husband, wife))), ...lines]
      : [];
  });
}

/** What each person's record says of their families: other programs need it on both sides. */
function familyPointers(lines) {
  const pointers = new Map();
  let family = "";
  lines.forEach((line) => {
    const [, id] = line.match(/^0 (@F\d+@) FAM$/) || [];
    if (id) family = id;
    const [, role, person] = line.match(/^1 (HUSB|WIFE|CHIL) (@.+@)$/) || [];
    if (role) pointers.set(person, [...(pointers.get(person) || []), `1 ${role === "CHIL" ? "FAMC" : "FAMS"} ${family}`]);
  });
  return pointers;
}

/** Links the reader took out, which the families would still imply: a brother is one by his parents. */
function removedLinks(view, ids) {
  return view.rows("decision").filter(({ kind }) => /^link_refused(:(sibling|parent))?$/.test(kind)).flatMap((row) => {
    const [a, b] = [ids.of(row.subject), ids.of(row.other)].map((id) => id && bare(id));
    if (!a || !b) return [];
    const kind = row.kind.split(":")[1];
    if (!kind) return [`${a}|${b}`];
    return [kind === "parent" ? `${a}|${b}|parent` : `${pairOf(a, b)}|${kind}`];
  });
}

/** The words that unite two people, shown on their line. */
function pairLabels(view, ids) {
  const uniting = new Map();
  const ended = endedBetween(view);
  view.links("word").forEach((row) => {
    const text = stillTrue(row.word_both, ended(row.from_id, row.to_id));
    if (!text) return;
    const pair = pairOf(row.from_id, row.to_id);
    uniting.set(pair, [...(uniting.get(pair) || []), { text, row }]);
  });
  return [...uniting].map(([pair, said]) => {
    const [a, b] = pair.split("|").map((id) => ids.of(id));
    return a && b ? { a: bare(a), b: bare(b), label: shortWords(view, said) } : null;
  }).filter(Boolean);
}

/**
 * Events of one chapter as one timeline: every event reached, in the order they are told.
 * @param {object[]} unlocked moments and journeys reached before the event they belong to
 */
function narrativeOf(view, ids, events, unlocked, isReading) {
  const people = (event) => view.tookPart(event.id, "who").map((id) => ids.of(id)).filter(Boolean);
  const where = (event, role = "where") => view.saidIn(event.id, role)[0] || "";
  const moments = [];
  const travels = [];
  const addParts = (parts) => {
    const told = parts.filter((part) => part.note !== "journey");
    told.forEach((part) =>
      moments.push({ label: part.title || "", summary: part.summary || "", at: part.date, place: where(part) || undefined, characters: people(part) })
    );
    parts.filter((part) => part.note === "journey").forEach((part) =>
      travels.push({ label: part.title || "", summary: part.summary || "", from: where(part, "from"), to: where(part, "to"), characters: people(part) })
    );
    return told;
  };
  events.forEach((event) => {
    const told = addParts(view.partsOf(event.id));
    // Told in one go: its title is that of the chapter, so its text says what it is
    if (!told.length) {
      moments.push({ label: event.summary || event.title || "", summary: "", at: event.start || event.date, place: where(event) || undefined, characters: people(event) });
    }
  });
  addParts(unlocked);
  // One without a date happens when the one before it does, or it would move among the others
  let known = moments.find(({ at }) => at)?.at;
  moments.forEach((moment) => {
    if (moment.at) known = moment.at;
    else if (known) moment.at = known;
  });
  const first = (column) => events.map((event) => event[column]).find(Boolean) || "";
  return {
    start: first("start") || first("date") || moments[0]?.at || "",
    end: events.map((event) => event.until || event.date).filter(Boolean).at(-1) || moments.at(-1)?.at || "",
    spanLabel: first("span") || first("date_said"),
    location: events.map((event) => where(event)).find(Boolean) || moments.at(-1)?.place || "",
    note: events.length === 1 ? first("note") : "",
    sourceQuote: first("passage"),
    moments,
    travels,
    ...(isReading && { reached_only: true }),
  };
}

/** The people and places that the text of a chapter names, as the tablet found them; null when it did not look. */
function namedIn(view, ids, chapter) {
  const row = view.table("housekeeping").find(({ owner, key }) => key === "named" && owner === chapter.id);
  if (!row) return null;
  const { people = [], places = [] } = JSON.parse(row.value);
  const known = (list) => [...new Set(list.map((id) => view.one(id)))].filter((id) => view.isKnown(id));
  return { named: known(people).map((id) => ids.of(id)).filter(Boolean), named_places: known(places).map((id) => view.nameOf(id)) };
}

/** Whether the rows say where in the chapter its moments are, or only that they are over at its end. */
function hasPlacesInside(view, story, chapter) {
  return view.table("event").some((row) => row.part_of && row.known_story === story && row.known_chapter === chapter && row.known_at < 1);
}

/** The volumes of the series up to the one that is open, with the chapters begun. */
function booksOf(view, ids, fromTablet) {
  const { story: open, chapter: here, whole, at = 0 } = view.place;
  const { series_id: series } = view.bookOf(open);
  const reached = view.table("story").filter((story) => {
    if (story.id === open) return true;
    return series != null && view.bookOf(story.id).series_id === series && view.reach.has(story.id);
  });
  return reached
    .map((story) => {
      const book = view.bookOf(story.id);
      const index = numberOfBook(view, story.id);
      const events = view.events(story.id).filter((event) => event.note !== "life");
      const chapters = view
        .table("chapter")
        .filter((chapter) => chapter.story_id === story.id && (story.id !== open || whole || chapter.number <= here))
        .sort((a, b) => a.number - b.number)
        .map((chapter) => {
          const isReading = story.id === open && !whole && chapter.number === here && at < 1;
          return {
            chapter_index: chapter.number,
            title: chapter.title || "",
            narrative: narrativeOf(
              view,
              ids,
              events.filter((event) => event.known_chapter === chapter.number),
              isReading ? view.partsReached(story.id, chapter.number) : [],
              isReading
            ),
            ...fromTablet(index, chapter.number, isReading && !hasPlacesInside(view, story.id, chapter.number)),
            ...namedIn(view, ids, chapter),
          };
        });
      return { index, title: book.title, chapters };
    })
    .sort((a, b) => a.index - b.index);
}

function placesOf(view) {
  return view
    .entities("place")
    .map((entity) => {
      const value = (field) => view.valueOf(entity, field) || undefined;
      const number = (field) => (value(field) === undefined ? undefined : Number(value(field)));
      const [name, ...aliases] = view.names(entity);
      const first = view.rowsOf("name", entity)[0];
      return {
        name,
        aliases,
        lat: number("latitude"),
        lon: number("longitude"),
        geo_accuracy_km: number("accuracy_km"),
        wikipedia_url: value("wikipedia_url"),
        wikipedia_title: value("wikipedia_title"),
        wikipedia_lang: value("wikipedia_lang"),
        description: value("description"),
        source_book: numberOfBook(view, first.known_story),
      };
    })
    .filter(({ lat, lon }) => Number.isFinite(lat) && Number.isFinite(lon));
}

/**
 * @param {import("./view").View} view
 * @param {{fromTablet?: (book: number, chapter: number, isLocked: boolean) => object}} options what an
 *   older tablet said in its files only: whom and what the text of a chapter names, and, when the rows
 *   keep them all for the end (`isLocked`), the events reached of the chapter being read
 * @returns {{ged: string, sidecar: object}}
 */
function pageOf(view, { fromTablet = () => ({}) } = {}) {
  const ids = new PageIds(view);
  const people = view
    .entities("person")
    .map((entity) => [entity, ids.of(entity)])
    .filter(([, id]) => id)
    .sort((a, b) => compareText(a[1], b[1]));
  const { families, ties } = treeAt(view);
  const lines = tieLines(view, ties, ids);
  const households = familyRecords(view, families, ids);
  const pointers = familyPointers(households);
  const ged = [
    "0 HEAD",
    "1 SOUR XRAY_COMPANION",
    "1 GEDC",
    "2 VERS 5.5.1",
    "2 FORM LINEAGE-LINKED",
    "1 CHAR UTF-8",
    ...people.flatMap(([entity, id]) => [...personRecord(view, entity, id), ...(lines.get(id) || []), ...(pointers.get(id) || [])]),
    ...households,
    "0 TRLR",
    "",
  ].join("\n");
  const book = view.bookOf(view.place.story);
  const series = view.table("series").find(({ id }) => id === book.series_id);
  return {
    ged,
    sidecar: {
      format: "xray-character-map-sidecar",
      version: 2,
      series_slug: book.series_id ?? book.id,
      series_name: series ? series.title : book.title,
      book_index: numberOfBook(view, view.place.story),
      chapter_index: view.place.chapter,
      books: booksOf(view, ids, fromTablet),
      places: placesOf(view),
      people: Object.fromEntries(
        people.map(([entity, id]) => {
          const [name, ...aliases] = view.shownNames(entity);
          // Where the value shown was told: the page asks how far back a correction goes
          const told = Object.fromEntries(CHANGING.map((field) => [field, view.fact(entity, field)]).filter(([, row]) => row).map(([field, row]) => [field, gateOf(view, row)]));
          const first = view.rowsOf("name", entity).find((row) => row.kind !== "refused");
          return [bare(id), { name, aliases, visible_from: gateOf(view, first), told }];
        })
      ),
      pair_labels: pairLabels(view, ids),
      tie_history: tieHistory(view, ties, ids),
      removed_links: removedLinks(view, ids),
    },
  };
}

module.exports = { pageOf, PageIds };
