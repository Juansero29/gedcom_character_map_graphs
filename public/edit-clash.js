/**
 * The same detail changed on the tablet and on the website.
 *
 * An edit carries what the page showed before it (`base`), so that either side can tell that
 * the detail has changed since, and ask instead of overwriting it. Fields are named as in the
 * edits themselves; a trait is "traits.opinions".
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.EditClash = factory();
})(typeof self !== "undefined" ? self : this, function () {
  const clean = (values) => (values || []).map((v) => String(v).trim()).filter(Boolean);
  const used = (events) => (events || []).filter((e) => e.type || e.date || e.place || e.note || e.value);
  const orNull = (value) => value || null;

  /**
   * What the page showed for the changed `fields`, in the same shape.
   * @param values the editor's values of that person  @param person the person they come from
   */
  function shown(fields, values, person) {
    const gate = {};
    if (values.book !== "" && values.book != null) gate.book_index = Number(values.book);
    if (values.chapter !== "" && values.chapter != null) gate.chapter_index = Number(values.chapter);
    const all = {
      name: orNull(values.name),
      sex: orNull(values.sex),
      aliases: values.aliases || [],
      occupation: orNull(values.occupation),
      birth: values.birthDate || values.birthPlace
        ? { date: person?.birth?.date || "", place: values.birthPlace || "" } : false,
      death: values.dead ? { date: person?.death?.date || "", place: values.deathPlace || "" } : false,
      quotes: clean(values.quotes),
      firstMentions: clean(values.firstMentions),
      events: used(values.events),
      visibleFrom: Object.keys(gate).length ? gate : false,
    };
    const base = {};
    Object.keys(fields).forEach((key) => {
      if (key === "traits") {
        base.traits = {};
        Object.keys(fields.traits).forEach((trait) => {
          base.traits[trait] = orNull(values[trait === "description" ? "lead" : trait]);
        });
      } else if (key in all) base[key] = all[key];
    });
    return base;
  }

  function text(value) {
    if (value == null || value === false) return "";
    if (Array.isArray(value)) return value.map(text).filter(Boolean).join(" · ");
    if (typeof value === "object") {
      if ("book_index" in value || "chapter_index" in value) return [value.book_index, value.chapter_index].filter((n) => n != null).join(", ");
      return ["type", "value", "date", "place", "note"].map((k) => String(value[k] || "").trim()).filter(Boolean).join(", ") || "†";
    }
    return String(value).trim();
  }

  /** { occupation: "Duc", "traits.opinions": "…" } */
  function flat(fields) {
    const out = {};
    Object.entries(fields || {}).forEach(([key, value]) => {
      if (key === "firstMentionType") return;
      if (key === "traits") Object.entries(value || {}).forEach(([trait, v]) => (out[`traits.${trait}`] = text(v)));
      else out[key] = text(value);
    });
    return out;
  }

  /** Details that are no longer what the page showed, nor already what the reader wants. */
  function find(fields, base, now) {
    const mine = flat(fields);
    const before = flat(base);
    const current = flat(now);
    // Aliases of both sides are combined, so they cannot clash
    return Object.keys(mine)
      .filter((key) => key !== "aliases" && key in before && current[key] !== before[key] && current[key] !== mine[key])
      .map((key) => ({ field: key, mine: mine[key], theirs: current[key] }));
  }

  /** Only the named fields of an edit, or all of them when none is named. */
  function pick(fields, names) {
    if (!Array.isArray(names) || !names.length) return fields || {};
    const out = {};
    names.forEach((name) => {
      const [key, trait] = String(name).split(".");
      if (key === "traits" && trait) {
        if (fields?.traits && trait in fields.traits) out.traits = { ...out.traits, [trait]: fields.traits[trait] };
      } else if (fields && key in fields) out[key] = fields[key];
    });
    if (out.firstMentions && fields.firstMentionType) out.firstMentionType = fields.firstMentionType;
    return out;
  }

  return { shown, find, flat, pick };
});
