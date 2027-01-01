"use strict";

// What the reader may know, at one place of one story. The only file that decides it: nothing else
// reads the rows, so that nothing from later in the book gets out.
//
// The same rules as xray_view.lua of the plugin. Both answer tests/model-cases.json; the rules are
// written in docs/model-cases.md of the plugin. A view is made for one place and thrown away.

const { compareText, fold } = require("./text");
const { data: rules, fixedFields, sourceRank } = require("./rules");

const EVERYTHING = { chapter: Infinity, at: 1 };
// Entities shared beyond a story of a collection, and beyond a series
const SHARED_IN_BOOK = new Set(["book", "series", "library"]);
const SHARED_IN_LIBRARY = new Set(["library"]);
const ENTITY_COLUMNS = {
  name: ["entity_id"],
  fact: ["entity_id"],
  link: ["from_id", "to_id"],
  event_entity: ["entity_id"],
};
const DEAD = new Set(["dead", "deceased"]);
const SEVERAL = new Set(["quote", "first_mention"]); // fields where two values are not a conflict
const LINK_SAYS = ["nature", "degree", "word_from", "word_to", "word_both", "since", "until", "note", "passage"];

function groupBy(rows, keyOf) {
  const groups = new Map();
  rows.forEach((row) => {
    const key = keyOf(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  });
  return groups;
}

/** Which row was made last. Never by `made_at`: a clock may be wrong by years. */
const compareMade = (a, b) => compareText(a.made_on, b.made_on) || a.number - b.number;

class View {
  /**
   * @param {Object<string, object[]>} tables the rows of each table
   * @param {{story: string, chapter: number, at?: number, whole?: boolean}} place
   */
  constructor(tables, place) {
    this.tables = tables;
    this.place = place;
    this.cache = new Map();
    this.findReach();
  }

  once(key, make) {
    if (!this.cache.has(key)) this.cache.set(key, make());
    return this.cache.get(key);
  }

  table(name) {
    return this.tables[name] || [];
  }

  bookOf(storyId) {
    const story = this.table("story").find(({ id }) => id === storyId);
    return this.table("book").find(({ id }) => id === story.book_id);
  }

  /** How far each story is in reach, and which of two stories comes later. */
  findReach() {
    const { story: open, chapter, at = 0, whole } = this.place;
    const books = new Map(this.table("book").map((book) => [book.id, book]));
    const reading = new Map(this.table("reading").map((row) => [row.story_id, row]));
    const stories = this.table("story").filter((story) => books.has(story.book_id));
    const here = stories.find((story) => story.id === open);
    if (!here) throw new Error("view: unknown story");
    const hereBook = books.get(here.book_id);

    this.reach = new Map();
    this.order = new Map();
    stories.forEach((story) => {
      const book = books.get(story.book_id);
      const reached = reading.get(story.id);
      const sameBook = story.book_id === here.book_id;
      const sameSeries = hereBook.series_id != null && book.series_id === hereBook.series_id;
      if (story.id === open) {
        this.reach.set(open, { limit: whole ? EVERYTHING : { chapter, at } });
      } else if (sameBook) {
        if (reached) this.reach.set(story.id, { limit: reached, shared: SHARED_IN_BOOK });
      } else if (sameSeries) {
        // An earlier volume counts as read; a later one is never shown
        if (book.series_number != null && hereBook.series_number != null && book.series_number < hereBook.series_number) {
          this.reach.set(story.id, { limit: EVERYTHING });
        }
      } else if (reached) {
        this.reach.set(story.id, { limit: reached, shared: SHARED_IN_LIBRARY });
      }
      const group = story.id === open ? 3 : sameSeries ? 2 : sameBook ? 1 : 0;
      this.order.set(story.id, [group, book.series_number || 0, story.number || 0]);
    });
  }

  /** Below zero when `a` is told before `b`. */
  comparePlace(a, b) {
    if (a.known_story !== b.known_story) {
      const x = this.order.get(a.known_story);
      const y = this.order.get(b.known_story);
      return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || compareText(a.known_story, b.known_story);
    }
    return a.known_chapter - b.known_chapter || a.known_at - b.known_at;
  }

  inReach(name, row) {
    const reach = this.reach.get(row.known_story);
    if (!reach) return false;
    const { limit, shared } = reach;
    if (row.known_chapter > limit.chapter || (row.known_chapter === limit.chapter && row.known_at > limit.at)) return false;
    if (!shared) return true;
    const scopes = this.once("scopes", () => new Map(this.table("entity").map((entity) => [entity.id, entity.scope_kind])));
    return Boolean(ENTITY_COLUMNS[name]) && ENTITY_COLUMNS[name].every((column) => shared.has(scopes.get(row[column])));
  }

  /** The rows of a table that stand here, the earliest first. */
  rows(name) {
    return this.once(`rows ${name}`, () => {
      const withdrawn = this.once("withdrawn", () =>
        new Set(this.table("decision").filter((row) => row.kind === "withdrawn").map((row) => row.subject))
      );
      const replacedBy = this.once("replaced", () => groupBy(this.table("replaces"), (row) => row.old_id));
      const reached = this.table(name).filter((row) => this.inReach(name, row));
      const here = new Set(reached.map((row) => row.id));
      return reached
        .filter((row) => !withdrawn.has(row.id) && !(replacedBy.get(row.id) || []).some(({ new_id: id }) => here.has(id)))
        .sort((a, b) => this.comparePlace(a, b) || compareMade(a, b));
    });
  }

  /** Entities that are one, seen from here: the smallest id stands for all, whatever the links say. */
  joined() {
    return this.once("joined", () => {
      const above = new Map();
      const parted = [];
      const leaves = new Set(); // those a link starts from: their name gives way
      const top = (id) => {
        let last = id;
        while (above.has(last)) last = above.get(last);
        return last;
      };
      this.rows("link").forEach((row) => {
        if (row.kind !== "same") return;
        if (row.nature === "not") {
          parted.push([row.from_id, row.to_id]);
          return;
        }
        leaves.add(row.from_id);
        const [small, great] = [top(row.from_id), top(row.to_id)].sort(compareText);
        if (small !== great) above.set(great, small);
      });
      return { top, parted, leaves };
    });
  }

  one(id) {
    return this.joined().top(id);
  }

  /**
   * Whose a row is. After a wrong merge was undone, what was learnt meanwhile sits on the wrong
   * entity: the name used by the text says whose it is.
   */
  ownerOf(row, column = "entity_id") {
    const id = row[column];
    const { top, parted } = this.joined();
    if (row.named_as && parted.length) {
      const called = this.once("called", () => {
        const names = new Map();
        const own = this.rows("name").filter((name) => !name.named_as);
        own.forEach((name) => {
          if (!names.has(name.entity_id)) names.set(name.entity_id, new Set());
          names.get(name.entity_id).add(fold(name.text));
        });
        // A refusal in reach wins, whichever of the two was written first
        own.filter((name) => name.kind === "refused").forEach((name) => names.get(name.entity_id).delete(fold(name.text)));
        return names;
      });
      const said = fold(row.named_as);
      const isCalled = (entity) => Boolean(called.get(entity)?.has(said));
      for (const [a, b] of parted) {
        for (const [mine, other] of [[a, b], [b, a]]) {
          if (id === mine && top(mine) !== top(other) && isCalled(other) && !isCalled(mine)) return top(other);
        }
      }
    }
    return top(id);
  }

  rowsOf(name, id) {
    const groups = this.once(`owned ${name}`, () => groupBy(this.rows(name), (row) => this.ownerOf(row)));
    return groups.get(this.one(id)) || [];
  }

  /** The row that gives the main name, or null. */
  mainRow(id) {
    const rows = this.rowsOf("name", id);
    const { leaves } = this.joined();
    let main = null;
    rows.forEach((row) => {
      if (row.kind !== "main") return;
      const gives = leaves.has(row.entity_id);
      const gave = main && leaves.has(main.entity_id);
      if (!main || (gave && !gives) || (gave === gives && sourceRank.get(row.source) >= sourceRank.get(main.source))) main = row;
    });
    return main || rows[0] || null;
  }

  /** Decisions to leave a name out of what is shown, although the book still uses it for this person. */
  hiddenNames(id) {
    const entity = this.one(id);
    return this.rows("decision").filter((row) => row.kind === "name_hidden" && this.one(row.subject) === entity);
  }

  /** The main name first, then the others in the order they are met. Empty: not known here. */
  names(id) {
    const entity = this.one(id);
    return this.once(`names ${entity}`, () => {
      const deleted = this.once("deleted", () =>
        new Set(this.rows("decision").filter((row) => row.kind === "deleted").map((row) => this.one(row.subject)))
      );
      if (deleted.has(entity)) return [];
      const rows = this.rowsOf("name", entity);
      const main = this.mainRow(entity);
      if (!main) return [];
      const seen = new Set(rows.filter((row) => row.kind === "refused").map((row) => fold(row.text)));
      this.hiddenNames(entity).forEach((row) => seen.add(fold(row.other)));
      seen.add(fold(main.text));
      const names = [main.text]; // the main one is never hidden
      rows.forEach((row) => {
        const key = fold(row.text);
        if (seen.has(key)) return;
        seen.add(key);
        names.push(row.text);
      });
      return names;
    });
  }

  /**
   * The names of a person that may be shown: the main one, and the others once the book has used them.
   * The AI knows from history what somebody will be called later, and a name can tell the story as well
   * as a date. The tablet, which has the text, says where each name is first met (`names_met`); what the
   * reader wrote always shows. Somebody added since it last looked waits for the next time, late rather
   * than early. A tablet that looks for no name at all hides none.
   */
  shownNames(id) {
    const names = this.names(id);
    const entity = this.one(id);
    const met = this.once("names met", () => groupBy(this.table("housekeeping").filter(({ key }) => key === "names_met"), ({ owner }) => this.one(owner)));
    if (!met.size) return names;
    const shown = new Set(this.rowsOf("name", entity).filter((row) => row.source === "reader" && row.kind !== "refused").map((row) => fold(row.text)));
    (met.get(entity) || []).forEach(({ value }) =>
      Object.entries(JSON.parse(value).names || {}).forEach(([name, [story, chapter, at]]) => {
        if (this.inReach("name", { entity_id: entity, known_story: story, known_chapter: chapter, known_at: at })) shown.add(fold(name));
      })
    );
    return names.filter((name, i) => i === 0 || shown.has(fold(name)));
  }

  nameOf(id) {
    return this.names(id)[0] ?? null;
  }

  isKnown(id) {
    return this.names(id).length > 0;
  }

  /** Every row of a field that holds several values, such as the phrases somebody said. */
  facts(id, field) {
    if (!this.isKnown(id)) return [];
    const entity = this.one(id);
    return this.once(`fields ${entity}`, () => groupBy(this.rowsOf("fact", entity), (row) => row.field)).get(field) || [];
  }

  /**
   * The row that holds for a field, or null. What never changes (birth): the best source, then the
   * latest. What does (role): the latest, then the best source.
   */
  fact(id, field, story = null) {
    const bySource = (a, b) => sourceRank.get(a.source) - sourceRank.get(b.source);
    const byPlace = (a, b) => this.comparePlace(a, b);
    const [first, second] = fixedFields.has(field) ? [bySource, byPlace] : [byPlace, bySource];
    return this.facts(id, field)
      .filter((row) => !story || row.known_story === story)
      .reduce((best, row) => (!best || (first(best, row) || second(best, row) || compareMade(best, row)) < 0 ? row : best), null);
  }

  valueOf(id, field) {
    return this.fact(id, field)?.value ?? null;
  }

  /** The row that holds in each story, the open one first, then backwards. */
  factByStory(id, field) {
    const stories = new Set(this.facts(id, field).map((row) => row.known_story));
    return [...stories].map((story) => this.fact(id, field, story)).sort((a, b) => this.comparePlace(b, a));
  }

  /**
   * Whether the story has told that somebody is dead. The date of a death proves nothing: the AI knows
   * it from history, and may give it long before. The same rule as the plugin (xray_person_status.lua):
   * a death counts unless the person comes back in two or more later chapters of that volume, as the
   * next volume may begin with an old sheet that still says "alive". What the reader wrote is final.
   */
  isToldDead(id) {
    const last = this.fact(id, "status");
    if (last && DEAD.has(fold(last.value))) return true;
    const dated = ["death_date", "death_place"].map((field) => this.fact(id, field)).filter(Boolean);
    if (dated.some((row) => row.source === "reader")) return true;
    // Told without a date: the sheet may mix two people of one name
    if (last?.source === "reader" || !dated.length) return false;
    const said = [...this.facts(id, "status")].sort((a, b) => this.comparePlace(b, a));
    const aliveIn = new Map(); // story -> the chapters that say so after the last death told there
    return said.some((row) => {
      const chapters = aliveIn.get(row.known_story) || new Set();
      if (DEAD.has(fold(row.value))) return chapters.size < 2;
      aliveIn.set(row.known_story, chapters.add(row.known_chapter));
      return false;
    });
  }

  kindOf(id) {
    return this.valueOf(id, "kind");
  }

  /** Links whose two ends are known here, given with the entities that stand for them. */
  links(kind = null, id = null) {
    const all = this.once("links", () =>
      this.rows("link")
        .filter((row) => row.kind !== "same")
        // `named_as` of a link is the name of its first end
        .map((row) => ({ ...row, from_id: this.ownerOf(row, "from_id"), to_id: this.one(row.to_id) }))
        .filter((link) => link.from_id !== link.to_id && this.isKnown(link.from_id) && this.isKnown(link.to_id))
    );
    const entity = id && this.one(id);
    return all.filter((link) => (!kind || link.kind === kind) && (!entity || link.from_id === entity || link.to_id === entity));
  }

  /** Everybody and everything known here, each once. */
  entities(kind = null) {
    const ids = new Set(this.rows("name").map((row) => this.ownerOf(row)));
    return [...ids].filter((id) => this.isKnown(id) && (!kind || this.kindOf(id) === kind)).sort(compareText);
  }

  /** Events told so far in the open story, or in another one within reach. */
  events(story = this.place.story) {
    return this.rows("event").filter((row) => row.known_story === story && !row.part_of);
  }

  partsOf(eventId) {
    const parts = this.once("parts", () => groupBy(this.rows("event").filter((row) => row.part_of), (row) => row.part_of));
    return [...(parts.get(eventId) || [])]
      .sort((a, b) => (a.position || 0) - (b.position || 0) || compareText(a.id, b.id));
  }

  roleRows(eventId, role) {
    const roles = this.once("roles", () => groupBy(this.rows("event_entity"), (row) => row.event_id));
    return (roles.get(eventId) || []).filter((row) => !role || row.role === role);
  }

  /** Who or what is recognised in an event. */
  tookPart(eventId, role = null) {
    const ids = this.roleRows(eventId, role).filter((row) => row.entity_id).map((row) => this.one(row.entity_id));
    return [...new Set(ids)].filter((id) => this.isKnown(id));
  }

  /**
   * The moments and journeys of a chapter that the page has come to, though the event they belong to
   * tells the whole chapter and is only known at its end. None names somebody not known yet.
   */
  partsReached(story, chapter) {
    const isTold = new Set(this.rows("event").filter((row) => !row.part_of).map((row) => row.id));
    return this.rows("event")
      .filter((row) => row.part_of && !isTold.has(row.part_of) && row.known_story === story && row.known_chapter === chapter)
      .filter((row) => this.roleRows(row.id, "who").every((who) => !who.entity_id || this.isKnown(who.entity_id)));
  }

  /** The events of a person's life, which are not those of the timeline, each with its place. */
  lifeEvents(id) {
    const lives = this.once("lives", () => {
      const events = this.rows("event").filter((row) => row.note === "life");
      const shown = events.map((row) => ({ ...row, place: this.saidIn(row.id, "where")[0] || null }));
      return groupBy(shown.flatMap((event) => this.tookPart(event.id, "who").map((who) => ({ who, event }))), ({ who }) => who);
    });
    return (lives.get(this.one(id)) || []).map(({ event }) => event);
  }

  /**
   * What the reader has said in two ways on two devices, neither knowing of the other. Found without
   * any clock: the two rows stand, and both corrected the same one, or none.
   * @returns {{entity: string, field?: string, link?: string, emptied?: string, deleted?: string, rows: string[]}[]}
   */
  conflicts() {
    const replaced = this.once("replaces what", () => groupBy(this.table("replaces"), (row) => row.new_id));
    /** The first rows of the chain that led to this one; none when it corrects nothing. */
    const rootsOf = (id) => {
      const roots = new Set();
      const seen = new Set([id]);
      const waiting = [id];
      while (waiting.length) {
        (replaced.get(waiting.pop()) || []).forEach(({ old_id: old }) => {
          if (seen.has(old)) return;
          seen.add(old);
          if (replaced.has(old)) waiting.push(old);
          else roots.add(old);
        });
      }
      return roots;
    };
    const isApart = (a, b, needsRoot) => {
      if (a.made_on === b.made_on) return false;
      const [x, y] = [rootsOf(a.id), rootsOf(b.id)];
      return x.size || y.size ? [...x].some((id) => y.has(id)) : !needsRoot;
    };
    const found = [];
    /** Of rows about one thing, those that some other contradicts. */
    const search = (rows, about, isOther, needsRoot = false) => {
      const at = rows.filter((a) => rows.some((b) => isOther(a, b) && isApart(a, b, needsRoot)));
      if (at.length) found.push({ ...about, rows: at.map(({ id }) => id).sort(compareText) });
    };
    const byReader = (name) => this.rows(name).filter((row) => row.source === "reader");

    groupBy(byReader("fact").filter(({ field }) => !SEVERAL.has(field)), (row) => JSON.stringify([this.ownerOf(row), row.field])).forEach((rows, key) => {
      const [entity, field] = JSON.parse(key);
      if (!this.isKnown(entity)) return;
      // A role of chapter 3 and one of chapter 9 are both true
      search(rows, { entity, field }, (a, b) => a.value !== b.value && (fixedFields.has(field) || this.comparePlace(a, b) === 0));
    });
    groupBy(byReader("name").filter(({ kind }) => kind === "main"), (row) => this.ownerOf(row)).forEach((rows, entity) => {
      if (this.isKnown(entity)) search(rows, { entity, field: "name" }, (a, b) => a.text !== b.text);
    });
    const pairOf = ({ kind, from_id: from, to_id: to }) =>
      JSON.stringify([kind, ...(rules.links[kind]?.both_ways || kind === "kin" ? [from, to].sort(compareText) : [from, to])]);
    groupBy(this.links().filter((row) => row.source === "reader" && !row.part_of), pairOf).forEach((rows, key) => {
      const [link, entity, other] = JSON.parse(key);
      const isOther = (a, b) => LINK_SAYS.some((column) => (a[column] || null) !== (b[column] || null));
      // Two people may well have two ties: only two changes of the same one are a conflict
      search(rows, { entity, other, link }, isOther, link === "tie" || link === "word");
    });

    // Emptied here, changed there. "reader" says that a person asked for it, not the program
    const facts = new Map(this.table("fact").map((row) => [row.id, row]));
    this.rows("decision").filter(({ kind, other }) => kind === "withdrawn" && other === "reader").forEach((decision) => {
      const gone = facts.get(decision.subject);
      if (!gone) return;
      const entity = this.ownerOf(gone);
      const firstOf = (row) => { const roots = rootsOf(row.id); return roots.size ? roots : new Set([row.id]); };
      const chain = firstOf(gone);
      const rows = byReader("fact").filter(
        (row) => row.made_on !== decision.made_on && row.field === gone.field && this.ownerOf(row) === entity && [...firstOf(row)].some((id) => chain.has(id))
      );
      if (rows.length && this.isKnown(entity)) found.push({ entity, field: gone.field, emptied: decision.id, rows: rows.map(({ id }) => id).sort(compareText) });
    });

    this.rows("decision").filter(({ kind }) => kind === "deleted").forEach((decision) => {
      const entity = this.one(decision.subject);
      const seen = new Map((decision.other || "").split(" ").filter(Boolean).map((one) => {
        const cut = one.lastIndexOf(":");
        return [one.slice(0, cut), Number(one.slice(cut + 1))];
      }));
      const isNews = (row) => row.source === "reader" && row.made_on !== decision.made_on && row.number > (seen.get(row.made_on) || 0);
      const unseen = Object.entries(ENTITY_COLUMNS).flatMap(([name, columns]) =>
        this.rows(name).filter((row) => isNews(row) && columns.some((column) => row[column] && this.one(row[column]) === entity))
      );
      if (unseen.length) found.push({ entity, deleted: decision.id, rows: unseen.map(({ id }) => id).sort(compareText) });
    });
    return found.sort((a, b) => compareText(JSON.stringify(a), JSON.stringify(b)));
  }

  /** The words of the text for who or where, whether anybody is recognised or not. */
  saidIn(eventId, role) {
    return this.roleRows(eventId, role)
      .map((row) => row.named_as || this.nameOf(row.entity_id))
      .filter(Boolean);
  }
}

module.exports = { View };
