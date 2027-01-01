/**
 * Character editor: identity, relations, portrait and quotes of one person.
 *
 * Nothing leaves the page until Save. What is sent then is the list of changes, not
 * the whole file, so a sync that arrives while the editor is open is not overwritten.
 */
(function () {
  const G = window.GedPatch;
  const t = (key, vars) => window.t(key, vars);
  const te = (key, vars) => window.t(`editor.${key}`, vars);
  const esc = (value) => escapeHtml(value);

  const TRAITS = [
    { key: "physical_traits", title: "traitsPhysical" },
    { key: "mental_traits", title: "traitsMental" },
    { key: "role", title: "role" },
    { key: "opinions", title: "opinions" },
    { key: "decisive_actions", title: "decisiveActions" },
  ];
  const TABS = ["identity", "relations", "portrait", "story"];
  const GROUPS = ["parent", "spouse", "child", "sibling", "other"];

  let ed = null;

  // —— Reading the person ————————————————————————————————————————

  const strip = (s) => String(s || "").trim().replace(/^"|"$/g, "").trim();

  function readFields(person) {
    const { description, extra, ...traits } = G.readNotes(person.notes);
    return {
      name: person.name || "",
      sex: ["M", "F"].includes(person.sex) ? person.sex : "",
      aliases: (person.nicknames || []).slice(),
      occupation: person.occupation || "",
      birthDate: person.birth?.date ? formatDateForUi(person.birth.date) : "",
      birthPlace: person.birth?.place || "",
      dead: Boolean(person.death?.status),
      deathDate: person.death?.date ? formatDateForUi(person.death.date) : "",
      deathPlace: person.death?.place || "",
      lead: description,
      ...traits,
      quotes: (person.quotes || []).map((q) => (typeof q === "string" ? q : q?.text || "")).filter(Boolean),
      firstMentions: (person.firstMentions || []).slice(),
      events: (person.events || []).filter((e) => !isFirstMentionEvent(e)).map((e) => ({
        value: e.value || "",
        type: e.type || "",
        date: e.date || "",
        place: e.place || "",
        note: (e.notes || []).join("\n"),
        quote: strip((e.citations || [])[0]),
      })),
      book: person.visibleFrom?.book_index ?? "",
      chapter: person.visibleFrom?.chapter_index ?? "",
    };
  }

  const MONTHS = {
    JAN: /^(jan|janv|january|janvier|ene|enero)$/, FEB: /^(feb|fev|fevr|february|fevrier|febrero)$/,
    MAR: /^(mar|mars|march|marzo)$/, APR: /^(apr|avr|abr|april|avril|abril)$/, MAY: /^(may|mai|mayo)$/,
    JUN: /^(jun|june|juin|junio)$/, JUL: /^(jul|juil|july|juillet|julio)$/, AUG: /^(aug|aout|ago|august|agosto)$/,
    SEP: /^(sep|sept|september|septembre|septiembre)$/, OCT: /^(oct|october|octobre|octubre)$/,
    NOV: /^(nov|november|novembre|noviembre)$/, DEC: /^(dec|dic|december|decembre|diciembre)$/,
  };

  /** "vers 1293" / "7 juin 1316" → "ABT 1293" / "7 JUN 1316". */
  function toGedDate(input) {
    const raw = String(input || "").trim();
    const plain = raw.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    const range = plain.match(/^(?:entre|between|bet)\s+(.+?)\s+(?:et|and|y)\s+(.+)$/);
    if (range) return `BET ${toGedDate(range[1])} AND ${toGedDate(range[2])}`;
    const lead = plain.match(/^(vers|environ|circa|about|abt|hacia|~|avant|before|bef|antes de|apres|after|aft|despues de|estime|estimated|est|estimado|calcule|calculated|cal|calculado)\s*(.+)$/);
    if (lead && /\d/.test(lead[2])) {
      const word = lead[1];
      const mod = /^(avant|before|bef|antes)/.test(word) ? "BEF"
        : /^(apres|after|aft|despues)/.test(word) ? "AFT"
          : /^est/.test(word) ? "EST" : /^cal/.test(word) ? "CAL" : "ABT";
      return `${mod} ${toGedDate(lead[2])}`;
    }
    const day = plain.match(/^(?:(\d{1,2})(?:er)?\s+)?([a-z]+)\.?\s+(\d{3,4})$/);
    const month = day && Object.keys(MONTHS).find((k) => MONTHS[k].test(day[2]));
    if (month) return [day[1] ? Number(day[1]) : "", month, day[3]].filter(Boolean).join(" ");
    return raw;
  }

  // —— Opening ————————————————————————————————————————————————

  function directoryOf(current) {
    const parsed = parseGedcom(current.ged);
    if (current.sidecar) {
      applySidecarToParsed(parsed, normalizeSidecarPayload(JSON.parse(JSON.stringify(current.sidecar))));
    }
    return new Map(parsed.nodes.map((n) => [n.id, n]));
  }

  /**
   * @param {object|null} person null for a new character
   * @param {{tab?: string, otherId?: string, add?: boolean}} options
   *   `otherId` opens the relation with that person, or a new one when `add` is set
   */
  function open(person, options = {}) {
    if (ed) return;
    const current = window.graphDocument?.current();
    if (!current?.ged) return toast(te("noDocument"), true);
    if (window.isEarlierVersion) return toast(t("earlierVersion"), true);
    if (isEditLocked()) return toast(t("editLockedOtherTab"), true);
    if (!acquireEditLock()) return toast(t("editLockFailed"), true);

    const people = directoryOf(current);
    let subject = person && people.get(person.id);
    const isNew = !person;
    if (person && !subject) {
      releaseEditLock();
      return toast(te("personMissing"), true);
    }
    if (isNew) {
      const id = window.graphDocument.newPersonId(G.parse(current.ged));
      const at = window.graphDocument.position();
      subject = { id, name: "", visibleFrom: at.book ? { book_index: at.book, chapter_index: at.chapter } : null };
      people.set(id, subject);
    }
    const initial = readFields(subject);
    ed = {
      id: subject.id,
      isNew,
      subject,
      people,
      baseGed: current.ged,
      exportedAt: current.sidecar?.exported_at || null,
      removedLinks: new Set(G.list(current.sidecar?.removed_links)),
      initial,
      fields: JSON.parse(JSON.stringify(initial)),
      steps: [],
      tab: TABS.includes(options.tab) ? options.tab : "identity",
      composer: null,
      filter: "",
      notice: null,
      saving: false,
    };
    editingPersonId = ed.id;
    d3.selectAll("body > .tooltip, .tooltip").style("display", "none");
    refreshRelations();
    if (options.otherId && people.has(options.otherId)) {
      const row = !options.add && ed.rows.find((r) => r.otherId === options.otherId && !locked(r));
      if (row) startComposer(row);
      else if (options.add) startComposer(null, options.otherId);
      else ed.filter = people.get(options.otherId).name;
    }
    mount();
  }

  function close() {
    if (!ed) return;
    ed = null;
    editingPersonId = null;
    dirty = window.dirty = false;
    document.body.classList.remove("is-editing-person");
    document.getElementById("modalContainer")?.classList.remove("is-editing");
    releaseEditLock();
  }

  function cancel() {
    if (!ed || ed.saving) return;
    if (isChanged() && !window.confirm(te("confirmDiscard"))) return;
    const { subject, isNew } = ed;
    close();
    if (isNew) return hideCharacterSheet();
    showModalContent(graphPerson(subject.id) || subject);
  }

  const graphPerson = (id) => (window.allNodes || []).find((n) => n.id === id) || null;

  // —— Changes ————————————————————————————————————————————————

  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const cleaned = (values) => values.map((v) => v.trim()).filter(Boolean);
  const usedEvents = (events) => events.filter((e) => e.type || e.date || e.place || e.note || e.value);

  /** Only what differs from the opened version, in the shape GedPatch expects. */
  function changedFields() {
    const a = ed.initial;
    const b = ed.fields;
    const out = {};
    const differs = (...keys) => keys.some((k) => !same(a[k], b[k]));
    const date = (key, stored) => (same(a[key], b[key]) ? stored : toGedDate(b[key])) || "";
    if (differs("name") || ed.isNew) out.name = b.name.trim();
    if (differs("sex")) out.sex = b.sex;
    if (differs("aliases")) out.aliases = b.aliases;
    if (differs("occupation")) out.occupation = b.occupation.trim();
    if (differs("birthDate", "birthPlace")) {
      const birth = { date: date("birthDate", ed.subject.birth?.date), place: b.birthPlace.trim() };
      out.birth = birth.date || birth.place ? birth : false;
    }
    if (differs("dead", "deathDate", "deathPlace")) {
      out.death = b.dead
        ? { date: date("deathDate", ed.subject.death?.date), place: b.deathPlace.trim() }
        : false;
    }
    const traitKeys = ["lead", ...TRAITS.map((x) => x.key)];
    if (differs(...traitKeys)) {
      out.traits = {};
      traitKeys.filter((k) => differs(k)).forEach((k) => (out.traits[k === "lead" ? "description" : k] = b[k].trim()));
    }
    if (!same(cleaned(a.quotes), cleaned(b.quotes))) out.quotes = cleaned(b.quotes);
    if (!same(cleaned(a.firstMentions), cleaned(b.firstMentions))) {
      out.firstMentions = cleaned(b.firstMentions);
      out.firstMentionType = { fr: "Première mention", es: "Primera mención" }[window.getLang()];
    }
    if (!same(usedEvents(a.events), usedEvents(b.events))) out.events = usedEvents(b.events);
    if (differs("book", "chapter") || (ed.isNew && b.book !== "")) {
      const gate = {};
      if (b.book !== "") gate.book_index = Number(b.book);
      if (b.chapter !== "") gate.chapter_index = Number(b.chapter);
      out.visibleFrom = Object.keys(gate).length ? gate : false;
    }
    return out;
  }

  const changeCount = () => {
    const { firstMentionType, ...fields } = changedFields();
    return Object.keys(fields).length + ed.steps.length;
  };
  const isChanged = () => (ed.isNew ? Boolean(ed.fields.name.trim() || ed.steps.length) : changeCount() > 0);

  function problems() {
    const f = ed.fields;
    const out = [];
    const name = f.name.trim();
    const bad = (value) => value.trim() && !/\d/.test(value);
    if (!name) out.push(["identity", "name", te("errName")]);
    const year = (value) => parseGedDateParts(toGedDate(value))?.year ?? null;
    const twin = name && [...ed.people.values()].find(
      (p) => p.id !== ed.id && String(p.name).toLowerCase() === name.toLowerCase()
        && (parseGedDateParts(p.birth?.date)?.year ?? null) === year(f.birthDate)
    );
    if (twin && (ed.isNew || f.name !== ed.initial.name)) out.push(["identity", "name", te("errTwin")]);
    if (bad(f.birthDate)) out.push(["identity", "birthDate", te("errDate")]);
    if (f.dead && bad(f.deathDate)) out.push(["identity", "deathDate", te("errDate")]);
    const born = year(f.birthDate);
    const died = f.dead ? year(f.deathDate) : null;
    if (born != null && died != null && died < born) out.push(["identity", "deathDate", te("errDeathOrder")]);
    return out;
  }

  // —— Relations ———————————————————————————————————————————————

  const nameOf = (id) => (id === ed.id ? ed.fields.name.trim() || te("newPerson") : ed.people.get(id)?.name || id);
  const sexOf = (id) => (id === ed.id ? ed.fields.sex : ed.people.get(id)?.sex);
  const locked = (row) => row.role === "sibling" && row.via.length > 0;

  function workingDoc(steps) {
    const doc = G.parse(ed.baseGed);
    if (ed.isNew) G.addPerson(doc, ed.id, "?");
    let failure = null;
    steps.forEach((step) => step.ops.forEach((op) => {
      const result = G.applyRelation(doc, null, op);
      if (result !== "ok") failure = failure || result;
    }));
    return { doc, failure };
  }

  /** Deduced siblings the reader has already removed on the device stay hidden here too. */
  function listRows(doc) {
    const removed = (row) => {
      const pair = [G.bare(ed.id), G.bare(row.otherId)].sort();
      return [`${pair.join("|")}|sibling`, pair.join("|"), pair.reverse().join("|")].some((key) => ed.removedLinks.has(key));
    };
    return G.relations(doc, ed.id).filter((r) => ed.people.has(r.otherId) && !(locked(r) && removed(r)));
  }

  function refreshRelations() {
    ed.rows = listRows(workingDoc(ed.steps).doc);
  }

  /** Try the step on a copy first, so a refused link leaves everything as it was. */
  function commit(step) {
    const { doc, failure } = workingDoc([...ed.steps, step]);
    if (failure) return te({ exists: "errExists", cycle: "errCycle" }[failure] || "errRelation");
    const before = ed.rows;
    ed.steps.push(step);
    ed.rows = listRows(doc);
    const gone = before.filter((r) => locked(r) && !ed.rows.some((x) => x.key === r.key));
    ed.notice = step.notice + (gone.length ? ` ${te("siblingsGone", { names: gone.map((r) => nameOf(r.otherId)).join(", ") })}` : "");
    return null;
  }

  function roleWord(role, sex) {
    const words = {
      parent: ["kinRoleFather", "kinRoleMother", "kinRoleParent"],
      child: ["kinRoleSon", "kinRoleDaughter", "kinRoleChild"],
      spouse: ["kinRoleHusband", "kinRoleWife", "kinRoleSpouse"],
      sibling: ["kinRoleBrother", "kinRoleSister", "kinRoleSibling"],
    }[role];
    return words ? t(words[sex === "M" ? 0 : sex === "F" ? 1 : 2]) : te("roleOther");
  }

  const removal = (row) => ({
    action: "remove", me: ed.id, other: row.otherId, role: row.role, rela: row.rela, otherRela: row.otherRela,
  });

  function startComposer(row, otherId = "") {
    ed.tab = "relations";
    ed.composer = {
      row: row || null,
      otherId: row ? row.otherId : otherId,
      query: row || otherId ? nameOf(row ? row.otherId : otherId) : "",
      role: row ? row.role : "",
      theirRole: row?.theirRole || "",
      myRole: row?.myRole || "",
      note: row?.note || "",
      quote: row?.quote || "",
      error: "",
      active: -1,
    };
  }

  /** What the two are to each other. The stored link needs a role on its own side: the other one's when only that is known. */
  function tieOp(otherId, role, { myRole, theirRole, note, quote }) {
    const flip = role === "other" && !myRole;
    return {
      action: "add",
      me: flip ? otherId : ed.id,
      other: flip ? ed.id : otherId,
      role,
      myRole: flip ? theirRole : myRole,
      theirRole: flip ? myRole : theirRole,
      note,
      quote,
    };
  }

  const wordsOf = (text) => String(text || "").split("/").map((word) => word.trim()).filter(Boolean);
  const isSameWord = (a, b) => a.toLowerCase() === b.toLowerCase();

  /**
   * The operations that change a link, or end it when `next` is null. When its words change, the
   * reader says from which chapter on. A family tie does not end with the story, so its word stays.
   * @returns {Promise<object[]|null>} null when the reader goes back
   */
  async function changeOps(row, next) {
    const op = removal(row);
    const plain = next ? [op, tieOp(next.otherId, next.role, next)] : [op];
    const canTurn = Array.isArray(window.graphDocument.current().sidecar?.tie_history);
    const isTie = row.kind === "assoc" && (!next || (next.role === "other" && next.otherId === row.otherId));
    if (!canTurn || !isTie || (next && next.myRole === row.myRole && next.theirRole === row.theirRole)) return plain;
    const staying = (before, after) => wordsOf(before).filter((word) => KinTerms.isKinWord(word) && !wordsOf(after).some((other) => isSameWord(word, other)));
    const [mine, theirs] = [staying(row.myRole, next?.myRole), staying(row.theirRole, next?.theirRole)];
    const answer = await askFromWhere(row, !next, [...new Set([...mine, ...theirs])]);
    if (!answer || !ed) return null;
    if (answer === "all") return plain;
    const roles = { myRole: [...mine, ...wordsOf(next?.myRole)].join(" / "), theirRole: [...theirs, ...wordsOf(next?.theirRole)].join(" / ") };
    const isLeft = roles.myRole || roles.theirRole;
    // What explained the old words goes with them
    const fresh = (key) => (next && next[key] !== row[key] ? next[key] : "");
    const [note, quote] = [fresh("note"), fresh("quote")];
    return [{ ...op, from: answer }, ...(isLeft ? [{ ...tieOp(row.otherId, "other", { ...roles, note, quote }), from: answer }] : [])];
  }

  /** Was the link a mistake, or true until a chapter? @returns {Promise<"all"|{book_index, chapter_index}|null>} */
  function askFromWhere(row, isRemoval, staying) {
    const { sidecar } = window.graphDocument.current();
    const seen = window.graphDocument.position();
    const books = (sidecar.books || []).filter((book) => (book.chapters || []).length);
    const last = books.at(-1)?.chapters.at(-1);
    const isListed = books.some((book) => book.index === seen.book && book.chapters.some((chapter) => chapter.chapter_index === seen.chapter));
    const shown = isListed || !last ? seen : { book: books.at(-1).index, chapter: last.chapter_index };
    const options = books.map((book) => `<optgroup label="${esc(te("holdVolume", { n: book.index }))}">${book.chapters.map((chapter) => {
      const isShown = book.index === shown.book && chapter.chapter_index === shown.chapter;
      const name = te("holdChapter", { n: chapter.chapter_index }) + (chapter.title ? ` · ${chapter.title}` : "");
      return `<option value="${book.index}|${chapter.chapter_index}" ${isShown ? "selected" : ""}>${esc(name)}</option>`;
    }).join("")}</optgroup>`).join("");
    const dialog = document.createElement("dialog");
    dialog.className = "hold-dialog";
    dialog.innerHTML = `<h2>${esc(te("holdTitle"))}</h2>
      <p>${esc(te(isRemoval ? "holdEndText" : "holdLinkText", { name: nameOf(row.otherId) }))}</p>
      ${staying.length ? `<p>${esc(te("holdFamily", { words: staying.join(", ") }))}</p>` : ""}
      <form method="dialog">
        <label class="hold-from"><span>${esc(te("holdFrom"))}</span><select>${options}</select></label>
        <div class="hold-choice">
          <button class="btn btn-primary" value="here">${esc(te(isRemoval ? "holdEnds" : "holdHere"))}</button>
          <button class="btn btn-ghost" value="all">${esc(te(isRemoval ? "holdRemoveAll" : "holdAll"))}</button>
        </div>
      </form>`;
    document.body.append(dialog);
    return new Promise((resolve) => {
      dialog.addEventListener("close", () => {
        const [book_index, chapter_index] = dialog.querySelector("select").value.split("|").map(Number);
        dialog.remove();
        resolve({ all: "all", here: { book_index, chapter_index } }[dialog.returnValue] || null);
      });
      dialog.showModal();
    });
  }

  async function submitComposer() {
    const c = ed.composer;
    const fail = (key) => {
      c.error = te(key);
      renderComposer();
    };
    if (!c.otherId) return fail("errPick");
    if (!c.role) return fail("errRole");
    if (c.row?.kind === "family" && c.row.role === c.role && c.row.otherId === c.otherId) {
      ed.composer = null;
      return renderComposer();
    }
    if (c.role === "other" && !c.theirRole.trim() && !c.myRole.trim()) return fail("errRoleText");
    const next = { otherId: c.otherId, role: c.role, myRole: c.myRole.trim(), theirRole: c.theirRole.trim(), note: c.note.trim(), quote: c.quote.trim() };
    const ops = c.row ? await changeOps(c.row, next) : [tieOp(c.otherId, c.role, next)];
    if (!ops) return;
    const error = commit({
      ops,
      notice: te(c.row ? "relationChanged" : "relationAdded", { name: nameOf(c.otherId) }),
    });
    if (error) {
      c.error = error;
      return renderComposer();
    }
    ed.composer = null;
    ed.filter = "";
    renderPanel();
  }

  function suggestions() {
    const fold = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[’]/g, "'").toLowerCase();
    const words = fold(ed.composer.query).split(/\s+/).filter(Boolean);
    return [...ed.people.values()]
      .filter((p) => p.id !== ed.id)
      .map((p) => ({ p, name: fold(p.name), all: fold([p.name, ...(p.nicknames || [])].join(" ")) }))
      .filter((x) => words.every((w) => x.all.includes(w)))
      .sort((a, b) =>
        Number(!words.every((w) => a.name.includes(w))) - Number(!words.every((w) => b.name.includes(w)))
        || a.name.localeCompare(b.name))
      .slice(0, 8)
      .map((x) => x.p);
  }

  // —— Rendering ———————————————————————————————————————————————

  const icon = (name) => `<i class="fa-solid fa-${name}" aria-hidden="true"></i>`;
  const el = (selector) => document.querySelector(`#personEditor ${selector}`);
  const iconButton = (action, name, label, extra = "") =>
    `<button type="button" class="pe-icon-btn${action === "drop" ? " is-danger" : ""}" data-act="${action}" ${extra} aria-label="${esc(label)}" title="${esc(label)}">${icon(name)}</button>`;

  function mount() {
    const modal = document.getElementById("modalContainer");
    const content = document.getElementById("modalContent");
    modal.classList.remove("hidden", "is-dual");
    modal.classList.add("is-editing");
    content.classList.remove("modal-flex");
    document.body.style.overflow = "hidden";
    document.body.classList.add("is-editing-person");
    bindModalWidthResize(modal);
    modal._restoreModalWidth?.();
    content.innerHTML = `
      <form id="personEditor" class="pe" novalidate>
        <header class="pe-head">
          <div class="sheet-avatar" data-avatar aria-hidden="true"></div>
          <div class="pe-head-text">
            <span class="pe-kicker">${esc(te(ed.isNew ? "newTitle" : "title"))}</span>
            <h2 class="sheet-name" data-title></h2>
          </div>
        </header>
        <div class="pe-tabs" role="tablist">
          ${TABS.map((tab) => `<button type="button" role="tab" id="pe-tab-${tab}" aria-controls="pe-panel" data-tab="${tab}">${esc(te(`tab_${tab}`))}<span class="pe-count" data-count="${tab}"></span></button>`).join("")}
        </div>
        <div class="pe-panel" id="pe-panel" role="tabpanel" tabindex="-1"></div>
        <div class="pe-error" role="alert" hidden></div>
        <footer class="pe-foot">
          ${ed.isNew ? "" : `<button type="button" class="pe-delete" data-act="delete-person" title="${esc(t("deletePerson"))}">${icon("trash")}<span>${esc(t("deletePerson"))}</span></button>`}
          ${window.graphDocument.canApplyToAll() && !ed.isNew ? `<label class="pe-check"><input type="checkbox" data-apply-all /> ${esc(t("applyAcrossSeries"))}</label>` : ""}
          <span class="pe-status" data-status></span>
          <button type="button" class="btn btn-ghost" data-act="cancel">${esc(t("cancel"))}</button>
          <button type="submit" class="btn btn-primary" data-save>${esc(t("save"))}</button>
        </footer>
      </form>`;
    const form = el("").closest("form");
    form.addEventListener("submit", onSubmit);
    form.addEventListener("input", onInput);
    form.addEventListener("click", onClick);
    form.addEventListener("keydown", onKeydown);
    form.addEventListener("focusout", onBlur);
    renderPanel();
    syncFocusChip();
  }

  function renderPanel() {
    const panel = el(".pe-panel");
    if (!panel) return;
    panel.innerHTML = { identity: identityHtml, relations: relationsHtml, portrait: portraitHtml, story: storyHtml }[ed.tab]();
    panel.setAttribute("aria-labelledby", `pe-tab-${ed.tab}`);
    panel.scrollTop = 0;
    document.querySelectorAll("#personEditor [data-tab]").forEach((btn) => {
      const on = btn.dataset.tab === ed.tab;
      btn.setAttribute("aria-selected", String(on));
      btn.tabIndex = on ? 0 : -1;
    });
    if (ed.composer && ed.tab === "relations") renderComposer();
    panel.querySelectorAll("textarea").forEach(grow);
    sync();
  }

  /** Header, counters and buttons follow what has been typed so far. */
  function sync() {
    const { name, sex, quotes, events, firstMentions } = ed.fields;
    el("[data-title]").textContent = name.trim() || te("newPerson");
    const avatar = el("[data-avatar]");
    avatar.textContent = (name.trim()[0] || "?").toUpperCase();
    avatar.className = `sheet-avatar ${sex === "M" ? "is-m" : sex === "F" ? "is-f" : "is-u"}`;
    el('[data-count="relations"]').textContent = ed.rows.length || "";
    el('[data-count="story"]').textContent = quotes.length + events.length + firstMentions.length || "";
    const changed = isChanged();
    const count = changeCount();
    dirty = window.dirty = changed;
    el("[data-save]").disabled = !changed || ed.saving;
    el("[data-status]").textContent = ed.saving ? te("saving") : changed && !ed.isNew ? te(count > 1 ? "changes" : "change", { n: count }) : "";
  }

  function grow(area) {
    area.style.height = "auto";
    area.style.height = `${area.scrollHeight + 2}px`;
  }

  const field = (key, label, { wide, placeholder = "", type = "text", hint = "" } = {}) => `
    <label class="pe-field${wide ? " is-wide" : ""}">
      <span>${esc(label)}</span>
      <input type="${type}" ${type === "number" ? 'min="0" inputmode="numeric"' : ""} data-field="${key}" value="${esc(ed.fields[key])}" placeholder="${esc(placeholder)}" autocomplete="off" />
      ${hint ? `<small>${esc(hint)}</small>` : ""}
    </label>`;

  const choice = (key, label, options) => `
    <fieldset class="pe-field">
      <legend>${esc(label)}</legend>
      <div class="pe-segment">
        ${options.map(([value, text]) => `<label><input type="radio" name="pe-${key}" data-choice="${key}" value="${esc(value)}" ${String(ed.fields[key]) === String(value) ? "checked" : ""} /><span>${esc(text)}</span></label>`).join("")}
      </div>
    </fieldset>`;

  function identityHtml() {
    const f = ed.fields;
    return `
      <div class="pe-grid">
        ${field("name", te("name"), { wide: true })}
        ${choice("sex", t("sex"), [["M", te("male")], ["F", te("female")], ["", te("unknownSex")]])}
        ${choice("dead", te("status"), [[false, t("alive")], [true, t("deceased")]])}
        ${field("occupation", t("occupation"), { wide: true })}
        ${field("birthDate", t("birthDate"), { placeholder: te("datePlaceholder") })}
        ${field("birthPlace", t("birthPlace"))}
        ${f.dead ? field("deathDate", t("deathDate"), { placeholder: te("datePlaceholder") }) + field("deathPlace", t("deathPlace")) : ""}
        <div class="pe-field is-wide">
          <span id="pe-aliases-label">${esc(te("aliases"))}</span>
          <div class="pe-chips">
            ${f.aliases.map((a, i) => `<span class="pe-chip">${esc(a)}<button type="button" data-act="drop-alias" data-i="${i}" aria-label="${esc(te("removeNamed", { name: a }))}">${icon("xmark")}</button></span>`).join("")}
            <input type="text" data-alias aria-labelledby="pe-aliases-label" placeholder="${esc(te("aliasPlaceholder"))}" autocomplete="off" />
          </div>
        </div>
      </div>
      <details class="pe-more">
        <summary>${esc(te("firstSeen"))}</summary>
        <p class="pe-hint">${esc(te("firstSeenHint"))}</p>
        <div class="pe-grid">
          ${field("book", te("book"), { type: "number" })}
          ${field("chapter", te("chapter"), { type: "number" })}
        </div>
      </details>`;
  }

  const area = (attrs, label, value, placeholder = "") => `
    <label class="pe-field is-wide">
      <span>${esc(label)}</span>
      <textarea rows="2" ${attrs} placeholder="${esc(placeholder)}">${esc(value)}</textarea>
    </label>`;

  function portraitHtml() {
    return `<div class="pe-grid">
      ${area('data-field="lead"', te("description"), ed.fields.lead)}
      ${TRAITS.map((x) => area(`data-field="${x.key}"`, t(x.title), ed.fields[x.key])).join("")}
    </div>`;
  }

  function storyHtml() {
    const texts = (key, title, add) => `
      <section class="pe-section">
        <h3>${esc(title)}</h3>
        ${ed.fields[key].map((q, i) => `
          <div class="pe-line">
            <textarea rows="1" data-list="${key}" data-i="${i}" aria-label="${esc(title)}">${esc(q)}</textarea>
            ${iconButton("drop", "trash", t("delete"), `data-list="${key}" data-i="${i}"`)}
          </div>`).join("")}
        <button type="button" class="pe-add" data-act="add-text" data-list="${key}">${icon("plus")}${esc(add)}</button>
      </section>`;
    return `
      <section class="pe-section">
        <h3>${esc(t("events"))}</h3>
        ${ed.fields.events.map((ev, i) => `
          <div class="pe-card">
            <div class="pe-card-row">
              ${[["type", te("eventType")], ["date", te("eventDate")], ["place", te("eventPlace")]].map(([key, label]) => `
                <label class="pe-field"><span>${esc(label)}</span><input type="text" data-event="${key}" data-i="${i}" value="${esc(ev[key])}" autocomplete="off" /></label>`).join("")}
              ${iconButton("drop", "trash", t("delete"), `data-list="events" data-i="${i}"`)}
            </div>
            <label class="pe-field"><span>${esc(te("eventNote"))}</span><textarea rows="1" data-event="note" data-i="${i}">${esc(ev.note)}</textarea></label>
          </div>`).join("")}
        <button type="button" class="pe-add" data-act="add-event">${icon("plus")}${esc(t("addEvent"))}</button>
      </section>
      ${texts("quotes", t("quotes"), t("addQuote"))}
      ${texts("firstMentions", t("firstMentions"), t("addFirstMention"))}`;
  }

  function relationsHtml() {
    const fold = (s) => String(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    const visible = ed.rows.filter((r) => fold(nameOf(r.otherId)).includes(fold(ed.filter.trim())));
    const groups = GROUPS.map((role) => {
      const rows = visible.filter((r) => r.role === role).sort((a, b) => nameOf(a.otherId).localeCompare(nameOf(b.otherId)));
      if (!rows.length) return "";
      return `<section class="pe-section"><h3>${esc(te(`group_${role}`))} <span class="pe-count">${rows.length}</span></h3><ul class="pe-rels">${rows.map(rowHtml).join("")}</ul></section>`;
    }).join("");
    return `
      ${ed.notice ? `<div class="pe-notice" role="status"><span>${esc(ed.notice)}</span><button type="button" data-act="undo">${esc(te("undo"))}</button></div>` : ""}
      <div class="pe-toolbar">
        <button type="button" class="pe-add is-solid" data-act="new-relation">${icon("plus")}${esc(t("addRelationship"))}</button>
        ${ed.rows.length > 7 || ed.filter ? `<input type="search" data-filter value="${esc(ed.filter)}" placeholder="${esc(te("filter"))}" aria-label="${esc(te("filter"))}" autocomplete="off" />` : ""}
      </div>
      <div data-composer hidden></div>
      ${groups || `<p class="sheet-empty">${esc(ed.rows.length ? te("noMatch") : t("noRelationships"))}</p>`}`;
  }

  function rowHtml(row) {
    const other = nameOf(row.otherId);
    const sex = sexOf(row.otherId);
    const isLocked = locked(row);
    let line;
    if (row.kind === "assoc") {
      line = [
        row.theirRole && te("theirRoleLine", { role: row.theirRole }),
        row.myRole && te("myRoleLine", { role: row.myRole, name: nameOf(ed.id) }),
      ].filter(Boolean).join(" · ");
    } else {
      line = roleWord(row.role, sex);
      line = line.charAt(0).toLocaleUpperCase() + line.slice(1);
    }
    return `
      <li class="pe-rel" data-key="${esc(row.key)}">
        <span class="pe-dot ${sex === "M" ? "is-m" : sex === "F" ? "is-f" : ""}" aria-hidden="true"></span>
        <div class="pe-rel-text">
          <strong>${esc(other)}</strong>
          <span>${esc(line)}</span>
          ${isLocked ? `<span class="pe-via">${icon("link")}${esc(te("viaParent", { name: row.via.map(nameOf).join(", ") }))}</span>` : ""}
          ${row.note ? `<span class="pe-rel-note">${esc(row.note)}</span>` : ""}
        </div>
        ${isLocked
          ? `<button type="button" class="pe-text-btn" data-act="show-parent" data-parent="${esc(row.via[0])}">${esc(te("showParent"))}</button>`
          : `${iconButton("edit-relation", "pen", te("editNamed", { name: other }), `data-key="${esc(row.key)}"`)}
             ${iconButton("drop", "trash", te("removeNamed", { name: other }), `data-relation="${esc(row.key)}"`)}`}
      </li>`;
  }

  function renderComposer() {
    const host = el("[data-composer]");
    if (!host) return;
    const c = ed.composer;
    host.hidden = !c;
    if (!c) return void (host.innerHTML = "");
    const me = nameOf(ed.id);
    const sex = c.otherId ? sexOf(c.otherId) : "";
    host.innerHTML = `
      <div class="pe-composer">
        <h3>${esc(te(c.row ? "editRelation" : "newRelation"))}</h3>
        <div class="pe-field pe-combo">
          <label for="pe-person">${esc(te("who"))}</label>
          <input id="pe-person" type="text" role="combobox" aria-expanded="false" aria-controls="pe-options" aria-autocomplete="list" data-person value="${esc(c.query)}" placeholder="${esc(te("whoPlaceholder"))}" autocomplete="off" />
          <ul id="pe-options" role="listbox" hidden></ul>
        </div>
        <fieldset class="pe-field">
          <legend>${esc(c.otherId ? te("isTo", { other: nameOf(c.otherId), me }) : te("isToMe", { me }))}</legend>
          <div class="pe-roles">
            ${GROUPS.map((role) => `<label><input type="radio" name="pe-role" value="${role}" ${c.role === role ? "checked" : ""} /><span>${esc(roleWord(role, sex))}</span></label>`).join("")}
          </div>
        </fieldset>
        ${c.role === "other" ? `
          <div class="pe-grid">
            <label class="pe-field"><span>${esc(te("roleOf", { name: c.otherId ? nameOf(c.otherId) : te("thisPerson") }))}</span><input type="text" data-compose="theirRole" value="${esc(c.theirRole)}" placeholder="${esc(te("rolePlaceholderA"))}" autocomplete="off" /></label>
            <label class="pe-field"><span>${esc(te("roleOf", { name: me }))}</span><input type="text" data-compose="myRole" value="${esc(c.myRole)}" placeholder="${esc(te("rolePlaceholderB"))}" autocomplete="off" /></label>
          </div>` : ""}
        ${c.role && !(c.row && c.row.kind === "family" && c.role === c.row.role) ? `
          <div class="pe-grid">
            ${area('data-compose="note"', te("why"), c.note)}
            ${area('data-compose="quote"', te("evidence"), c.quote)}
          </div>` : ""}
        ${c.error ? `<p class="pe-composer-error" role="alert">${esc(c.error)}</p>` : ""}
        <div class="pe-composer-actions">
          <button type="button" class="btn btn-ghost" data-act="close-composer">${esc(t("cancel"))}</button>
          <button type="button" class="btn btn-primary" data-act="submit-composer">${esc(te(c.row ? "apply" : "add"))}</button>
        </div>
      </div>`;
    host.querySelectorAll("textarea").forEach(grow);
  }

  function renderOptions(show) {
    const input = el("[data-person]");
    const box = el("#pe-options");
    if (!input || !box) return;
    const people = show ? suggestions() : [];
    const c = ed.composer;
    c.active = Math.min(c.active, people.length - 1);
    box.hidden = !show;
    input.setAttribute("aria-expanded", String(show));
    if (c.active >= 0) input.setAttribute("aria-activedescendant", `pe-option-${c.active}`);
    else input.removeAttribute("aria-activedescendant");
    box.innerHTML = people.length
      ? people.map((p, i) => `<li role="option" id="pe-option-${i}" data-pick="${esc(p.id)}" aria-selected="${i === c.active}"><span class="pe-dot ${p.sex === "M" ? "is-m" : p.sex === "F" ? "is-f" : ""}"></span><span><strong>${esc(p.name)}</strong>${p.occupation ? `<small>${esc(p.occupation)}</small>` : ""}</span></li>`).join("")
      : `<li class="is-empty">${esc(te("noMatch"))}</li>`;
  }

  function pick(id) {
    ed.composer.otherId = id;
    ed.composer.query = nameOf(id);
    ed.composer.error = "";
    renderComposer();
    el('.pe-roles input[name="pe-role"]')?.focus();
  }

  // —— Events ————————————————————————————————————————————————

  function onInput(event) {
    const node = event.target;
    const d = node.dataset;
    const f = ed.fields;
    if (node.matches("textarea")) grow(node);
    if (node.classList.contains("is-invalid")) {
      node.classList.remove("is-invalid");
      showError("");
    }
    if (d.field) f[d.field] = node.value;
    else if (d.choice) {
      f[d.choice] = d.choice === "dead" ? node.value === "true" : node.value;
      if (d.choice === "dead") {
        renderPanel();
        el('[data-choice="dead"]:checked')?.focus();
      }
    } else if (d.event) f.events[d.i][d.event] = node.value;
    else if (d.list) f[d.list][d.i] = node.value;
    else if (d.compose) ed.composer[d.compose] = node.value;
    else if ("person" in d) {
      ed.composer.query = node.value;
      ed.composer.otherId = "";
      ed.composer.active = 0;
      return renderOptions(true);
    } else if ("filter" in d) {
      ed.filter = node.value;
      renderPanel();
      const input = el("[data-filter]");
      input?.focus();
      input?.setSelectionRange(input.value.length, input.value.length);
      return;
    } else if (node.name === "pe-role") {
      ed.composer.role = node.value;
      ed.composer.error = "";
      renderComposer();
      el('input[name="pe-role"]:checked')?.focus();
      return;
    }
    sync();
  }

  function addAlias(input) {
    const known = ed.fields.aliases.map((a) => a.toLowerCase());
    input.value.split(",").map((a) => a.trim()).filter(Boolean).forEach((a) => {
      if (!known.includes(a.toLowerCase())) ed.fields.aliases.push(a);
    });
    input.value = "";
  }

  function onBlur(event) {
    if (!ed) return;
    if ("alias" in event.target.dataset && event.target.value.trim()) {
      addAlias(event.target);
      sync();
      // Redraw after the click that moved the focus has been handled
      setTimeout(() => ed?.tab === "identity" && renderPanel(), 160);
    }
    if ("person" in event.target.dataset) setTimeout(() => ed?.composer && renderOptions(false), 160);
  }

  function onKeydown(event) {
    const d = event.target.dataset;
    if (event.key === "Escape") {
      event.preventDefault();
      if ("person" in d && !el("#pe-options").hidden) return renderOptions(false);
      if (ed.composer) {
        ed.composer = null;
        return renderComposer();
      }
      return cancel();
    }
    if (d.tab && ["ArrowLeft", "ArrowRight"].includes(event.key)) {
      const step = event.key === "ArrowRight" ? 1 : -1;
      ed.tab = TABS[(TABS.indexOf(d.tab) + step + TABS.length) % TABS.length];
      renderPanel();
      return el(`[data-tab="${ed.tab}"]`).focus();
    }
    if ("alias" in d) {
      if ((event.key === "Enter" || event.key === ",") && event.target.value.trim()) {
        event.preventDefault();
        addAlias(event.target);
        renderPanel();
        el("[data-alias]").focus();
      } else if (event.key === "Enter") event.preventDefault();
      return;
    }
    if ("person" in d) {
      const count = suggestions().length;
      if (["ArrowDown", "ArrowUp"].includes(event.key)) {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        ed.composer.active = count ? (ed.composer.active + step + count) % count : -1;
        renderOptions(true);
      } else if (event.key === "Enter") {
        event.preventDefault();
        const chosen = suggestions()[Math.max(0, ed.composer.active)];
        if (chosen && !ed.composer.otherId) pick(chosen.id);
      }
      return;
    }
    // Enter in a one-line field must not send the whole form
    if (event.key === "Enter" && event.target.matches("input")) {
      event.preventDefault();
      if (d.compose) submitComposer();
    }
  }

  function onClick(event) {
    const option = event.target.closest("[data-pick]");
    if (option) return pick(option.dataset.pick);
    if (event.target.closest("[data-person]")) return renderOptions(true);
    const tab = event.target.closest("[data-tab]");
    if (tab) {
      ed.tab = tab.dataset.tab;
      return renderPanel();
    }
    const btn = event.target.closest("[data-act]");
    if (!btn) return;
    const d = btn.dataset;
    const f = ed.fields;
    switch (d.act) {
      case "cancel": return cancel();
      case "delete-person": return removePerson();
      case "drop-alias":
        f.aliases.splice(d.i, 1);
        return renderPanel();
      case "add-text":
        f[d.list].push("");
        redrawInPlace();
        return el(`textarea[data-list="${d.list}"][data-i="${f[d.list].length - 1}"]`).focus();
      case "add-event":
        f.events.push({ value: "", type: "", date: "", place: "", note: "", quote: "" });
        redrawInPlace();
        return el(`[data-event="type"][data-i="${f.events.length - 1}"]`).focus();
      case "drop":
        if (d.relation) return dropRelation(ed.rows.find((r) => r.key === d.relation));
        f[d.list].splice(d.i, 1);
        return redrawInPlace();
      case "undo":
        ed.steps.pop();
        ed.notice = null;
        refreshRelations();
        return renderPanel();
      case "new-relation":
      case "edit-relation":
        ed.notice = null;
        startComposer(d.key ? ed.rows.find((r) => r.key === d.key) : null);
        renderPanel();
        return d.key ? el('.pe-roles input:checked')?.focus() : el("[data-person]").focus();
      case "close-composer":
        ed.composer = null;
        return renderComposer();
      case "submit-composer": return submitComposer();
      case "show-parent": {
        ed.filter = "";
        renderPanel();
        const row = [...document.querySelectorAll("#personEditor .pe-rel")].find((x) => x.dataset.key === `parent|${d.parent}`);
        row?.scrollIntoView({ block: "center" });
        row?.classList.add("is-flash");
        return row?.querySelector('[data-act="drop"]')?.focus();
      }
      default:
    }
  }

  async function dropRelation(row) {
    const ops = await changeOps(row, null);
    if (!ops) return;
    const error = commit({ ops, notice: te("relationRemoved", { name: nameOf(row.otherId) }) });
    if (error) showError(error);
    ed.composer = null;
    renderPanel();
    el('[data-act="undo"]')?.focus();
  }

  function redrawInPlace() {
    const top = el(".pe-panel").scrollTop;
    renderPanel();
    el(".pe-panel").scrollTop = top;
  }

  function showError(message) {
    const box = el(".pe-error");
    box.hidden = !message;
    box.textContent = message;
  }

  // —— Saving ————————————————————————————————————————————————

  async function onSubmit(event) {
    event.preventDefault();
    if (ed.saving || !isChanged()) return;
    const [problem] = problems();
    if (problem) {
      const [tab, key, message] = problem;
      ed.tab = tab;
      renderPanel();
      const input = el(`[data-field="${key}"]`);
      input?.classList.add("is-invalid");
      input?.focus();
      return showError(message);
    }
    const { id, isNew, steps } = ed;
    const applyAll = Boolean(el("[data-apply-all]")?.checked);
    const edits = [];
    const fields = changedFields();
    if (isNew || Object.keys(fields).length) {
      const edit = { kind: "person", person: id, create: isNew, fields };
      if (!isNew && !(await checkForClash(edit))) return;
      const earlier = isNew ? [] : toldEarlier(id, fields);
      if (earlier.length) edit.fromHere = (await askHowFar(earlier)) !== "all";
      edits.push(edit);
    }
    steps.forEach((step) => step.ops.forEach((op) => edits.push({ kind: "relation", ...op })));
    await store(edits, applyAll, () => {
      const saved = graphPerson(id) || directoryOf(window.graphDocument.current()).get(id);
      if (saved) showModalContent(saved);
      else hideCharacterSheet();
    });
  }

  /** The changed details that can change with the story, and whose old value an earlier chapter told. */
  function toldEarlier(id, fields) {
    const { sidecar } = window.graphDocument.current();
    const told = sidecar?.people?.[id.replace(/@/g, "")]?.told;
    if (!told) return []; // the files do not say where a value comes from
    const changed = { occupation: fields.occupation, role: fields.traits?.role, description: fields.traits?.description };
    return Object.keys(changed).filter((field) => {
      const from = told[field];
      if (!changed[field] || !from) return false; // emptied, or new: nothing to ask
      return from.book_index !== sidecar.book_index || from.chapter_index !== sidecar.chapter_index;
    });
  }

  /** Was the old value a mistake, or true until now? Closed without an answer: only from here on. */
  function askHowFar(fields) {
    const dialog = document.createElement("dialog");
    dialog.className = "hold-dialog";
    const names = fields.map((field) => window.clashFieldName(field === "occupation" ? field : `traits.${field}`)).join(", ");
    dialog.innerHTML = `<h2>${esc(te("holdTitle"))}</h2><p>${esc(te("holdText", { fields: names }))}</p>
      <form method="dialog" class="hold-choice">
        <button class="btn btn-primary" value="all">${esc(te("holdAll"))}</button>
        <button class="btn btn-ghost" value="here">${esc(te("holdHere"))}</button>
      </form>`;
    document.body.append(dialog);
    return new Promise((resolve) => {
      dialog.addEventListener("close", () => {
        dialog.remove();
        resolve(dialog.returnValue || "here");
      });
      dialog.showModal();
    });
  }

  /**
   * The page does not refresh while the editor is open: the tablet may have changed the same
   * detail since. Adds to the edit what was shown. False when the reader wants to look again.
   */
  async function checkForClash(edit) {
    const { fields } = edit;
    let base = EditClash.shown(fields, ed.initial, ed.subject);
    let exportedAt = ed.exportedAt;
    ed.saving = true;
    sync();
    const newest = await window.graphDocument.newest().catch(() => null); // saving will tell if the server is away
    if (!ed) return false;
    ed.saving = false;
    sync();
    const person = newest && directoryOf(newest).get(edit.person);
    if (person) {
      const now = EditClash.shown(fields, readFields(person), person);
      const clashes = EditClash.find(fields, base, now);
      if (clashes.length) {
        const list = clashes
          .map((c) => te("clashLine", { field: window.clashFieldName(c.field), theirs: c.theirs || te("clashEmpty"), mine: c.mine || te("clashEmpty") }))
          .join("\n\n");
        if (!window.confirm(te("clash", { list }))) return false;
      }
      base = now;
      exportedAt = newest.sidecar?.exported_at || exportedAt;
    }
    edit.base = base;
    if (exportedAt) edit.base_exported_at = exportedAt;
    return true;
  }

  async function removePerson() {
    const id = ed.id;
    const links = ed.rows.length;
    if (!window.confirm(te("confirmDelete", { name: ed.initial.name, n: links }))) return;
    const applyAll = Boolean(el("[data-apply-all]")?.checked);
    await store([{ kind: "delete", person: id }], applyAll, () => clearGraphSelection());
  }

  /** Send the edits, then hand the page back with `after`. */
  async function store(edits, applyAll, after) {
    ed.saving = true;
    showError("");
    sync();
    try {
      const mode = await window.graphDocument.update(edits, { applyAll });
      close();
      after();
      toast(te(mode === "page" ? "savedInPage" : "saved"));
    } catch (error) {
      console.error("Saving the character failed:", error);
      if (!ed) return toast(te("reloadFailed"), true);
      ed.saving = false;
      sync();
      showError(te(error.code === "missing" ? "personMissing" : "saveFailed", { error: error.message }));
    }
  }

  let toastTimer = 0;
  function toast(message, isError = false) {
    let box = document.getElementById("appToast");
    if (!box) {
      box = document.createElement("div");
      box.id = "appToast";
      box.setAttribute("role", "status");
      document.body.append(box);
    }
    box.textContent = message;
    box.className = `app-toast is-shown${isError ? " is-error" : ""}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => box.classList.remove("is-shown"), isError ? 6000 : 3200);
  }

  /** "occupation" or "traits.opinions" as the reader knows it */
  window.clashFieldName = (field) => {
    const trait = TRAITS.find((x) => `traits.${x.key}` === field);
    if (trait) return window.t(trait.title);
    return te({ "traits.description": "description", name: "name", visibleFrom: "firstSeen", sex: "clashSex", birth: "clashBirth",
      death: "clashDeath", occupation: "clashOccupation", quotes: "clashQuotes", firstMentions: "clashFirstMentions", events: "clashEvents" }[field] || "description");
  };
  window.openPersonEditor = open;
  window.closePersonEditor = close;
  window.addPerson = () => open(null);
})();
