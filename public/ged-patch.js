/**
 * Surgical edits on GEDCOM text and its X-Ray sidecar.
 *
 * The companion only parses part of what the KOReader plugin writes. Rebuilding a
 * whole file from the parsed graph would drop the rest, so every edit here touches
 * only the lines it is about; all other lines stay byte-identical.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.GedPatch = factory();
})(typeof self !== "undefined" ? self : this, function () {
  const FIRST_MENTION = /premi[eè]re\s+mention|first\s+mention|primera\s+menci[oó]n/i;
  /** Order of level-1 blocks inside an INDI record, as the plugin writes them. */
  const INDI_ORDER = [
    "NAME", "SEX", "BIRT", "DEAT", "OCCU", "MENTION", "NOTE", "QUOT", "EVEN", "ASSO", "FAMS", "FAMC",
  ];
  const FAM_ORDER = ["HUSB", "WIFE", "NOTE", "QUOT", "CHIL"];

  const bare = (id) => String(id || "").replace(/@/g, "");
  const oneLine = (s) => String(s ?? "").replace(/\s*[\r\n]+\s*/g, " ").trim();
  const quoted = (s) => `"${oneLine(s).replace(/"/g, "'")}"`;
  const list = (value) =>
    Array.isArray(value)
      ? value.slice()
      : value && typeof value === "object"
        ? Object.keys(value).sort((a, b) => Number(a) - Number(b)).map((k) => value[k])
        : [];

  // —— Document ——————————————————————————————————————————————

  /** Split into records, each made of level-1 blocks. `stringify` gives the exact text back. */
  function parse(text) {
    const eol = text.includes("\r\n") ? "\r\n" : "\n";
    const doc = { eol, preamble: [], records: [] };
    let record = null;
    text.split(eol).forEach((line) => {
      if (/^\s*0 /.test(line)) {
        const m = line.trim().match(/^0 (@[^@]+@) (\S+)/);
        record = { id: m ? m[1] : null, type: m ? m[2] : line.trim().slice(2), head: [line], blocks: [], tail: [] };
        doc.records.push(record);
      } else if (!record) {
        doc.preamble.push(line);
      } else if (/^\s*1 /.test(line)) {
        record.tail.forEach((blank) => last(record).push(blank));
        record.tail = [];
        record.blocks.push([line]);
      } else if (!line.trim()) {
        record.tail.push(line);
      } else {
        const target = last(record);
        record.tail.forEach((blank) => target.push(blank));
        record.tail = [];
        target.push(line);
      }
    });
    return doc;
  }

  const last = (record) =>
    record.blocks.length ? record.blocks[record.blocks.length - 1] : record.head;

  function stringify(doc) {
    const lines = [...doc.preamble];
    doc.records.forEach((r) => lines.push(...r.head, ...r.blocks.flat(), ...r.tail));
    return lines.join(doc.eol);
  }

  const tagOf = (block) => (block[0].trim().match(/^1 (\S+)/) || [])[1] || "";
  const valueOf = (line) => line.trim().split(" ").slice(2).join(" ");
  const sub = (block, tag) => {
    const line = block.slice(1).find((l) => l.trim().startsWith(`2 ${tag} `) || l.trim() === `2 ${tag}`);
    return line ? valueOf(line) : "";
  };
  const record = (doc, id) => doc.records.find((r) => r.id === id) || null;
  const families = (doc) => doc.records.filter((r) => r.type === "FAM");
  const people = (doc) => doc.records.filter((r) => r.type === "INDI");
  const kind = (block) =>
    tagOf(block) === "QUOT" && FIRST_MENTION.test(sub(block, "TYPE")) ? "MENTION" : tagOf(block);

  /** Insert blocks where the plugin would have written them. */
  function insert(rec, blocks, order) {
    if (!blocks.length) return;
    const rank = (b) => {
      const at = order.indexOf(kind(b));
      return at < 0 ? order.length : at;
    };
    const own = rank(blocks[0]);
    let at = rec.blocks.findIndex((b) => rank(b) > own && order.includes(kind(b)));
    if (at < 0) at = rec.blocks.length;
    rec.blocks.splice(at, 0, ...blocks);
  }

  /** Replace every block matching `match`, keeping the position of the first one. */
  function replaceBlocks(rec, match, blocks, order = INDI_ORDER) {
    const at = rec.blocks.findIndex(match);
    rec.blocks = rec.blocks.filter((b, i) => {
      if (i < at) return true;
      return !match(b);
    });
    if (at >= 0) rec.blocks.splice(at, 0, ...blocks);
    else insert(rec, blocks, order);
  }

  // —— Person fields ————————————————————————————————————————————

  function gedName(name) {
    const clean = oneLine(name);
    if (!clean || clean.includes("/")) return clean || "Unknown //";
    const parts = clean.split(" ");
    if (parts.length < 2) return `${clean} //`;
    const surname = parts.pop();
    return `${parts.join(" ")} /${surname}/`;
  }

  function noteBlock(lines) {
    return [`1 NOTE ${lines[0] || ""}`, ...lines.slice(1).map((l) => `2 CONT ${l}`)];
  }

  const TRAITS = [
    ["physical_traits", "Traits physiques", "Physical traits"],
    ["mental_traits", "Traits mentaux", "Mental traits"],
    ["role", "Rôle", "Role"],
    ["opinions", "Opinions", "Opinions politiques|Political views|Political opinions"],
    ["decisive_actions", "Actions décisives principales", "Main decisive actions"],
  ];
  const TRAIT_WORDS = TRAITS.map(([, label, other]) => `${label}|${other}`).join("|");
  const TRAIT_SPLIT = new RegExp(`(?=(?:${TRAIT_WORDS})\\s*:)`, "i");
  const TRAIT_LINE = new RegExp(`^(${TRAIT_WORDS})\\s*:\\s*(.*)$`, "is");
  /** Lines the plugin adds after the traits; shown nowhere in the editor but kept. */
  const EXTRA_LINE = /^(Âge|Age|Status)\s*:/i;

  /** A note is one text where some lines start with a trait label. */
  function readNotes(notes) {
    const found = { description: [], extra: [] };
    TRAITS.forEach(([key]) => (found[key] = []));
    let current = "description";
    (notes || []).forEach((raw) => String(raw ?? "").split("\n").forEach((line) => {
      if (EXTRA_LINE.test(line.trim())) {
        current = "extra";
        return void found.extra.push(line.trim());
      }
      line.split(TRAIT_SPLIT).forEach((part) => {
        const m = part.trim().match(TRAIT_LINE);
        if (m) {
          const word = m[1].toLowerCase();
          current = TRAITS.find(([, label, other]) => `${label}|${other}`.toLowerCase().split("|").includes(word))[0];
        }
        const text = m ? m[2].trim() : part.trim();
        if (current === "description" || (text && !found[current].includes(text))) found[current].push(text);
      });
    }));
    const out = {};
    Object.keys(found).forEach((key) => (out[key] = found[key].join("\n").trim()));
    return out;
  }

  function noteLines(values) {
    const lines = values.description ? values.description.split(/\r?\n/) : [];
    TRAITS.forEach(([key, label]) => {
      if (values[key]) lines.push(...`${label} : ${values[key]}`.split(/\r?\n/));
    });
    if (values.extra) lines.push(...values.extra.split("\n"));
    return lines;
  }

  function eventBlock(ev) {
    const out = [`1 EVEN${ev.value ? ` ${oneLine(ev.value)}` : ""}`];
    if (ev.type) out.push(`2 TYPE ${oneLine(ev.type)}`);
    if (ev.date) out.push(`2 DATE ${oneLine(ev.date)}`);
    if (ev.place) out.push(`2 PLAC ${oneLine(ev.place)}`);
    if (ev.note) {
      String(ev.note).split(/\r?\n/).forEach((l, i) => out.push(i ? `3 CONT ${l}` : `2 NOTE ${l}`));
    }
    if (ev.quote) out.push(`2 QUOT ${quoted(ev.quote)}`);
    return out;
  }

  /** `fields` holds only what changed; absent keys leave their lines alone. */
  function patchPerson(doc, id, fields) {
    const rec = record(doc, id);
    if (!rec) return false;
    const has = (key) => Object.prototype.hasOwnProperty.call(fields, key);
    const is = (tag) => (b) => kind(b) === tag;

    if (has("name") || has("aliases")) {
      const block = rec.blocks.find(is("NAME")) || ["1 NAME Unknown //"];
      const next = block.slice();
      if (has("name")) next[0] = `1 NAME ${gedName(fields.name)}`;
      const nick = /^\s*2 (NICK|_AKA|AKA) /;
      const nicks = has("aliases")
        ? fields.aliases.map((a) => `2 NICK ${oneLine(a)}`)
        : next.slice(1).filter((l) => nick.test(l));
      const rest = next.slice(1).filter((l) => !nick.test(l));
      // Extra NAME lines are read as aliases too: fold them into the edited list
      let seen = false;
      rec.blocks = rec.blocks.filter((b) => {
        if (kind(b) !== "NAME") return true;
        if (!seen) return (seen = true);
        return !has("aliases");
      });
      const at = rec.blocks.findIndex(is("NAME"));
      const merged = [next[0], ...nicks, ...rest];
      if (at >= 0) rec.blocks[at] = merged;
      else insert(rec, [merged], INDI_ORDER);
    }
    if (has("sex")) replaceBlocks(rec, is("SEX"), fields.sex ? [[`1 SEX ${fields.sex}`]] : []);
    if (has("occupation")) {
      replaceBlocks(rec, is("OCCU"), fields.occupation ? [[`1 OCCU ${oneLine(fields.occupation)}`]] : []);
    }
    [["birth", "BIRT"], ["death", "DEAT"]].forEach(([key, tag]) => {
      if (!has(key)) return;
      const value = fields[key];
      if (!value) return replaceBlocks(rec, is(tag), []);
      const old = rec.blocks.find(is(tag)) || [`1 ${tag}`];
      const block = [old[0]];
      if (value.date) block.push(`2 DATE ${oneLine(value.date)}`);
      if (value.place) block.push(`2 PLAC ${oneLine(value.place)}`);
      block.push(...old.slice(1).filter((l) => !/^\s*2 (DATE|PLAC)\b/.test(l)));
      replaceBlocks(rec, is(tag), [block]);
    });
    if (has("firstMentions")) {
      const old = rec.blocks.find(is("MENTION"));
      const type = (old && sub(old, "TYPE")) || fields.firstMentionType || "First mention";
      replaceBlocks(rec, is("MENTION"), fields.firstMentions.map((q) => [`1 QUOT ${quoted(q)}`, `2 TYPE ${type}`]));
    }
    if (has("traits")) {
      const old = rec.blocks.filter(is("NOTE")).flatMap((b) => [valueOf(b[0]), ...b.slice(1).map(valueOf)]);
      const lines = noteLines({ ...readNotes(old), ...fields.traits });
      replaceBlocks(rec, is("NOTE"), lines.length ? [noteBlock(lines)] : []);
    }
    if (has("quotes")) replaceBlocks(rec, is("QUOT"), fields.quotes.map((q) => [`1 QUOT ${quoted(q)}`]));
    if (has("events")) {
      replaceBlocks(
        rec,
        (b) => kind(b) === "EVEN" && !FIRST_MENTION.test(sub(b, "TYPE")),
        fields.events.map(eventBlock)
      );
    }
    return true;
  }

  function nextId(doc, letter) {
    let max = 0;
    let width = 4;
    doc.records.forEach((r) => {
      const m = String(r.id || "").match(new RegExp(`^@${letter}(\\d+)@$`));
      if (!m) return;
      max = Math.max(max, Number(m[1]));
      width = Math.max(width, m[1].length);
    });
    return `@${letter}${String(max + 1).padStart(width, "0")}@`;
  }

  /**
   * Id for someone created on the website. The reader's device also knows people from
   * chapters this file does not show yet, so the next free number here may be taken there.
   */
  function newPersonId(doc) {
    let id;
    do id = `@I${900000 + Math.floor(Math.random() * 100000)}@`;
    while (record(doc, id));
    return id;
  }

  function addRecord(doc, rec) {
    const lastOf = (type) => doc.records.map((r) => r.type).lastIndexOf(type);
    let at = lastOf(rec.type);
    if (at < 0 && rec.type === "FAM") at = lastOf("INDI");
    if (at < 0) {
      const trailer = doc.records.findIndex((r) => /^TRLR/.test(r.type));
      at = (trailer < 0 ? doc.records.length : trailer) - 1;
    }
    const before = doc.records[at];
    if (before && !before.tail.length) before.tail.push("");
    doc.records.splice(at + 1, 0, rec);
    return rec;
  }

  function addPerson(doc, id, name) {
    if (record(doc, id)) return record(doc, id);
    return addRecord(doc, {
      id, type: "INDI", head: [`0 ${id} INDI`], blocks: [[`1 NAME ${gedName(name)}`]], tail: [""],
    });
  }

  // —— Families ——————————————————————————————————————————————

  const members = (fam, tag) =>
    fam.blocks.filter((b) => tagOf(b) === tag).map((b) => valueOf(b[0]).trim());
  const parentsOf = (fam) => [...members(fam, "HUSB"), ...members(fam, "WIFE")].filter(Boolean);
  const childrenOf = (fam) => members(fam, "CHIL").filter(Boolean);
  const sexOf = (doc, id) => {
    const block = record(doc, id)?.blocks.find((b) => tagOf(b) === "SEX");
    return block ? valueOf(block[0]).trim() : "";
  };

  function newFamily(doc, blocks) {
    const rec = { id: nextId(doc, "F"), type: "FAM", head: [], blocks: [], tail: [""] };
    rec.head = [`0 ${rec.id} FAM`];
    blocks.forEach((b) => insert(rec, [b], FAM_ORDER));
    return addRecord(doc, rec);
  }

  /** Drop families that no longer link anyone, then rewrite FAMS / FAMC of `ids`. */
  function settleFamilies(doc, ids) {
    const touched = new Set(ids);
    doc.records = doc.records.filter((r) => {
      if (r.type !== "FAM") return true;
      const everyone = [...parentsOf(r), ...childrenOf(r)];
      if (everyone.length > 1 || !everyone.some((id) => touched.has(id))) return true;
      everyone.forEach((id) => touched.add(id));
      return false;
    });
    touched.forEach((id) => {
      const rec = record(doc, id);
      if (!rec || rec.type !== "INDI") return;
      const fams = families(doc);
      [["FAMS", parentsOf], ["FAMC", childrenOf]].forEach(([tag, side]) => {
        const want = fams.filter((f) => side(f).includes(id)).map((f) => f.id);
        const have = rec.blocks.filter((b) => tagOf(b) === tag).map((b) => valueOf(b[0]).trim());
        if (want.join() === have.join()) return;
        replaceBlocks(rec, (b) => tagOf(b) === tag, want.map((f) => [`1 ${tag} ${f}`]));
      });
    });
  }

  const isParent = (doc, parent, child) =>
    families(doc).some((f) => parentsOf(f).includes(parent) && childrenOf(f).includes(child));

  function isAncestor(doc, ancestor, person) {
    const seen = new Set([person]);
    const queue = [person];
    const fams = families(doc);
    while (queue.length) {
      const id = queue.shift();
      for (const fam of fams) {
        if (!childrenOf(fam).includes(id)) continue;
        for (const parent of parentsOf(fam)) {
          if (parent === ancestor) return true;
          if (!seen.has(parent)) {
            seen.add(parent);
            queue.push(parent);
          }
        }
      }
    }
    return false;
  }

  function takeChild(fam, child) {
    const block = fam.blocks.find((b) => tagOf(b) === "CHIL" && valueOf(b[0]).trim() === child);
    fam.blocks = fam.blocks.filter((b) => !(tagOf(b) === "CHIL" && valueOf(b[0]).trim() === child));
    return block;
  }

  const parentTag = (doc, id) => (sexOf(doc, id) === "F" ? "WIFE" : "HUSB");

  function evidence(note, quote) {
    return [note ? `2 NOTE ${oneLine(note)}` : "", quote ? `2 QUOT ${quoted(quote)}` : ""].filter(Boolean);
  }

  function addParent(doc, parent, child, { note, quote } = {}) {
    if (isParent(doc, parent, child)) return "exists";
    if (parent === child || isAncestor(doc, child, parent)) return "cycle";
    const fams = families(doc);
    // A known parent married to the new one: the child belongs to that couple
    const single = fams.find((f) => childrenOf(f).includes(child) && parentsOf(f).length === 1);
    const couple = single && fams.find((f) => {
      const pair = parentsOf(f);
      return pair.length === 2 && pair.includes(parent) && pair.includes(parentsOf(single)[0]);
    });
    if (couple) {
      const block = takeChild(single, child);
      insert(couple, [[...block, ...evidence(note, quote)]], FAM_ORDER);
    } else {
      const block = [`1 CHIL ${child}`, ...evidence(note, quote)];
      const own = fams.find((f) => parentsOf(f).length === 1 && parentsOf(f)[0] === parent);
      if (own) insert(own, [block], FAM_ORDER);
      else newFamily(doc, [[`1 ${parentTag(doc, parent)} ${parent}`], block]);
    }
    settleFamilies(doc, [parent, child]);
    return "ok";
  }

  function removeParent(doc, parent, child) {
    let done = false;
    const touched = [parent, child];
    families(doc).forEach((fam) => {
      const pair = parentsOf(fam);
      if (!pair.includes(parent) || !childrenOf(fam).includes(child)) return;
      done = true;
      const block = takeChild(fam, child);
      const other = pair.find((id) => id !== parent);
      if (!other) return;
      touched.push(other);
      const own = families(doc).find((f) => parentsOf(f).length === 1 && parentsOf(f)[0] === other);
      if (own && childrenOf(own).includes(child)) return;
      if (own) insert(own, [block], FAM_ORDER);
      else newFamily(doc, [[`1 ${parentTag(doc, other)} ${other}`], block]);
    });
    settleFamilies(doc, touched);
    return done;
  }

  function addSpouse(doc, a, b, { note, quote } = {}) {
    if (a === b) return "cycle";
    if (families(doc).some((f) => parentsOf(f).includes(a) && parentsOf(f).includes(b))) return "exists";
    const wifeFirst = sexOf(doc, a) === "F" || (sexOf(doc, b) === "M" && sexOf(doc, a) !== "M");
    const [husb, wife] = wifeFirst && sexOf(doc, b) !== "F" ? [b, a] : [a, b];
    const blocks = [[`1 HUSB ${husb}`], [`1 WIFE ${wife}`]];
    if (note) blocks.push([`1 NOTE ${oneLine(note)}`]);
    if (quote) blocks.push([`1 QUOT ${quoted(quote)}`]);
    newFamily(doc, blocks);
    settleFamilies(doc, [a, b]);
    return "ok";
  }

  function removeSpouse(doc, a, b) {
    let done = false;
    families(doc).forEach((fam) => {
      if (!parentsOf(fam).includes(a) || !parentsOf(fam).includes(b)) return;
      done = true;
      const kids = fam.blocks.filter((x) => tagOf(x) === "CHIL");
      const wife = fam.blocks.find((x) => tagOf(x) === "WIFE");
      // Both stay parents of their children, just no longer a couple
      fam.blocks = fam.blocks.filter((x) => (kids.length ? tagOf(x) !== "WIFE" : !["WIFE", "HUSB"].includes(tagOf(x))));
      if (kids.length) newFamily(doc, [wife, ...kids.map((k) => k.slice())]);
      else doc.records = doc.records.filter((r) => r !== fam);
    });
    settleFamilies(doc, [a, b, ...families(doc).flatMap((f) =>
      parentsOf(f).includes(a) || parentsOf(f).includes(b) ? childrenOf(f) : [])]);
    return done;
  }

  function addSibling(doc, a, b, { note, quote } = {}) {
    if (a === b) return "cycle";
    if (families(doc).some((f) => childrenOf(f).includes(a) && childrenOf(f).includes(b))) return "exists";
    // Always a record of its own: joining an existing group would make everyone in it siblings
    newFamily(doc, [
      [`1 CHIL ${a}`, ...evidence(note, quote)],
      [`1 CHIL ${b}`, ...evidence(note, quote)],
    ]);
    settleFamilies(doc, [a, b]);
    return "ok";
  }

  /** Part two people listed as siblings without parents, keeping their other siblings. */
  function removeSibling(doc, a, b) {
    let done = false;
    const touched = [a, b];
    families(doc).forEach((fam) => {
      const kids = childrenOf(fam);
      if (parentsOf(fam).length || !kids.includes(a) || !kids.includes(b)) return;
      done = true;
      touched.push(...kids);
      const others = fam.blocks.filter((x) => tagOf(x) !== "CHIL" || valueOf(x[0]).trim() !== a);
      fam.blocks = fam.blocks.filter((x) => tagOf(x) !== "CHIL" || valueOf(x[0]).trim() !== b);
      if (kids.length > 2) newFamily(doc, others.map((x) => x.slice()));
    });
    settleFamilies(doc, touched);
    return done;
  }

  // —— Associations ——————————————————————————————————————————

  const isAsso = (other) => (b) => tagOf(b) === "ASSO" && valueOf(b[0]).trim() === other;

  function readAsso(block) {
    return {
      rela: sub(block, "RELA"),
      from: sub(block, "FROM"),
      to: sub(block, "TO"),
      note: sub(block, "NOTE"),
      quote: sub(block, "QUOT").replace(/^"|"$/g, ""),
    };
  }

  function assoBlock(other, rela, back, { note, quote } = {}) {
    const out = [`1 ASSO ${other}`, `2 RELA ${oneLine(rela)}`];
    if (back) out.push(`2 FROM ${oneLine(rela)}`, `2 TO ${oneLine(back)}`);
    return [...out, ...evidence(note, quote)];
  }

  function addAssociation(doc, a, b, { role, otherRole, note, quote }) {
    if (a === b) return "cycle";
    const own = record(doc, a);
    const other = record(doc, b);
    if (!own || !other || !oneLine(role)) return "invalid";
    const same = (x) => readAsso(x).rela.toLowerCase() === oneLine(role).toLowerCase();
    if (own.blocks.filter(isAsso(b)).some(same)) return "exists";
    insert(own, [assoBlock(b, role, otherRole, { note, quote })], INDI_ORDER);
    if (oneLine(otherRole)) {
      insert(other, [assoBlock(a, otherRole, role, { note, quote })], INDI_ORDER);
    }
    return "ok";
  }

  /** `rela` / `otherRela`: what a is to b and b is to a, as stored; empty when not recorded. */
  function removeAssociation(doc, a, b, { rela, otherRela }) {
    let done = false;
    const drop = (from, to, role) => {
      const rec = record(doc, from);
      if (!rec || role == null) return;
      const at = rec.blocks.findIndex((x) => isAsso(to)(x) && readAsso(x).rela === role);
      if (at < 0) return;
      rec.blocks.splice(at, 1);
      done = true;
    };
    drop(a, b, rela);
    drop(b, a, otherRela);
    return done;
  }

  // —— Listing ————————————————————————————————————————————————

  /** Every stored relation of one person, plus siblings implied by a shared parent. */
  function relations(doc, id) {
    const rows = [];
    const byKey = new Map();
    const family = (role, other, via) => {
      if (!other || other === id) return;
      const key = `${role}|${other}`;
      let row = byKey.get(key);
      if (!row) {
        row = { key, kind: "family", role, otherId: other, via: [], recorded: role !== "sibling" };
        byKey.set(key, row);
        rows.push(row);
      }
      if (role !== "sibling") return;
      if (via.length) via.forEach((p) => row.via.includes(p) || row.via.push(p));
      else row.recorded = true;
    };
    families(doc).forEach((fam) => {
      const parents = parentsOf(fam);
      const kids = childrenOf(fam);
      if (parents.includes(id)) {
        parents.forEach((p) => family("spouse", p));
        kids.forEach((c) => family("child", c));
      }
      if (kids.includes(id)) {
        parents.forEach((p) => family("parent", p));
        kids.forEach((c) => family("sibling", c, parents));
      }
    });

    const out = new Map();
    const push = (other, side, asso) => {
      if (!out.has(other)) out.set(other, { mine: [], theirs: [] });
      out.get(other)[side].push(asso);
    };
    people(doc).forEach((rec) => {
      rec.blocks.forEach((b) => {
        if (tagOf(b) !== "ASSO") return;
        const target = valueOf(b[0]).trim();
        if (rec.id === id) push(target, "mine", readAsso(b));
        else if (target === id) push(rec.id, "theirs", readAsso(b));
      });
    });
    out.forEach(({ mine, theirs }, other) => {
      for (let i = 0; i < Math.max(mine.length, theirs.length); i += 1) {
        const a = mine[i];
        const b = theirs[i];
        rows.push({
          key: `assoc|${other}|${i}`,
          kind: "assoc",
          role: "other",
          otherId: other,
          rela: a ? a.rela : null,
          otherRela: b ? b.rela : null,
          myRole: (a && (a.from || a.rela)) || (b && b.to) || "",
          theirRole: (b && (b.from || b.rela)) || (a && a.to) || "",
          note: (a && a.note) || (b && b.note) || "",
          quote: (a && a.quote) || (b && b.quote) || "",
        });
      }
    });
    return rows;
  }

  // —— Whole edits ————————————————————————————————————————————

  /** Combined label of a pair ("Allié / Oncle"): stale once one of its links changes. */
  function dropPairLabel(doc, side, a, b) {
    const same = (x, y) => (bare(x) === bare(a) && bare(y) === bare(b)) || (bare(x) === bare(b) && bare(y) === bare(a));
    const field = (rec, tag) => {
      const block = rec.blocks.find((x) => tagOf(x) === tag);
      return block ? valueOf(block[0]).trim() : "";
    };
    doc.records = doc.records.filter((r) => r.type !== "_PAIR" || !same(field(r, "FROM"), field(r, "TO")));
    [[a, b], [b, a]].forEach(([from, to]) => {
      const rec = record(doc, from);
      if (!rec) return;
      rec.blocks = rec.blocks.map((x) => (isAsso(to)(x) ? x.filter((l) => !/^\s*2 _LABL\b/.test(l)) : x));
    });
    if (side?.pair_labels) side.pair_labels = list(side.pair_labels).filter((p) => !same(p?.a, p?.b));
  }

  /** Apply one relation edit. Returns "ok", or why nothing changed. */
  function applyRelation(doc, side, op) {
    const { me, other, role } = op;
    let result = "ok";
    if (op.action === "add") {
      if (role === "parent") result = addParent(doc, other, me, op);
      else if (role === "child") result = addParent(doc, me, other, op);
      else if (role === "spouse") result = addSpouse(doc, me, other, op);
      else if (role === "sibling") result = addSibling(doc, me, other, op);
      else result = addAssociation(doc, me, other, { role: op.myRole, otherRole: op.theirRole, note: op.note, quote: op.quote });
    } else {
      let done;
      if (role === "parent") done = removeParent(doc, other, me);
      else if (role === "child") done = removeParent(doc, me, other);
      else if (role === "spouse") done = removeSpouse(doc, me, other);
      else if (role === "sibling") done = removeSibling(doc, me, other);
      else done = removeAssociation(doc, me, other, op);
      if (!done) result = "missing";
    }
    if (result === "ok") dropPairLabel(doc, side, me, other);
    if (op.action === "add" && side?.removed_links) {
      // Stating a link again overrides an earlier removal on the device
      const pair = [bare(me), bare(other)].sort().join("|");
      side.removed_links = list(side.removed_links).filter(
        (key) => String(key).split("|").slice(0, 2).sort().join("|") !== pair
      );
    }
    return result;
  }

  function deletePerson(doc, side, id) {
    const touched = [];
    families(doc).forEach((fam) => {
      const everyone = [...parentsOf(fam), ...childrenOf(fam)];
      if (!everyone.includes(id)) return;
      touched.push(...everyone);
      fam.blocks = fam.blocks.filter(
        (b) => !(["HUSB", "WIFE", "CHIL"].includes(tagOf(b)) && valueOf(b[0]).trim() === id)
      );
      if (!parentsOf(fam).length && !childrenOf(fam).length) doc.records = doc.records.filter((r) => r !== fam);
    });
    doc.records = doc.records.filter((r) => {
      if (r.id === id) return false;
      if (r.type !== "_PAIR") return true;
      return !r.blocks.some((b) => valueOf(b[0]).trim() === id);
    });
    people(doc).forEach((rec) => {
      rec.blocks = rec.blocks.filter((b) => !isAsso(id)(b));
    });
    settleFamilies(doc, touched.filter((x) => x !== id));
    if (side?.people) {
      delete side.people[bare(id)];
      delete side.people[id];
    }
    if (side?.pair_labels) {
      side.pair_labels = list(side.pair_labels).filter((p) => bare(p?.a) !== bare(id) && bare(p?.b) !== bare(id));
    }
  }

  // —— Sidecar ————————————————————————————————————————————————

  function patchSidecarPerson(side, id, fields) {
    if (!side || side.format !== "xray-character-map-sidecar") return;
    // An empty Lua table is exported as a list
    if (!side.people || Array.isArray(side.people)) side.people = {};
    const key = side.people[id] ? id : bare(id);
    const person = (side.people[key] = side.people[key] || {});
    const has = (name) => Object.prototype.hasOwnProperty.call(fields, name);
    const set = (name, value) => {
      if (value == null || value === "") delete person[name];
      else person[name] = value;
    };
    if (has("name")) set("name", oneLine(fields.name));
    if (has("aliases")) person.aliases = fields.aliases.map(oneLine);
    if (has("sex")) {
      const french = Object.values(side.people).some((p) => /^(f[ée]minin|masculin)$/i.test(p?.gender || ""));
      set("gender", fields.sex === "M" ? (french ? "Masculin" : "Male") : fields.sex === "F" ? (french ? "Féminin" : "Female") : null);
    }
    if (has("occupation")) set("occupation", fields.occupation);
    if (has("birth")) {
      set("birth_date", fields.birth?.date);
      set("birth_place", fields.birth?.place);
    }
    if (has("death")) {
      set("death_date", fields.death?.date);
      set("death_place", fields.death?.place);
    }
    if (has("quotes")) person.quotes = fields.quotes.map(oneLine);
    if (has("firstMentions")) set("first_mention", oneLine(fields.firstMentions[0] || ""));
    if (has("events")) {
      person.events = fields.events.map((ev) => {
        const out = {};
        ["type", "date", "place", "note", "quote", "value"].forEach((k) => ev[k] && (out[k] = ev[k]));
        return out;
      });
    }
    if (has("traits")) {
      Object.entries(fields.traits).forEach(([name, value]) => {
        set(name, value);
        if (name === "opinions") set("political_opinions", value);
      });
    }
    if (has("visibleFrom")) set("visible_from", fields.visibleFrom || null);
  }

  /**
   * Replay saved edits on a document. Repeating an edit that is already in there
   * changes nothing, so the same list can be applied to every newer copy.
   * @returns {boolean} false when a person to edit does not exist
   */
  function applyEdits(doc, side, edits) {
    let complete = true;
    edits.forEach((edit) => {
      if (edit.kind === "relation") {
        if (record(doc, edit.me) && record(doc, edit.other)) applyRelation(doc, side, edit);
        else complete = false;
        return;
      }
      if (edit.create) addPerson(doc, edit.person, edit.fields.name);
      if (!record(doc, edit.person)) {
        // Deleting someone who is already gone is what was asked for
        if (edit.kind !== "delete") complete = false;
        return;
      }
      if (edit.kind === "delete") return deletePerson(doc, side, edit.person);
      patchPerson(doc, edit.person, edit.fields);
      patchSidecarPerson(side, edit.person, edit.fields);
    });
    return complete;
  }

  return {
    readNotes, newPersonId, applyEdits,
    parse, stringify, record, people, relations, patchPerson, patchSidecarPerson,
    applyRelation, addPerson, deletePerson, nextId, bare, list,
  };
});
