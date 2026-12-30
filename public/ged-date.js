/**
 * The tablet writes dates as 1316-06-05. GEDCOM, and the rest of this page, write 5 JUN 1316.
 * Read as they come, only their year was understood: ages were off by one, and somebody who died
 * in June still counted as alive in July.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.GedDate = factory();
})(typeof self !== "undefined" ? self : this, function () {
  const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

  /** "ABT 1316-06-05" → "ABT 5 JUN 1316", "1316-06" → "JUN 1316". Anything else is left as it is. */
  function fromIso(value) {
    if (value == null) return value;
    return String(value).replace(/(?<![\d-])(\d{4})-(\d{2})(?:-(\d{2}))?(?![\d-])/g, (whole, year, month, day) => {
      const name = MONTHS[Number(month) - 1];
      if (!name || (day && (Number(day) < 1 || Number(day) > 31))) return whole;
      return `${day ? `${Number(day)} ` : ""}${name} ${year}`;
    });
  }

  /** Year of a date before our era, written "-0044" or "-0044-03-15"; null for any other date. */
  function yearBeforeEra(value) {
    const match = String(value ?? "").trim().match(/^(?:[A-Z]{3}\s+)?-(\d{1,4})(?:-\d{2}){0,2}$/i);
    return match && Number(match[1]) ? -Number(match[1]) : null;
  }

  return { fromIso, yearBeforeEra };
});
