let allNodes = [];
let dirty = false;
window.dirty = dirty;
let allLinks = [];
let simulation;
let lastFocusedNode = null;
let lastFocusedLink = null;
/** The link that a click or a tap keeps highlighted, without opening its sheet: the ids of its two people. */
let heldLink = null;
/** When a character is pinned: normal depth neighborhood, or immediate family nucleus. */
let focusScope = "depth"; // "depth" | "nucleus"
/** Sub-filter while focusScope === "nucleus". */
let nucleusKind = "all"; // "all" | "parents" | "children" | "siblings"
let hoverRestoreTimer = null;
/** @type {null | { kind: "node", id: string } | { kind: "link", key: string } | { kind: "pair", ids: string[], path?: string[] }} */
let activeHover = null;
/** Neighbor id while a focused-character pair/relation flyout is shown. */
let pairHoverNeighborId = null;
let nodeDragMoved = false;
/** Deferred single-click focus — cancelled when a dblclick activates the family nucleus. */
let nodeClickTimer = null;
const NODE_CLICK_DELAY_MS = 280;
function shownChapter(n) {
  if (n === 0 || n === "0") return 0;
  if (n === null || n === undefined || n === "") return "?";
  return n;
}

function getTheme() {
  return localStorage.getItem("cm_theme") === "dark" ? "dark" : "light";
}

function cssToken(name, fallback) {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

function nodeSexFill(sex) {
  return sex === "M" ? cssToken("--node-m", "#1d6fe0") : cssToken("--node-f", "#c2186a");
}

function linkStrokeColor(type) {
  return type === "family" || type === "kin"
    ? cssToken("--link-family", "#c0392b")
    : cssToken("--link-assoc", "#5f7180");
}

function applyGraphThemeColors() {
  d3.selectAll("path.link").attr("stroke", (d) => linkStrokeColor(d?.type));
  d3.selectAll(".node circle:not(.node-hit)").attr("fill", (d) => nodeSexFill(d?.sex));
}

function setTheme(theme) {
  const next = theme === "dark" ? "dark" : "light";
  localStorage.setItem("cm_theme", next);
  document.documentElement.dataset.theme = next;
  document.documentElement.style.colorScheme = next;
  const themeMeta = document.querySelector('meta[name="theme-color"]');
  if (themeMeta) themeMeta.setAttribute("content", next === "dark" ? "#0d141b" : "#e7eef3");
  document.querySelectorAll("[data-theme-choice]").forEach((btn) => {
    const active = btn.dataset.themeChoice === next;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });
  applyGraphThemeColors();
}

function fullscreenElement() {
  return document.fullscreenElement || document.webkitFullscreenElement || null;
}

function isFullscreenSupported() {
  const root = document.documentElement;
  return Boolean(
    document.fullscreenEnabled ||
      document.webkitFullscreenEnabled ||
      root.requestFullscreen ||
      root.webkitRequestFullscreen
  );
}

function enterFullscreen() {
  const root = document.documentElement;
  try {
    if (root.requestFullscreen) {
      return Promise.resolve(root.requestFullscreen({ navigationUI: "hide" })).catch(() => {});
    }
    if (root.webkitRequestFullscreen) root.webkitRequestFullscreen();
  } catch (e) {}
  return Promise.resolve();
}

function exitFullscreen() {
  try {
    if (document.exitFullscreen) {
      return Promise.resolve(document.exitFullscreen()).catch(() => {});
    }
    if (document.webkitExitFullscreen) document.webkitExitFullscreen();
  } catch (e) {}
  return Promise.resolve();
}

function syncFullscreenButton() {
  const btn = document.getElementById("fullscreenToggle");
  if (!btn) return;
  const active = Boolean(fullscreenElement());
  btn.classList.toggle("is-active", active);
  btn.setAttribute("aria-pressed", active ? "true" : "false");
  const icon = btn.querySelector("i");
  if (icon) {
    icon.classList.toggle("fa-expand", !active);
    icon.classList.toggle("fa-compress", active);
  }
  const label = document.getElementById("fullscreenLabel");
  if (label) {
    const key = active ? "fullscreenExit" : "fullscreenEnter";
    label.dataset.i18n = key;
    label.textContent = window.t(key);
  }
}

/**
 * On-demand only: entering fullscreen takes over the whole display, which
 * kicks Android/Boox split-screen out, so it is never re-applied automatically.
 */
function initFullscreenToggle() {
  localStorage.removeItem("cm_fullscreen");
  const fieldset = document.getElementById("fullscreenFieldset");
  const btn = document.getElementById("fullscreenToggle");
  if (!fieldset || !btn || !isFullscreenSupported()) return;
  fieldset.hidden = false;

  btn.addEventListener("click", () => {
    if (fullscreenElement()) exitFullscreen();
    else enterFullscreen();
  });

  document.addEventListener("fullscreenchange", syncFullscreenButton);
  document.addEventListener("webkitfullscreenchange", syncFullscreenButton);

  syncFullscreenButton();
}

let currentLayoutMode = normalizeLayoutMode(
  localStorage.getItem("cm_layout") || "genealogy"
);
let lastGraphLayout = currentLayoutMode === "map" ? "genealogy" : currentLayoutMode;
let friezePreview = null;
/**
 * Family depth of the selected person. Steps are counted in the whole tree known at the
 * chapter being viewed, so an ancestor missing from the chapter still links two of its people.
 */
let familyTree = { nodes: [], links: [] };
let familyIndexCache = null;
let kinCache = { key: "", value: null };
/** Family brought in by clicking people. Stays until a filter, the chapter or the book changes. */
const familyGuests = new Set();
const KIN_DEPTH = 2; // grandparents, uncles and aunts
let kinDepth = Math.max(1, Math.floor(Number(localStorage.getItem("cm_kin_depth"))) || KIN_DEPTH);
/** @type {"upto" | "exact" | "all"} */
let kinMode = ["exact", "all"].find((mode) => mode === localStorage.getItem("cm_kin_mode")) || "upto";
let kinMarriages = localStorage.getItem("cm_kin_marriages") === "1";
/** Full unfiltered node set from the last imported .ged (for nucleus override). */
let importedFullNodes = null;
/** Full unfiltered link set from the last imported .ged (for nucleus override). */
let importedFullLinks = null;
/** Cache for node label width measurements (avoids re-measuring same text). */
let labelWidthCache = null;
let currentNarrative = null;
let currentNarrativeTime = null;
/** Throttle for link hover previews — avoids queuing transitions on rapid mouse movement. */
let linkHoverThrottle = { key: null, at: 0 };
/** Character ids highlighted for the active narrative event (`@I…@`). */
let activeNarrativeCast = null;
/** @type {{ query: string, sex: "all"|"M"|"F", birthAfter: number|null, birthBefore: number|null, vitality: "all"|"living"|"deceased", bookEvidence: boolean, linkKind: "all"|"blood"|"other", scope: "chapter"|"volume"|"series" }} */
let graphFilters = {
  query: "",
  sex: "all",
  birthAfter: null,
  birthBefore: null,
  vitality: "all",
  bookEvidence: false,
  // Default: blood tree only; ASSO appear via filter all/other or node focus
  linkKind: "blood",
  // Default: only people and places that belong to the chapter being read
  scope: "chapter",
};
let filtersApplyTimer = null;

const GED_MONTH_INDEX = {
  JAN: 1,
  FEB: 2,
  MAR: 3,
  APR: 4,
  MAY: 5,
  JUN: 6,
  JUL: 7,
  AUG: 8,
  SEP: 9,
  OCT: 10,
  NOV: 11,
  DEC: 12,
};

function parseBirthYear(dateStr) {
  const parts = parseGedDateParts(dateStr);
  return parts?.year ?? null;
}

function parseGedDateParts(dateStr) {
  if (!dateStr) return null;
  const before = GedDate.yearBeforeEra(dateStr);
  if (before) return { year: before, month: null, day: null, approx: true };
  const raw = GedDate.fromIso(dateStr).trim();
  if (
    !raw ||
    /^unknown$/i.test(raw) ||
    /^inconnu(e)?$/i.test(raw) ||
    /^desconocido$/i.test(raw) ||
    raw === "?"
  )
    return null;

  const approx = /^(ABT|EST|CAL|ABOUT|VERS|CIRCA)\b/i.test(raw);
  const cleaned = raw
    .replace(/^(ABT|EST|CAL|ABOUT|VERS|CIRCA)\s+/i, "")
    .replace(/^(BET|FROM|TO|AND)\b.*/i, (m) => {
      // Prefer the later bound for BET X AND Y when assessing death, earlier for birth — handled by caller
      return m;
    });

  // BET 1307 AND 1314 → use first year for range start / last for end via flags
  const bet = raw.match(
    /BET\s+(\d{1,2}\s+)?([A-Z]{3}\s+)?(\d{3,4})\s+AND\s+(\d{1,2}\s+)?([A-Z]{3}\s+)?(\d{3,4})/i
  );
  if (bet) {
    return {
      year: Number(bet[3]),
      month: bet[2] ? GED_MONTH_INDEX[bet[2].trim().toUpperCase()] || null : null,
      day: bet[1] ? Number(bet[1]) : null,
      approx: true,
      rangeEndYear: Number(bet[6]),
    };
  }

  const full = cleaned.match(
    /^(?:(\d{1,2})\s+)?(?:([A-Z]{3})\s+)?(\d{3,4})$/i
  );
  if (!full) {
    const yearOnly = raw.match(/(\d{3,4})/);
    if (!yearOnly) return null;
    return { year: Number(yearOnly[1]), month: null, day: null, approx: true };
  }
  return {
    year: Number(full[3]),
    month: full[2] ? GED_MONTH_INDEX[full[2].toUpperCase()] || null : null,
    day: full[1] ? Number(full[1]) : null,
    approx,
  };
}

function gedPartsToDate(parts, { endOfRange = false } = {}) {
  if (!parts?.year) return null;
  const year = endOfRange && parts.rangeEndYear ? parts.rangeEndYear : parts.year;
  const month = parts.month || (endOfRange ? 12 : 1);
  const day = parts.day || (endOfRange ? 28 : 1);
  return new Date(year, month - 1, day);
}

/** Age at death from birth/death GED dates, or null if not computable. */
function ageAtDeathOf(person) {
  if (!person?.death?.status) return null;
  const birth = parseGedDateParts(person.birth?.date);
  const death = parseGedDateParts(person.death?.date);
  if (!birth?.year || !death?.year) return null;
  const birthDate = gedPartsToDate(birth);
  const deathDate = gedPartsToDate(death, { endOfRange: true });
  if (!birthDate || !deathDate || deathDate < birthDate) return null;
  return {
    ...diffAgeYears(
      birthDate,
      deathDate,
      Boolean(birth.approx || death.approx)
    ),
    deathDate,
  };
}

/** Hypothetical age at `atDate` from birth alone (ignores death). */
function wouldBeAgeAt(person, atDate) {
  if (!atDate) return null;
  const birth = parseGedDateParts(person.birth?.date);
  if (!birth?.year) return null;
  const birthDate = gedPartsToDate(birth);
  if (!birthDate || birthDate > atDate) return null;
  return diffAgeYears(birthDate, atDate, birth.approx);
}

function ageAtNarrative(person, atDate) {
  if (!atDate) return null;
  const birth = parseGedDateParts(person.birth?.date);
  const death = person.death?.status
    ? parseGedDateParts(person.death?.date)
    : null;
  const deathDate = death ? gedPartsToDate(death, { endOfRange: true }) : null;
  const ageAtDeath = ageAtDeathOf(person);
  const wouldBeAge = wouldBeAgeAt(person, atDate);

  if (deathKnownOnGraph(person) && deathDate && deathDate < atDate) {
    return {
      kind: "dead",
      deathDate,
      deadFor: diffAgeYears(deathDate, atDate, Boolean(death.approx)),
      ageAtDeath,
      wouldBeAge,
    };
  }

  // Undated death, once the following chapter has started.
  if (deathKnownOnGraph(person) && person.death?.status && !deathDate) {
    return {
      kind: "dead",
      deathDate: null,
      deadFor: null,
      ageAtDeath,
      wouldBeAge,
    };
  }

  if (!birth?.year) return { kind: "unknown", ageAtDeath };

  const birthDate = gedPartsToDate(birth);
  if (birthDate > atDate) {
    return { kind: "unborn", ageAtDeath };
  }

  return {
    kind: "alive",
    ageAtDeath,
    wouldBeAge,
    ...diffAgeYears(birthDate, atDate, birth.approx),
  };
}

/** Under a year old. With a date that is only roughly known, nobody can say "newborn". */
function infantAge({ months, approx }, t) {
  return months || approx ? t("narrativeInfant", { months: months || 1 }) : t("narrativeNewborn");
}

function formatYearsAge(age, t) {
  if (!age || age.years == null) return null;
  if (age.years < 1) {
    return infantAge(age, t);
  }
  return age.approx
    ? t("narrativeAgeApprox", { age: age.years })
    : t("narrativeAgeValue", { age: age.years });
}

function diffAgeYears(fromDate, toDate, approx = false) {
  let years = toDate.getFullYear() - fromDate.getFullYear();
  let months = toDate.getMonth() - fromDate.getMonth();
  if (toDate.getDate() < fromDate.getDate()) months -= 1;
  if (months < 0) {
    years -= 1;
    months += 12;
  }
  return { years: Math.max(0, years), months: Math.max(0, months), approx };
}

function formatDeadForShort(deadFor, t) {
  if (!deadFor) return "†";
  if (deadFor.years < 1) {
    return t("deadForShortMonths", {
      months: Math.max(1, deadFor.months || 1),
    });
  }
  return deadFor.approx
    ? t("deadForShortApprox", { years: deadFor.years })
    : t("deadForShort", { years: deadFor.years });
}

function formatDeadForLong(ageInfo, t) {
  const deadFor = ageInfo?.deadFor;
  if (!deadFor) return t("narrativeDead");
  if (deadFor.years < 1) {
    return t("narrativeDeadForMonths", {
      months: Math.max(1, deadFor.months || 1),
    });
  }
  const duration = deadFor.approx
    ? t("narrativeDeadForApprox", { years: deadFor.years })
    : t("narrativeDeadFor", { years: deadFor.years });
  if (ageInfo.deathDate) {
    const when = formatDateForUi(`${ageInfo.deathDate.getFullYear()}`);
    return `${duration} (${when})`;
  }
  return duration;
}

function formatAgeShort(ageInfo, t) {
  if (!ageInfo || ageInfo.kind === "unknown" || ageInfo.kind === "unborn") {
    return "";
  }
  if (ageInfo.kind === "dead") {
    if (ageInfo.ageAtDeath?.years != null) {
      return ageInfo.ageAtDeath.approx
        ? t("deadAgeShortApprox", { age: ageInfo.ageAtDeath.years })
        : t("deadAgeShort", { age: ageInfo.ageAtDeath.years });
    }
    return formatDeadForShort(ageInfo.deadFor, t);
  }
  if (ageInfo.years < 1) {
    return infantAge(ageInfo, t);
  }
  return ageInfo.approx
    ? t("yearsShortApprox", { age: ageInfo.years })
    : t("yearsShort", { age: ageInfo.years });
}

function formatAgeLong(ageInfo, t) {
  if (!ageInfo || ageInfo.kind === "unknown") return t("narrativeNoAge");
  if (ageInfo.kind === "unborn") return t("narrativeNoAge");
  if (ageInfo.kind === "dead") {
    return formatDeadForLong(ageInfo, t);
  }
  return formatYearsAge(ageInfo, t) || t("narrativeNoAge");
}

function renderAgeFact(icon, label, value) {
  if (!value) return "";
  return `<div class="sheet-fact">
        <span class="sheet-fact-icon">${sheetIcon(icon)}</span>
        <div>
          <span class="sheet-fact-label">${escapeHtml(label)}</span>
          <span class="sheet-fact-value">${escapeHtml(value)}</span>
        </div>
      </div>`;
}

/** Age-related facts for the character sheet (death age + narrative ages). */
function renderPersonAgeFacts(person, t) {
  const ageInfo = currentNarrativeTime
    ? ageAtNarrative(person, currentNarrativeTime)
    : null;
  const ageAtDeath = ageInfo?.ageAtDeath || ageAtDeathOf(person);
  const parts = [];

  if (ageInfo?.kind === "alive") {
    parts.push(
      renderAgeFact("events", t("narrativeAge"), formatAgeLong(ageInfo, t))
    );
  } else if (ageInfo?.kind === "dead") {
    if (ageAtDeath) {
      parts.push(
        renderAgeFact(
          "death",
          t("narrativeAgeAtDeath"),
          formatYearsAge(ageAtDeath, t)
        )
      );
    }
    if (ageInfo.wouldBeAge) {
      parts.push(
        renderAgeFact(
          "events",
          t("narrativeWouldBeAge"),
          formatYearsAge(ageInfo.wouldBeAge, t)
        )
      );
    }
    parts.push(
      renderAgeFact(
        "death",
        t("narrativeDeadLabel"),
        formatDeadForLong(ageInfo, t)
      )
    );
  } else if (ageAtDeath) {
    // No narrative clock, but we still know age at death
    parts.push(
      renderAgeFact(
        "death",
        t("narrativeAgeAtDeath"),
        formatYearsAge(ageAtDeath, t)
      )
    );
  }

  return parts.join("");
}

function localizeNarrativeField(value) {
  if (value == null) return "";
  if (typeof value === "string") return value;
  const lang = window.getLang ? window.getLang() : "en";
  return value[lang] || value.fr || value.en || value.es || "";
}

function narrativeBounds(narrative) {
  if (!narrative?.start || !narrative?.end) return null;
  const start = new Date(narrative.start);
  const end = new Date(narrative.end);
  if (Number.isNaN(+start) || Number.isNaN(+end) || end < start) return null;
  return { start, end, spanMs: Math.max(+end - +start, 1) };
}

/** Death mark appears from the chapter after the death, never during it. */
function deathKnownOnGraph(person) {
  if (!person?.death?.status) return false;
  const bounds = currentNarrative ? narrativeBounds(currentNarrative) : null;
  const parts = person.death?.date ? parseGedDateParts(person.death.date) : null;
  if (bounds && parts?.year) {
    const deathStart = gedPartsToDate(parts);
    const deathEnd = gedPartsToDate(parts, { endOfRange: true });
    if (!deathStart || !deathEnd) return false;
    // A date without a time covers the whole day, so a death stays unmarked
    // for every chapter that still falls on that day.
    const dayStart = new Date(deathStart);
    dayStart.setHours(0, 0, 0, 0);
    const dayEnd = new Date(deathEnd);
    dayEnd.setHours(23, 59, 59, 999);
    if (dayEnd >= bounds.start && dayStart <= bounds.end) return false;
    return dayEnd < bounds.start;
  }
  if (bounds && !parts?.year) {
    const book = Number(window.__nowPlaying?.bookIndex || 0);
    const chapter = Number(window.__nowPlaying?.chapterIndex || 0);
    const gate = person.visibleFrom;
    if (
      gate &&
      book &&
      chapter &&
      Number(gate.book_index) === book &&
      Number(gate.chapter_index) === chapter
    ) {
      return false;
    }
  }
  return true;
}

function sortedNarrativeMoments(narrative) {
  return [...sidecarList(narrative?.moments)].sort(
    (a, b) => +new Date(a.at) - +new Date(b.at)
  );
}

function momentAtTime(narrative, atDate) {
  const moments = sortedNarrativeMoments(narrative);
  if (!moments.length) return null;
  let current = moments[0];
  for (const m of moments) {
    if (+new Date(m.at) <= +atDate) current = m;
    else break;
  }
  return current;
}

function momentIndexAtTime(narrative, atDate) {
  const moments = sortedNarrativeMoments(narrative);
  if (!moments.length) return -1;
  let idx = 0;
  for (let i = 0; i < moments.length; i++) {
    if (+new Date(moments[i].at) <= +atDate) idx = i;
    else break;
  }
  return idx;
}

function normalizeNarrativeCharacterId(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (s.startsWith("@") && s.endsWith("@")) return s;
  if (/^I\d+$/i.test(s)) return `@${s.toUpperCase()}@`;
  return s;
}

function narrativeCastIds(moment) {
  const ids = new Set();
  for (const raw of moment?.characters || []) {
    const id = normalizeNarrativeCharacterId(raw);
    if (id) ids.add(id);
  }
  // The list can be empty or miss somebody whom the event's own text names
  [moment?.label, moment?.summary].forEach((text) => {
    narrativeTextHits(localizeNarrativeField(text)).forEach((hit) => {
      if (hit.kind === "person") ids.add(hit.id);
    });
  });
  return ids;
}

function shortDisplayName(node) {
  const name = String(node?.name || "").trim();
  if (!name) return node?.id || "";
  const parts = name.split(/\s+/);
  if (parts.length <= 3) return name;
  return `${parts[0]} ${parts[parts.length - 1]}`;
}

function isNarrativeFriseOpen() {
  const panel = document.getElementById("narrativePanel");
  if (!panel || panel.classList.contains("is-hidden")) return false;
  return !panel.classList.contains("is-collapsed");
}

/** The event for which the reader asked to see everybody. */
let pausedEventKey = "";

const eventKeyOf = (moment) => (moment ? [moment.at, localizeNarrativeField(moment.label)].join("|") : "no event");

function currentEventKey() {
  return eventKeyOf(momentAtTime(currentNarrative, currentNarrativeTime));
}

/**
 * Who is on stage: the people of the event first, then those that the pages read since it began
 * have named (`readPeople`). An earlier event chosen in the timeline shows only its own.
 */
function stageCast() {
  const cast = narrativeCastIds(momentAtTime(currentNarrative, currentNarrativeTime));
  const read = currentNarrative?.readPeople;
  if (read && read.event === currentEventKey()) read.ids.forEach((id) => cast.add(id));
  return cast;
}

const isEventPaused = () => Boolean(pausedEventKey) && pausedEventKey === currentEventKey();

/**
 * Whether the graph shows only the people of the current event: with the timeline open, and also
 * with it closed while the page follows the reading (`followKey`), so that no event text has to
 * be seen. A click on an empty spot shows everybody until the next event.
 */
function isNarrativeCastShown() {
  if (isEventPaused()) return false;
  return isNarrativeFriseOpen() || Boolean(currentNarrative?.followKey);
}

/** Drop event-cast highlight and restore free graph exploration (or pinned focus). */
function releaseNarrativeFriseHighlight() {
  cancelHoverRestore();
  activeHover = null;
  activeNarrativeCast = null;
  d3.selectAll("body > .tooltip, .tooltip, .link-tooltip").style(
    "display",
    "none"
  );
  d3.selectAll(".node, .node-label-root").classed("is-event-cast", false);
  if (lastFocusedNode || lastFocusedLink) {
    restorePersistentEmphasis();
  } else {
    restoreFocusNeighborSpread();
    clearGraphEmphasis(0);
  }
}

function emphasizeNarrativeCast(ids, { duration = 160 } = {}) {
  const cast = ids instanceof Set ? ids : new Set(ids || []);
  if (!isNarrativeCastShown()) {
    activeNarrativeCast = null;
    return;
  }
  activeNarrativeCast = cast.size ? cast : null;
  heldLink = null;
  if (!cast.size) {
    if (!isSelectionPinned() && !activeHover) clearGraphEmphasis(duration);
    return;
  }
  d3.selectAll(".node, .node-label-root").classed("is-event-cast", (d) =>
    cast.has(d.id)
  );
  const amongCast = (l) => {
    const { sourceId, targetId } = linkEnds(l);
    return cast.has(sourceId) && cast.has(targetId);
  };
  d3.selectAll(".link, .link-hit").classed("is-event-link", amongCast);
  emphasizeGraph({
    nodeIds: cast,
    linkKeep: amongCast,
    raiseId: null,
    duration,
    raise: true,
    revealKeptLinks: true,
  });
  // Without anybody to show, the graph would be empty
  graphSvg?.classed("is-event-view", !isSelectionPinned() && (allNodes || []).some((n) => cast.has(n.id)));
}

function syncNarrativeCastFromTime({ force = false } = {}) {
  if (!currentNarrative || !currentNarrativeTime) {
    activeNarrativeCast = null;
    d3.selectAll(".node, .node-label-root").classed("is-event-cast", false);
    return;
  }
  if (!isNarrativeCastShown()) {
    // Keep time/ages, but no highlight that nothing on the page explains
    if (activeNarrativeCast) releaseNarrativeFriseHighlight();
    else activeNarrativeCast = null;
    return;
  }
  const cast = stageCast();
  if (!force && (isSelectionPinned() || activeHover)) {
    activeNarrativeCast = cast.size ? cast : null;
    return;
  }
  if (cast.size) emphasizeNarrativeCast(cast);
  else {
    activeNarrativeCast = null;
    if (!isSelectionPinned() && !activeHover) clearGraphEmphasis(120);
  }
  window.PlacesMap?.refresh();
}

/** The last arrangement of an event: the same one again for the same question, and a start for the next. */
const castArrangement = { key: "", shares: null, placed: null };
/** The same for a whole chapter, and where its texts are, for the view to show them all. */
const chapterArrangement = { key: "", shares: null, placed: null };
const ARRANGED_MAX = 24; // more people than that stand in rows
let homeTextBoxes = [];

/** Where these people stand in the free view, and the texts on the lines between them. */
function arrangeCast(cast, room, memo = castArrangement, isShown = () => true) {
  const isCast = new Set(cast.map((n) => n.id));
  const pairs = new Map();
  (allLinks || []).forEach((l) => {
    const { sourceId, targetId } = linkEnds(l);
    if (sourceId === targetId || !isCast.has(sourceId) || !isCast.has(targetId)) return;
    if (!isShown(l)) return;
    const key = chapterPairKey(l);
    if (!pairs.has(key)) pairs.set(key, { from: sourceId, to: targetId, labels: [] });
    const pair = pairs.get(key);
    if (l.type === "kin" && l.steps.every((step) => step === "child")) pair.up = sourceId;
    if (l.type === "family" && l.relation === "Parent") pair.up = sourceId;
    if (l.type === "family" && (l.relation === "Spouse" || l.relation === "Sibling")) pair.level = true;
  });
  d3.selectAll("g.chapter-link-label").each(function (d) {
    const pair = pairs.get(chapterPairKey(d));
    if (!pair) return;
    // "along" goes from the source of the line that is drawn
    const line = drawnLink(d);
    if (!isLinkInDepth(line)) return; // its text is hidden
    const { sourceId, targetId } = linkEnds(line);
    Object.assign(pair, { from: sourceId, to: targetId });
    const own = d._chapterAlong;
    pair.labels.push({ id: d, ...linkTextSize(d, this), side: own == null ? "any" : own < 0.5 ? "near" : "far" });
  });
  const people = [...cast].sort((a, b) => String(a.id).localeCompare(String(b.id))).map((n) => ({ id: n.id, box: focusNameBox(n, 0, 0) }));
  const links = [...pairs].sort(([a], [b]) => a.localeCompare(b)).map(([, pair]) => pair);
  const size = (value) => Math.round(value / 8);
  const key = JSON.stringify([
    size(room.width),
    size(room.height),
    people.map(({ id, box }) => [id, size(box.right)]),
    links.map(({ labels, ...link }) => [link, labels.map((label) => [label.side, size(label.width)])]),
  ]);
  if (memo.key === key) {
    // Drawn again since: the same texts are other objects now
    const old = [...memo.placed.along.values()];
    const labels = links.flatMap((link) => link.labels);
    return { ...memo.placed, along: new Map(labels.map((label, i) => [label.id, old[i]])) };
  }
  const placed = FocusLayout.arrange(people, links, room, { before: memo.shares });
  Object.assign(memo, { key, shares: placed.shares, placed });
  return placed;
}

/**
 * Bring the people of the current event next to each other in the middle of the view. The others
 * are hidden meanwhile, so they take no room. In the free view they fill it, each text on its own
 * line (`FocusLayout.arrange`); in the layered views they keep their order in time.
 */
function frameNarrativeCast() {
  if (getLayoutMode() === "map" || isSelectionPinned()) return;
  const svgNode = graphSvg?.node();
  const frame = visibleStageFrame();
  const cast = (allNodes || []).filter((n) => activeNarrativeCast?.has(n.id));
  if (!svgNode || !graphZoom || !frame || !cast.length) {
    restoreFocusNeighborSpread();
    return;
  }
  snapshotHomePositionsIfNeeded();
  const homeX = (n) => n.homeX ?? n.x;
  const homeY = (n) => n.homeY ?? n.y;
  let boxes;
  if (isLayeredLayout()) {
    const heights = cast.map(homeY);
    const midY = (Math.min(...heights) + Math.max(...heights)) / 2;
    const axis = focusAxisFor(midY, cast, 0.5);
    // Around the one nearest to the middle
    const near = (n) => Math.abs(homeY(n) - midY);
    const first = cast.reduce((best, n) => (near(n) < near(best) ? n : best));
    const rest = new Set(cast.filter((n) => n !== first).map((n) => n.id));
    const ties = focusTies(first.id, rest);
    const xs = FocusLayout.gather(
      focusLayoutPerson(first, undefined, axis),
      cast.filter((n) => n !== first).map((n) => focusLayoutPerson(n, ties.get(n.id), axis)),
      []
    );
    const spots = new Map();
    cast.forEach((n) => spots.set(n.id, { x: xs.get(n.id), y: axis.a * homeY(n) + axis.b }));
    boxes = cast.map((n) => FocusLayout.boxOf(focusLayoutPerson(n, undefined, axis), xs.get(n.id)));
    d3.selection().interrupt("focus-fan");
    clearFocusLinkLanes();
    clearFocusLabelPlaces();
    focusFanEgoId = null;
    focusFanProgress = 0;
    focusFanActive = true;
    slidePeopleTo(spots, axis);
  } else {
    d3.selection().interrupt("focus-fan");
    clearFocusLinkLanes();
    clearFocusLabelPlaces();
    const placed = arrangeCast(cast, { width: frame.box.width - 48, height: frame.bottom - frame.top - 24 });
    // Any fixed point will do: the view comes to it
    const origin = { x: d3.mean(allNodes, homeX), y: d3.mean(allNodes, homeY) };
    const spots = new Map();
    placed.spots.forEach((spot, id) => spots.set(id, { x: origin.x + spot.x, y: origin.y + spot.y }));
    placed.along.forEach((along, label) => {
      label._focusLabelPlace = { along, dx: 0, dy: 0, scale: 1 };
    });
    focusFanEgoId = EVERYBODY;
    focusFanProgress = 0;
    focusFanActive = true;
    boxes = placed.boxes.map((box) => ({
      left: box.left + origin.x,
      right: box.right + origin.x,
      top: box.top + origin.y,
      bottom: box.bottom + origin.y,
    }));
    slidePeopleTo(spots, { a: 1, b: 0 });
  }
  const middle = {
    x: (Math.min(...boxes.map((b) => b.left)) + Math.max(...boxes.map((b) => b.right))) / 2,
    y: (Math.min(...boxes.map((b) => b.top)) + Math.max(...boxes.map((b) => b.bottom))) / 2,
  };
  const view = FocusLayout.viewOf(
    middle,
    boxes,
    { width: frame.box.width - 48, height: frame.bottom - frame.top - 24 },
    { min: 0.45, max: 1.6 }
  );
  const rect = svgNode.getBoundingClientRect();
  graphSvg.interrupt();
  dropUnfinishedZoomGesture();
  graphSvg
    .transition()
    .duration(420)
    .ease(d3.easeCubicOut)
    .call(
      graphZoom.transform,
      d3.zoomIdentity
        .translate(frame.centerX - rect.left + view.dx, frame.centerY - rect.top + view.dy)
        .scale(view.scale)
        .translate(-middle.x, -middle.y)
    );
}

function goToNarrativeMoment(index, { clearFocus = true, forceCast = true, frame = true } = {}) {
  if (!currentNarrative) return;
  const moments = sortedNarrativeMoments(currentNarrative);
  if (!moments.length) return;
  const i = Math.max(0, Math.min(moments.length - 1, index));
  const date = new Date(moments[i].at);
  if (Number.isNaN(+date)) return;
  if (clearFocus) {
    pausedEventKey = ""; // the reader chose this event
    lastFocusedNode = null;
    lastFocusedLink = null;
    focusScope = "depth";
    nucleusKind = "all";
    syncFocusChip();
    // When the view goes to the event, people slide there from where they stand
    if (!frame) restoreFocusNeighborSpread({ animate: false });
  }
  setNarrativeTime(date);
  syncNarrativeCastFromTime({ force: forceCast });
  // After the frame in which a redraw may fit everybody in the view
  if (frame) requestAnimationFrame(frameNarrativeCast);
}

function formatNarrativeClock(date, narrative) {
  if (!date) return "";
  if (narrative?.syntheticClock) {
    return (
      narrative.spanLabel ||
      narrative.location ||
      narrative.date_label ||
      ""
    );
  }
  const lang = window.getLang ? window.getLang() : "en";
  const precision = narrative?.precision || "day";
  const opts =
    precision === "year"
      ? { year: "numeric" }
      : precision === "month"
        ? { year: "numeric", month: "long" }
        : {
            year: "numeric",
            month: "long",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit",
          };
  try {
    return new Intl.DateTimeFormat(lang === "en" ? "en-GB" : lang, opts).format(date);
  } catch (_) {
    return date.toISOString();
  }
}

function resizeNodeLabelBackground(labelGroupSelection) {
  labelGroupSelection.each(function () {
    const g = d3.select(this);
    const labelEl = g.select(".node-label").node();
    const yearEl = g.select(".node-year").node();
    if (!labelEl) return;
    const b1 = labelEl.getBBox();
    const b2 = yearEl && yearEl.textContent ? yearEl.getBBox() : null;
    const padX = 5;
    const padY = 3;
    const x = Math.min(b1.x, b2 ? b2.x : b1.x) - padX;
    const y = Math.min(b1.y, b2 ? b2.y : b1.y) - padY;
    const right = Math.max(
      b1.x + b1.width,
      b2 ? b2.x + b2.width : b1.x + b1.width
    );
    const bottom = Math.max(
      b1.y + b1.height,
      b2 ? b2.y + b2.height : b1.y + b1.height
    );
    g.select(".node-label-bg")
      .attr("x", x)
      .attr("y", y)
      .attr("width", Math.max(right - x + padX, 8))
      .attr("height", Math.max(bottom - y + padY, 8));
  });
}

/** The year to write for a person. A guessed one only places them on the page: it is never shown. */
const shownBirthYear = (person) =>
  person?.birthYear == null || person.birthYearInferred ? "" : String(Math.round(person.birthYear));

function nodeSecondaryLabel(d) {
  const t = window.t || ((k, p) => k);
  if (currentNarrativeTime) {
    const ageInfo = ageAtNarrative(d, currentNarrativeTime);
    const ageText = formatAgeShort(ageInfo, t);
    if (ageText) return ageText;
    const born = shownBirthYear(d);
    if (born && ageInfo?.kind !== "dead" && ageInfo?.kind !== "unborn") {
      const years = currentNarrativeTime.getFullYear() - Number(born);
      if (years >= 0 && years < 130) return t("yearsShort", { age: years });
    }
  }
  return shownBirthYear(d);
}

function refreshNodeAgeLabels() {
  const years = d3.selectAll(".node-year");
  if (years.empty()) return;
  years.text((d) => nodeSecondaryLabel(d));
  const markDead = (d) => {
    if (!currentNarrativeTime) return false;
    const info = ageAtNarrative(d, currentNarrativeTime);
    return info?.kind === "dead";
  };
  d3.selectAll(".node").classed("is-dead-at-time", markDead);
  d3.selectAll(".node-label-root").classed("is-dead-at-time", markDead);
  d3.selectAll(".cross").text((d) => (deathKnownOnGraph(d) ? "✝" : ""));
  resizeNodeLabelBackground(d3.selectAll(".node-label-group"));
}

function parseMomentPageHint(moment) {
  if (moment?.page != null && moment.page !== "" && !/page/i.test(String(moment.page))) {
    const start = Number(moment.page);
    const end = Number(moment.page_end || moment.page);
    if (Number.isFinite(start)) return { start, end: Number.isFinite(end) ? Math.max(start, end) : start };
  }
  const raw = [moment?.page, moment?.page_hint, moment?.at, moment?.label]
    .filter((value) => value != null && value !== "")
    .join(" ");
  const match = /\[?\s*PAGES?\s*(\d+)(?:\s*[-–]\s*(\d+))?\s*\]?/i.exec(raw);
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2] || match[1]);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return { start, end: Math.max(start, end) };
}

function momentIndexForReadingPage(narrative, state = {}) {
  const moments = sortedNarrativeMoments(narrative);
  if (!moments.length) return -1;
  // The tablet sent only what is reached: the reader is at the last one
  if (narrative.reachedOnly) return moments.length - 1;
  const page = Number(state.page);
  const ranged = moments.map((moment) => parseMomentPageHint(moment));
  if (Number.isFinite(page) && ranged.some(Boolean)) {
    let idx = 0;
    for (let i = 0; i < moments.length; i++) {
      if (!ranged[i]) continue;
      if (page >= ranged[i].start) idx = i;
      else break;
    }
    return idx;
  }
  const start = Number(state.ch_start_page);
  const end = Number(state.ch_end_page);
  let pct = Number(state.chapter_pct);
  if (
    !Number.isFinite(pct) &&
    Number.isFinite(page) &&
    Number.isFinite(start) &&
    Number.isFinite(end) &&
    end > start
  ) {
    pct = (page - start) / (end - start);
  }
  if (!Number.isFinite(pct)) return 0;
  pct = Math.min(1, Math.max(0, pct));
  if (moments.length === 1) return 0;
  return Math.min(moments.length - 1, Math.floor(pct * moments.length));
}

function setNarrativeTime(date, { updateSlider = true, syncCast = true } = {}) {
  currentNarrativeTime = date;
  window.__narrativeTime = date;
  window.PlacesMap?.clearFocus?.();
  if (updateSlider && currentNarrative) {
    const bounds = narrativeBounds(currentNarrative);
    const slider = document.getElementById("narrativeSlider");
    if (bounds && slider) {
      const ratio = Math.min(
        1,
        Math.max(0, (+date - +bounds.start) / bounds.spanMs)
      );
      slider.value = String(Math.round(ratio * Number(slider.max || 1000)));
    }
  }
  updateNarrativePanelUI();
  refreshNodeAgeLabels();
  if (syncCast) syncNarrativeCastFromTime();
  window.PlacesMap?.refresh();
  // Living/deceased filter depends on narrative time
  if (graphFilters.vitality !== "all" && window.allNodes?.length) {
    rebuildCurrentGraph();
  }
  // Refresh open character sheet so ages follow the scrubber
  const modal = document.getElementById("modalContainer");
  if (modal && !modal.classList.contains("hidden") && lastFocusedNode) {
    const fresh =
      allNodes.find((n) => n.id === lastFocusedNode.id) || lastFocusedNode;
    showModalContent(fresh);
  }
}

function updateNarrativePanelUI() {
  const panel = document.getElementById("narrativePanel");
  if (!panel || !currentNarrative || !currentNarrativeTime) return;
  const t = window.t || ((k, p) => {
    if (!p) return k;
    return Object.entries(p).reduce(
      (s, [key, val]) => s.replace(`{${key}}`, val),
      k
    );
  });

  const when = document.getElementById("narrativeWhen");
  const span = document.getElementById("narrativeSpan");
  const meta = document.getElementById("narrativeMeta");
  const momentEl = document.getElementById("narrativeMoment");
  const castEl = document.getElementById("narrativeCast");
  const indexEl = document.getElementById("narrativeEventIndex");
  const prevBtn = document.getElementById("narrativePrev");
  const nextBtn = document.getElementById("narrativeNext");

  if (when) {
    when.textContent = formatNarrativeClock(
      currentNarrativeTime,
      currentNarrative
    );
  }
  // Closed, the button says when and where, never what happens: that would tell the story ahead
  const whenCollapsed = document.getElementById("narrativeWhenCollapsed");
  const whereCollapsed = document.getElementById("narrativeWhereCollapsed");
  if (whenCollapsed && whereCollapsed) {
    const now = momentAtTime(currentNarrative, currentNarrativeTime);
    const clock = formatNarrativeClock(currentNarrativeTime, currentNarrative);
    const where = localizeNarrativeField(now?.place || now?.location || currentNarrative.location) || "";
    whenCollapsed.textContent = localizeNarrativeField(clock) || "";
    whereCollapsed.textContent = where === whenCollapsed.textContent ? "" : where;
  }
  if (span) {
    const spanLabel = localizeNarrativeField(currentNarrative.spanLabel);
    span.textContent = spanLabel
      ? t("narrativeSpan", { span: spanLabel })
      : "";
  }
  if (meta) {
    const bits = [];
    if (currentNarrative.location) {
      const location = localizeNarrativeField(currentNarrative.location);
      const marked = t("narrativeLocation", { location: "\u0000" });
      bits.push(
        escapeHtmlGlobal(marked).replace(
          "\u0000",
          linkNarrativePlace(location) || linkifyNarrativeText(location)
        )
      );
    }
    if (currentNarrative.note) {
      bits.push(linkifyNarrativeText(localizeNarrativeField(currentNarrative.note)));
    }
    meta.innerHTML = bits.join(" · ");
  }

  const moments = sortedNarrativeMoments(currentNarrative);
  const momentIdx = momentIndexAtTime(currentNarrative, currentNarrativeTime);
  const moment = momentIdx >= 0 ? moments[momentIdx] : null;

  if (indexEl) {
    indexEl.textContent = moments.length
      ? t("narrativeEventOf", {
          n: String(momentIdx + 1),
          total: String(moments.length),
        })
      : "";
  }
  if (prevBtn) prevBtn.disabled = momentIdx <= 0;
  if (nextBtn) nextBtn.disabled = momentIdx < 0 || momentIdx >= moments.length - 1;

  if (momentEl) {
    if (moment) {
      momentEl.innerHTML = `
        <div class="narrative-moment-label">${linkifyNarrativeText(
          localizeNarrativeField(moment.label)
        )}</div>
        <div class="narrative-moment-summary">${linkifyNarrativeText(
          localizeNarrativeField(moment.summary)
        )}</div>
      `;
    } else {
      momentEl.innerHTML = `<div class="narrative-moment-summary">${escapeHtmlGlobal(t("narrativeNoEvent"))}</div>`;
    }
  }

  if (castEl) {
    const castIds = [...narrativeCastIds(moment)];
    const roster = window.allNodes || allNodes || [];
    const nodes = castIds
      .map((id) => roster.find((n) => n.id === id))
      .filter(Boolean);
    if (nodes.length) {
      castEl.hidden = false;
      castEl.innerHTML = nodes
        .map(
          (n) =>
            `<button type="button" class="narrative-cast-chip narrative-entity is-person" data-person-id="${escapeHtmlGlobal(
              n.id
            )}" title="${escapeHtmlGlobal(n.name || n.id)}">${escapeHtmlGlobal(
              shortDisplayName(n)
            )}</button>`
        )
        .join("");
    } else {
      castEl.hidden = true;
      castEl.innerHTML = "";
    }
  }

  document.querySelectorAll(".narrative-tick").forEach((btn) => {
    const at = btn.dataset.at;
    btn.classList.toggle("is-active", moment && moment.at === at);
  });
}

function narrativeRoster() {
  return window.allNodes || allNodes || [];
}

function foldNarrativeMatch(text) {
  return String(text || "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[''`´’]/g, "'")
    .toLowerCase();
}

function narrativeFoldMap(text) {
  const source = String(text || "");
  let folded = "";
  const indexMap = [];
  for (let i = 0; i < source.length; i++) {
    const piece = foldNarrativeMatch(source[i]);
    for (const ch of piece) {
      folded += ch;
      indexMap.push(i);
    }
  }
  return { folded, indexMap };
}

function narrativeWordChar(ch) {
  return /[\p{L}\p{N}]/u.test(ch || "");
}

function narrativePersonKeys(node, tokenCounts) {
  const keys = new Set();
  const add = (value) => {
    const folded = foldNarrativeMatch(value).replace(/\s+/g, " ").trim();
    if (folded.length >= 3) keys.add(folded);
  };
  add(node?.name);
  add(shortDisplayName(node));
  (node?.nicknames || []).forEach(add);
  const parts = String(node?.name || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length) {
    const first = foldNarrativeMatch(parts[0]);
    if (first.length >= 4 && tokenCounts.get(first) === 1) add(parts[0]);
    const last = foldNarrativeMatch(parts[parts.length - 1]);
    const particleName = /\b(de|du|des|d')\b/i.test(String(node?.name || ""));
    if (!particleName && last.length >= 4 && tokenCounts.get(last) === 1) add(parts[parts.length - 1]);
  }
  const royal = String(node?.name || "").match(/^(\S+\s+[IVXLCDM]+)\b/);
  if (royal) add(royal[1]);
  return [...keys];
}

function narrativePlaceKeys(place) {
  const keys = new Set();
  const add = (value) => {
    const folded = foldNarrativeMatch(value).replace(/\s+/g, " ").trim();
    if (folded.length >= 4) keys.add(folded);
  };
  add(place?.name);
  (place?.aliases || []).forEach(add);
  return [...keys];
}

function narrativeLexicon() {
  const roster = narrativeRoster();
  const tokenCounts = new Map();
  roster.forEach((node) => {
    String(node?.name || "")
      .trim()
      .split(/\s+/)
      .forEach((part) => {
        const folded = foldNarrativeMatch(part);
        if (!folded) return;
        tokenCounts.set(folded, (tokenCounts.get(folded) || 0) + 1);
      });
  });
  const entries = [];
  const placeKeys = new Set();
  (window.PlacesMap?.places?.() || []).forEach((place) => {
    narrativePlaceKeys(place).forEach((key) => {
      placeKeys.add(key);
      entries.push({ key, kind: "place", id: place.name });
    });
  });
  roster.forEach((node) => {
    const fullName = foldNarrativeMatch(node?.name).replace(/\s+/g, " ").trim();
    narrativePersonKeys(node, tokenCounts).forEach((key) => {
      // A surname such as "France" must not steal a place name mentioned in a sheet.
      if (placeKeys.has(key) && key !== fullName) return;
      entries.push({ key, kind: "person", id: node.id });
    });
  });
  entries.sort((a, b) => b.key.length - a.key.length || a.kind.localeCompare(b.kind));
  return entries;
}

function linkNarrativePlace(location) {
  const place = window.PlacesMap?.findPlace?.(location);
  if (!place) return "";
  return `<button type="button" class="narrative-entity is-place" data-place="${escapeHtmlGlobal(
    place.name
  )}">${escapeHtmlGlobal(location)}</button>`;
}

/** The people and places a text names, in order, without overlaps. */
function narrativeTextHits(text, excludePersonId) {
  const source = String(text || "");
  if (!source) return [];
  const { folded, indexMap } = narrativeFoldMap(source);
  const entries = narrativeLexicon().filter(
    (entry) => !(excludePersonId && entry.kind === "person" && entry.id === excludePersonId)
  );
  const hits = [];
  entries.forEach((entry) => {
    let from = 0;
    while (from < folded.length) {
      const at = folded.indexOf(entry.key, from);
      if (at < 0) break;
      const start = indexMap[at];
      const endIndex = at + entry.key.length - 1;
      const end = (indexMap[endIndex] ?? start) + 1;
      const before = source[start - 1];
      const after = source[end];
      const overlaps = hits.some((hit) => start < hit.end && end > hit.start);
      // A first name followed by another surname is not the one person here with that first name
      const someoneElse =
        entry.kind === "person" && !entry.key.includes(" ") && /^\s+(?:de\s+|du\s+|des\s+|d['’]\s*)\p{Lu}/u.test(source.slice(end));
      if (!overlaps && !someoneElse && !narrativeWordChar(before) && !narrativeWordChar(after)) {
        hits.push({ start, end, kind: entry.kind, id: entry.id });
      }
      from = at + Math.max(entry.key.length, 1);
    }
  });
  return hits.sort((a, b) => a.start - b.start);
}

function linkifyNarrativeText(text, excludePersonId) {
  const source = String(text || "");
  const hits = narrativeTextHits(source, excludePersonId);
  let html = "";
  let cursor = 0;
  hits.forEach((hit) => {
    html += escapeHtmlGlobal(source.slice(cursor, hit.start));
    const label = escapeHtmlGlobal(source.slice(hit.start, hit.end));
    if (hit.kind === "person") {
      html += `<button type="button" class="narrative-entity is-person" data-person-id="${escapeHtmlGlobal(
        hit.id
      )}">${label}</button>`;
    } else {
      html += `<button type="button" class="narrative-entity is-place" data-place="${escapeHtmlGlobal(
        hit.id
      )}">${label}</button>`;
    }
    cursor = hit.end;
  });
  html += escapeHtmlGlobal(source.slice(cursor));
  return html;
}

function friezeCanHover(event) {
  if (event?.pointerType && event.pointerType !== "mouse") return false;
  if (event?.type?.startsWith("mouse") && window.matchMedia?.("(pointer: coarse)")?.matches) {
    return false;
  }
  return Boolean(window.matchMedia?.("(hover: hover)")?.matches);
}

function showGraphLayoutForPerson() {
  if (getLayoutMode() !== "map") return;
  setLayoutMode(lastGraphLayout || "genealogy");
  rebuildCurrentGraph();
}

function clearPersonFocusForPlace() {
  lastFocusedNode = null;
  lastFocusedLink = null;
  focusScope = "depth";
  nucleusKind = "all";
  hideCharacterSheet({ refit: false });
  syncFocusChip();
}

function showMapForPlace(placeName) {
  const place = window.PlacesMap?.findPlace?.(placeName);
  if (!place) return null;
  clearPersonFocusForPlace();
  if (getLayoutMode() !== "map") {
    setLayoutMode("map");
    rebuildCurrentGraph();
  } else {
    window.PlacesMap?.show?.();
  }
  window.PlacesMap?.focusPlace?.(place);
  return place;
}

function beginFriezePreview(kind, id) {
  if (friezePreview && !friezePreview.pinned && friezePreview.kind === kind && friezePreview.id === id) {
    return;
  }
  if (friezePreview && !friezePreview.pinned) endFriezePreview();
  friezePreview = {
    kind,
    id,
    pinned: false,
    previousLayout: getLayoutMode(),
    previousFocus: lastFocusedNode,
    previousLink: lastFocusedLink,
  };
  if (kind === "person") {
    const node = narrativeRoster().find((item) => item.id === id);
    if (!node) return;
    showGraphLayoutForPerson();
    focusNode(node, { frame: false }); // only passing over a name
    return;
  }
  showMapForPlace(id);
}

function endFriezePreview() {
  const preview = friezePreview;
  if (!preview || preview.pinned) return;
  friezePreview = null;
  window.PlacesMap?.clearFocus?.();
  if (preview.previousLayout && getLayoutMode() !== preview.previousLayout) {
    setLayoutMode(preview.previousLayout);
    rebuildCurrentGraph();
  }
  if (preview.previousFocus) {
    focusNode(preview.previousFocus, { frame: false });
  } else {
    lastFocusedNode = null;
    lastFocusedLink = preview.previousLink || null;
    focusScope = "depth";
    syncFocusChip();
    if (isNarrativeFriseOpen()) syncNarrativeCastFromTime({ force: true });
    else clearGraphEmphasis(120);
  }
}

function pinFriezeEntity(kind, id) {
  beginFriezePreview(kind, id);
  if (friezePreview) friezePreview.pinned = true;
  if (kind === "person") {
    const node =
      (allNodes || []).find((item) => item.id === id) ||
      narrativeRoster().find((item) => item.id === id);
    scheduleCenterGraphOnNode(node);
  }
}

function friezeEntityFromEvent(event) {
  return event.target?.closest?.(".narrative-entity") || null;
}

function onFriezeEntityPointerOver(event) {
  if (!friezeCanHover(event)) return;
  const entity = friezeEntityFromEvent(event);
  if (!entity) return;
  if (entity.dataset.personId) beginFriezePreview("person", entity.dataset.personId);
  else if (entity.dataset.place) beginFriezePreview("place", entity.dataset.place);
}

function onFriezeEntityPointerOut(event) {
  if (!friezeCanHover(event)) return;
  const entity = friezeEntityFromEvent(event);
  if (!entity) return;
  const next = event.relatedTarget;
  if (next && entity.contains(next)) return;
  endFriezePreview();
}

function onFriezeEntityClick(event) {
  const entity = friezeEntityFromEvent(event);
  if (!entity) return;
  event.preventDefault();
  event.stopPropagation();
  if (entity.dataset.personId) pinFriezeEntity("person", entity.dataset.personId);
  else if (entity.dataset.place) pinFriezeEntity("place", entity.dataset.place);
}

function escapeHtmlGlobal(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function bindNarrativePanel() {
  const slider = document.getElementById("narrativeSlider");
  if (slider && !slider.dataset.bound) {
    slider.dataset.bound = "1";
    slider.addEventListener("input", () => {
      if (!currentNarrative) return;
      const bounds = narrativeBounds(currentNarrative);
      if (!bounds) return;
      const ratio = Number(slider.value) / Number(slider.max || 1000);
      const date = new Date(+bounds.start + ratio * bounds.spanMs);
      setNarrativeTime(date, { updateSlider: false });
    });
    // Once the slider is let go, not at every step of the drag
    slider.addEventListener("change", frameNarrativeCast);
  }

  const prevBtn = document.getElementById("narrativePrev");
  const nextBtn = document.getElementById("narrativeNext");
  if (prevBtn && !prevBtn.dataset.bound) {
    prevBtn.dataset.bound = "1";
    prevBtn.addEventListener("click", () => {
      const idx = momentIndexAtTime(currentNarrative, currentNarrativeTime);
      if (idx > 0) goToNarrativeMoment(idx - 1);
    });
  }
  if (nextBtn && !nextBtn.dataset.bound) {
    nextBtn.dataset.bound = "1";
    nextBtn.addEventListener("click", () => {
      const moments = sortedNarrativeMoments(currentNarrative);
      const idx = momentIndexAtTime(currentNarrative, currentNarrativeTime);
      if (idx >= 0 && idx < moments.length - 1) goToNarrativeMoment(idx + 1);
    });
  }

  const panel = document.getElementById("narrativePanel");
  if (panel && !panel.dataset.entityBound) {
    panel.dataset.entityBound = "1";
    panel.addEventListener("pointerover", onFriezeEntityPointerOver);
    panel.addEventListener("pointerout", onFriezeEntityPointerOut);
    panel.addEventListener("mouseover", onFriezeEntityPointerOver);
    panel.addEventListener("mouseout", onFriezeEntityPointerOut);
    panel.addEventListener("click", onFriezeEntityClick);
  }
}

function setChapterNarrative(narrative) {
  currentNarrative = narrative || null;
  window.__chapterNarrative = currentNarrative;
  // The people of the previous chapter's event must not stay highlighted in this one
  if (activeNarrativeCast && !isSelectionPinned()) clearGraphEmphasis(0);
  activeNarrativeCast = null;
  const panel = document.getElementById("narrativePanel");
  const ticks = document.getElementById("narrativeTicks");
  bindNarrativePanel();

  const bounds = narrativeBounds(currentNarrative);
  if (!panel) return;

  if (!bounds) {
    panel.classList.add("is-hidden");
    currentNarrativeTime = null;
    window.__narrativeTime = null;
    d3.selectAll(".node, .node-label-root").classed("is-event-cast", false);
    refreshNodeAgeLabels();
    return;
  }

  panel.classList.remove("is-hidden");
  if (ticks) {
    const moments = sortedNarrativeMoments(currentNarrative);
    ticks.innerHTML = moments
      .map((m, i) => {
        const label = localizeNarrativeField(m.label);
        const at = +new Date(m.at);
        const ratio =
          bounds && !Number.isNaN(at)
            ? Math.min(1, Math.max(0, (at - +bounds.start) / bounds.spanMs))
            : moments.length <= 1
              ? 0
              : i / (moments.length - 1);
        return `<button type="button" class="narrative-tick" role="listitem" data-at="${escapeHtmlGlobal(
          m.at
        )}" data-index="${i}" title="${escapeHtmlGlobal(label)}" aria-label="${escapeHtmlGlobal(
          label
        )}" style="left:${(ratio * 100).toFixed(2)}%"><span>${escapeHtmlGlobal(
          label
        )}</span></button>`;
      })
      .join("");
    ticks.querySelectorAll(".narrative-tick").forEach((btn) => {
      btn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const idx = Number(btn.dataset.index);
        if (Number.isFinite(idx)) goToNarrativeMoment(idx);
      });
    });
  }

  setNarrativeTime(bounds.start, { syncCast: false });
  // A new snapshot of the chapter leaves the selected person highlighted
  syncNarrativeCastFromTime({ force: !isSelectionPinned() });
  window.PlacesMap?.refresh();
}

function findChapterNarrative(filePath) {
  const file = String(filePath || "");
  const books = window.__catalogBooks || [];
  for (const book of books) {
    for (const ch of book.chapters || []) {
      const chFile = String(ch.file || "").replace(/\\/g, "/");
      const norm = chFile.startsWith("/ged/")
        ? chFile
        : `/ged/${chFile.replace(/^\/+/, "")}`;
      if (norm === file || chFile === file) {
        return ch.narrative || null;
      }
    }
  }
  return null;
}

/** Kinship ASSO: RELA is the role of the link holder (source). */
function kinshipRole(relation) {
  const raw = String(relation || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
  if (
    raw === "uncle" || raw === "oncle" || raw === "aunt" || raw === "tante" ||
    raw === "onkel" || raw === "tio" || raw === "tia" || raw === "zio" || raw === "zia"
  ) {
    return "uncle";
  }
  if (raw === "nephew" || raw === "neveu" || raw === "niece" || raw === "neffe" || raw === "nichte") return "nephew";
  if (
    raw === "grandparent" ||
    raw === "grandfather" ||
    raw === "grandmother" ||
    raw === "grand-pere" ||
    raw === "grand-mere" ||
    raw === "grandpere" ||
    raw === "grandmere" ||
    raw === "grand-parent" ||
    raw === "grand parent" ||
    raw === "grossvater" ||
    raw === "grossmutter" ||
    raw === "abuelo" ||
    raw === "abuela" ||
    raw === "nonno" ||
    raw === "nonna"
  ) {
    return "grandparent";
  }
  if (
    raw === "grandchild" ||
    raw === "grandson" ||
    raw === "granddaughter" ||
    raw === "petit-fils" ||
    raw === "petite-fille" ||
    raw === "petit fils" ||
    raw === "petite fille" ||
    raw === "petit-enfant" ||
    raw === "petit enfant"
  ) {
    return "grandchild";
  }
  if (raw === "cousin" || raw === "cousine") return "cousin";
  return null;
}

function inferBirthYears(nodes, links) {
  const years = new Map();
  nodes.forEach((n) => {
    const y = parseBirthYear(n.birth?.date);
    if (y != null) years.set(n.id, y);
  });

  const familyLinks = links.filter((l) => l.type === "family");
  const kinshipLinks = links.filter(
    (l) => l.type === "association" && kinshipRole(l.relation)
  );
  for (let pass = 0; pass < 8; pass++) {
    let changed = false;
    familyLinks.forEach((l) => {
      const sid = typeof l.source === "object" ? l.source.id : l.source;
      const tid = typeof l.target === "object" ? l.target.id : l.target;
      const sy = years.get(sid);
      const ty = years.get(tid);
      if (l.relation === "Parent") {
        if (sy != null && ty == null) {
          years.set(tid, sy + 25);
          changed = true;
        } else if (ty != null && sy == null) {
          years.set(sid, ty - 25);
          changed = true;
        }
      } else if (l.relation === "Spouse") {
        if (sy != null && ty == null) {
          years.set(tid, sy);
          changed = true;
        } else if (ty != null && sy == null) {
          years.set(sid, ty);
          changed = true;
        }
      } else if (l.relation === "Sibling") {
        if (sy != null && ty == null) {
          years.set(tid, sy + 2);
          changed = true;
        } else if (ty != null && sy == null) {
          years.set(sid, ty - 2);
          changed = true;
        }
      }
    });
    kinshipLinks.forEach((l) => {
      const sid = typeof l.source === "object" ? l.source.id : l.source;
      const tid = typeof l.target === "object" ? l.target.id : l.target;
      const role = kinshipRole(l.relation);
      const sy = years.get(sid);
      const ty = years.get(tid);
      if (role === "cousin") {
        if (sy != null && ty == null) {
          years.set(tid, sy);
          changed = true;
        } else if (ty != null && sy == null) {
          years.set(sid, ty);
          changed = true;
        }
        return;
      }
      const holderOlder =
        role === "uncle" || role === "grandparent";
      const delta = role === "grandparent" || role === "grandchild" ? 50 : 25;
      const olderId = holderOlder ? sid : tid;
      const youngerId = holderOlder ? tid : sid;
      const olderYear = years.get(olderId);
      const youngerYear = years.get(youngerId);
      if (olderYear != null && youngerYear == null) {
        years.set(youngerId, olderYear + delta);
        changed = true;
      } else if (youngerYear != null && olderYear == null) {
        years.set(olderId, youngerYear - delta);
        changed = true;
      }
    });
    if (!changed) break;
  }

  const known = [...years.values()];
  if (known.length === 0) {
    assignGenerations(nodes, links);
    nodes.forEach((n) => {
      const year = 1200 + (n.generation ?? 0) * 25;
      years.set(n.id, year);
      n.birthYear = year;
      n.birthYearInferred = true;
    });
    return years;
  }
  const fallback = known.reduce((a, b) => a + b, 0) / known.length;
  nodes.forEach((n) => {
    if (!years.has(n.id)) years.set(n.id, fallback);
    n.birthYear = years.get(n.id);
    n.birthYearInferred = parseBirthYear(n.birth?.date) == null;
  });
  return years;
}

/** Normalize layout ids; legacy `hierarchy` → `chrono`. */
function normalizeLayoutMode(mode) {
  if (mode === "force") return "force";
  if (mode === "genealogy") return "genealogy";
  if (mode === "map") return "map";
  // `hierarchy` was birth-year (chronological), never true pedigree layers
  return "chrono";
}

function getLayoutMode() {
  return normalizeLayoutMode(currentLayoutMode);
}

/** Chrono + genealogy share layered Y bands, curved links, drag Y-lock. */
function isLayeredLayout(mode = getLayoutMode()) {
  return mode === "chrono" || mode === "genealogy";
}

function setLayoutMode(mode) {
  currentLayoutMode = normalizeLayoutMode(mode);
  if (currentLayoutMode !== "map") lastGraphLayout = currentLayoutMode;
  localStorage.setItem("cm_layout", currentLayoutMode);
  document.querySelectorAll("[data-layout]").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.layout === currentLayoutMode);
  });
  syncMapLayoutToggle();
  return currentLayoutMode;
}

function syncMapLayoutToggle() {
  const btn = document.getElementById("mapLayoutToggle");
  if (!btn) return;
  const onMap = getLayoutMode() === "map";
  const hint = window.t ? window.t(onMap ? "mapToggleGraphHint" : "mapToggleHint") : "";
  btn.classList.toggle("is-active", onMap);
  btn.setAttribute("aria-pressed", onMap ? "true" : "false");
  if (hint) {
    btn.setAttribute("title", hint);
    btn.setAttribute("aria-label", window.t("mapToggle"));
  }
}

let overlayFrontZ = 80;

function hideHoverTooltips() {
  d3.selectAll("body > .tooltip, .tooltip, .link-tooltip").style("display", "none");
}

function bringOverlayToFront(root) {
  if (!root) return;
  overlayFrontZ += 1;
  root.classList.add("is-overlay-front");
  root.style.zIndex = String(overlayFrontZ);
  hideHoverTooltips();
}

function clearOverlayFront(root) {
  if (!root) return;
  root.classList.remove("is-overlay-front");
  root.style.zIndex = "";
}

function setFamilyTree(nodes, links) {
  familyTree = { nodes: nodes || [], links: links || [] };
  familyIndexCache = null;
  kinCache = { key: "", value: null };
  familyGuests.clear();
}

/** Keep someone's parents, siblings, spouses and children on the graph, chapter or not. */
function inviteFamilyCore(personId) {
  if (graphFilters.linkKind === "other") return;
  const known = new Set(familyTree.nodes.map((n) => n.id));
  familyNucleusIds(personId, "all", familyTree.links).forEach((id) => {
    if (known.has(id)) familyGuests.add(id);
  });
}

/** The family links behind every kinship question, with the longest ways they hold. */
function familyIndex() {
  if (!familyIndexCache) {
    const tree = Kinship.index(familyTree.nodes, familyTree.links);
    familyIndexCache = { tree, longest: [Kinship.longest(tree), Kinship.longest(tree, true)] };
  }
  return familyIndexCache;
}

function kinDepthMax() {
  return Math.max(1, familyIndex().longest[kinMarriages ? 1 : 0]);
}

/** Up to 1 step is what a selection shows anyway: the person's own links. */
function isDirectKinOnly() {
  return kinMode !== "all" && Math.min(kinDepth, kinDepthMax()) <= 1;
}

/**
 * Relatives of the selected person to draw, or null when only their own links count.
 * @returns {{relatives: Set, ids: Set, bridges: Set, edges: Set} | null}
 */
function kinSelection() {
  const ego = lastFocusedNode?.id;
  if (!ego || focusScope === "nucleus" || graphFilters.linkKind === "other") return null;
  // A person reached through the family tree may not belong to the chapter
  const visitor = Boolean(lastFocusedNode.kinBridge);
  if (!visitor && (isDirectKinOnly() || isChapterScope())) return null; // a chapter draws the deduced links themselves
  const cast = new Set((window.allNodes || []).filter(nodeMatchesGraphFilters).map((n) => n.id));
  if (!visitor && !cast.has(ego)) return null;
  const depth = Math.min(kinDepth, kinDepthMax());
  const key = [ego, visitor, kinMode, depth, kinMarriages, [...cast].join()].join("|");
  if (kinCache.key !== key) {
    kinCache = {
      key,
      value: isChapterScope() ? visitorKin(ego, cast) : Kinship.select(familyIndex().tree, ego, { mode: kinMode, depth, marriages: kinMarriages, cast }),
    };
  }
  return kinCache.value;
}

/** What "Family depth" asks for: `mode`, `depth` and whether marriages count. */
const kinWanted = () => ({ mode: kinMode, depth: Math.min(kinDepth, kinDepthMax()), marriages: kinMarriages });

/** Parents, spouses, brothers and sisters: hidden only when the reader asks for another degree alone. */
const isFirstDegreeShown = () => !isChapterScope() || focusScope === "nucleus" || Kinship.isWanted(1, kinWanted());

/**
 * The relations that the family tree proves without any recorded link, up to the depth chosen, as
 * links of type "kin". Only for the people of a chapter: a whole series would have thousands.
 */
function deducedKinLinks(ids) {
  if (graphFilters.linkKind === "other" || !isChapterScope() || ids.size > 60) return [];
  return Kinship.deduced(familyIndex().tree, ids, kinWanted()).map(({ from, to, path, steps }) => ({
    source: from,
    target: to,
    type: "kin",
    path,
    steps,
    notes: [],
    citations: [],
  }));
}

/** What the two people of a deduced link are to each other: [of the first, of the second]. */
function kinTermsOf({ path, steps }) {
  const about = kinAbout();
  return [KinTerms.describe({ path, steps }, about), KinTerms.describe({ path: [...path].reverse(), steps: invertKinSteps(steps) }, about)];
}

/** "grand-père et petit-fils", "cousins". */
function kinPairLabel(link) {
  const [a, b] = kinTermsOf(link).map(({ text }) => text);
  const isOneWord = !/\s/.test(a) && !/\s/.test(b);
  if (isOneWord && (a === b || b === `${a}e` || a === `${b}e`)) return `${a.length < b.length ? a : b}s`;
  return a === b ? a : (window.t || ((k, p) => `${p.a} / ${p.b}`))("pairOfTwo", { a, b });
}

/** Somebody from outside the chapter, and their relatives in it. Same form as Kinship.select. */
function visitorKin(ego, cast) {
  const { tree } = familyIndex();
  const edges = new Set();
  const near = [...cast].filter((id) => tree.pairs.has(Kinship.edgeKey(ego, id)) && isFirstDegreeShown());
  near.forEach((id) => edges.add(Kinship.edgeKey(ego, id)));
  const far = Kinship.deduced(tree, new Set([ego, ...cast]), kinWanted()).filter(({ from, to }) => from === ego || to === ego);
  const relatives = new Set([...near, ...far.map(({ from, to }) => (from === ego ? to : from))]);
  return { relatives, ids: new Set([ego, ...relatives]), bridges: new Set([ego]), edges };
}

/** How many relatives of the selected person their links show in the chapter. */
function shownRelatives(ego) {
  const found = new Set();
  (allLinks || []).forEach((l) => {
    const { sourceId, targetId } = linkEnds(l);
    if ((l.type === "family" || l.type === "kin") && (sourceId === ego || targetId === ego)) found.add(sourceId === ego ? targetId : sourceId);
  });
  return found.size;
}

function linkPairKey(link) {
  const { sourceId, targetId } = linkEnds(link);
  return Kinship.edgeKey(sourceId, targetId);
}

/** Links to light up for the selected person: their own, and the ways to their relatives. */
function makeKinLinkKeep(nodeId, kin) {
  const own = kinMode === "exact" && !isDirectKinOnly() && !isChapterScope() ? () => false : makeHoverStarLinkKeep(nodeId);
  return (link) =>
    own(link) ||
    // The chapter view draws one line per pair, whichever link stands for it
    (kin.edges.has(linkPairKey(link)) && (link._chapterPairLinks || [link]).some((l) => l.type === "family"));
}

function kinNodeIds(nodeId, kin) {
  const ids = new Set(kin.ids);
  if (kinMode !== "exact" || isDirectKinOnly() || isChapterScope()) hoverStarNodeIds(nodeId).forEach((id) => ids.add(id));
  return ids;
}

/**
 * Draw the people a selection brings in from outside the chapter, and remove those of the last one.
 * @returns {boolean} true when the graph was rebuilt
 */
function syncDrawnPeople() {
  if (getLayoutMode() === "map" || !window.allNodes?.length) return false;
  const people = (nodes) => (nodes || []).map((n) => n.id + (n.kinBridge ? "*" : "")).sort().join();
  if (people(allNodes) === people(getFilteredGraphData().nodes)) return false;
  rebuildCurrentGraph();
  return true;
}

function isLinkInDepth(link) {
  // Blood-default: hide ASSO until filter says otherwise or a node is focused
  if (!isAssocVisible(link)) return false;
  return !(graphFilters.linkKind === "other" && link.type === "family");
}

function syncKinControl() {
  const t = window.t || ((k) => k);
  const max = kinDepthMax();
  const depth = Math.min(kinDepth, max);
  const slider = document.getElementById("linkDepthSlider");
  if (slider) {
    slider.max = String(max);
    slider.value = String(depth);
    slider.setAttribute("aria-valuemax", String(max));
    slider.disabled = kinMode === "all" || max <= 1;
    slider.classList.toggle("is-disabled", slider.disabled);
  }
  const readout = document.getElementById("linkDepthValue");
  if (readout) {
    const label = { upto: "linkDepthModeUptoShort", exact: "linkDepthModeExactShort", all: "linkDepthModeAllShort" }[kinMode];
    readout.textContent = kinMode === "all" ? t(label) : `${t(label)} ${depth} / ${max}`;
  }
  document.querySelectorAll('input[name="linkDepthMode"]').forEach((el) => {
    el.checked = el.value === kinMode;
  });
  const marriages = document.getElementById("kinMarriages");
  if (marriages) marriages.checked = kinMarriages;

  const kin = kinSelection();
  const hint = document.getElementById("kinHint");
  if (hint) {
    const count = isChapterScope() && lastFocusedNode ? shownRelatives(lastFocusedNode.id) : 0;
    if (graphFilters.linkKind === "other") hint.textContent = t("kinHintOther");
    else if (!lastFocusedNode) {
      const n = (allLinks || []).filter((l) => l.type === "kin").length;
      hint.textContent = isChapterScope() ? t(n === 1 ? "kinDeducedOne" : "kinDeduced", { n }) : t("kinHintSelect");
    } else if (isChapterScope()) hint.textContent = t(count === 1 ? "kinFoundOne" : "kinFound", { n: count });
    else if (!kin) hint.textContent = t("kinHintDirect", { name: lastFocusedNode.name });
    else {
      hint.textContent =
        t(kin.relatives.size === 1 ? "kinFoundOne" : "kinFound", { n: kin.relatives.size }) +
        (kin.bridges.size ? ` ${t("kinBridges", { n: kin.bridges.size })}` : "");
    }
  }
  const legend = document.getElementById("legendKinBridge");
  if (legend) legend.hidden = !(allNodes || []).some((n) => n.kinBridge);
}

let kinRedrawTimer = null;

function changeKin({ depth = kinDepth, mode = kinMode, marriages = kinMarriages } = {}) {
  kinDepth = Math.max(1, Math.floor(Number(depth)) || 1);
  kinMode = mode === "exact" || mode === "all" ? mode : "upto";
  kinMarriages = Boolean(marriages);
  localStorage.setItem("cm_kin_depth", String(kinDepth));
  localStorage.setItem("cm_kin_mode", kinMode);
  localStorage.setItem("cm_kin_marriages", kinMarriages ? "1" : "0");
  syncKinControl();
  const redraw = () => {
    if (isChapterScope()) rebuildCurrentGraph();
    else if (lastFocusedNode && !syncDrawnPeople()) restorePersistentEmphasis();
    syncKinControl();
    syncFocusChip();
  };
  clearTimeout(kinRedrawTimer);
  kinRedrawTimer = setTimeout(redraw, 120); // once the slider rests
}

function parseFilterYear(value) {
  if (value == null || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const y = Math.floor(n);
  return y >= 1 && y <= 9999 ? y : null;
}

function countActiveGraphFilters() {
  let n = 0;
  if (graphFilters.query.trim()) n += 1;
  if (graphFilters.sex !== "all") n += 1;
  if (graphFilters.birthAfter != null) n += 1;
  if (graphFilters.birthBefore != null) n += 1;
  if (graphFilters.vitality !== "all") n += 1;
  if (graphFilters.bookEvidence) n += 1;
  // "blood" is the default — only all/other count as an active link filter
  if (graphFilters.linkKind !== "blood") n += 1;
  // "chapter" is the default reading scope
  if (graphFilters.scope !== "chapter") n += 1;
  return n;
}

function clearGraphFiltersState() {
  kinDepth = KIN_DEPTH;
  kinMode = "upto";
  kinMarriages = false;
  ["cm_kin_depth", "cm_kin_mode", "cm_kin_marriages"].forEach((key) => localStorage.removeItem(key));
  graphFilters = {
    query: "",
    sex: "all",
    birthAfter: null,
    birthBefore: null,
    vitality: "all",
    bookEvidence: false,
    linkKind: "blood",
    scope: "chapter",
  };
  writeFiltersToDom();
  persistGraphFilters();
  syncFiltersBadge();
}

/**
 * Node and link clicks close the filters popover and keep the saved filters.
 * @returns {boolean} true if a rebuild is required
 */
function prioritizeClickOverFilters() {
  setFiltersPopoverOpen(false);
  return false;
}

function syncFiltersBadge() {
  const badge = document.getElementById("filtersBadge");
  const toggle = document.getElementById("filtersToggle");
  const count = countActiveGraphFilters();
  if (badge) {
    badge.textContent = String(count);
    badge.classList.toggle("is-hidden", count === 0);
  }
  toggle?.classList.toggle("has-active-filters", count > 0);
}

function isPersonDeceasedForFilter(person) {
  if (currentNarrativeTime) {
    const age = ageAtNarrative(person, currentNarrativeTime);
    if (age?.kind === "dead") return true;
    if (age?.kind === "alive" || age?.kind === "unborn") return false;
  }
  return deathKnownOnGraph(person);
}

function nodeMatchesGraphFilters(node) {
  const q = graphFilters.query.trim().toLowerCase();
  if (q) {
    const name = String(node.name || "").toLowerCase();
    const nicks = [
      node.nickname,
      ...(Array.isArray(node.nicknames) ? node.nicknames : []),
    ]
      .filter(Boolean)
      .map((n) => String(n).toLowerCase());
    const hit =
      name.includes(q) ||
      nicks.some((nick) => nick.includes(q)) ||
      name.split(/\s+/).some((part) => part.includes(q));
    if (!hit) return false;
  }

  if (graphFilters.sex !== "all" && node.sex !== graphFilters.sex) return false;

  const birthYear = parseBirthYear(node.birth?.date);
  if (graphFilters.birthAfter != null) {
    if (birthYear == null || birthYear <= graphFilters.birthAfter) return false;
  }
  if (graphFilters.birthBefore != null) {
    if (birthYear == null || birthYear >= graphFilters.birthBefore) return false;
  }

  if (graphFilters.vitality === "deceased" && !isPersonDeceasedForFilter(node)) {
    return false;
  }
  if (graphFilters.vitality === "living" && isPersonDeceasedForFilter(node)) {
    return false;
  }

  if (graphFilters.bookEvidence) {
    if (!(node.firstMentions && node.firstMentions.length)) return false;
  }

  return true;
}

function linkMatchesKindFilter(link) {
  // "other" → ASSO only. "blood" / "all" keep both in the model so a node
  // click can reveal that character's ASSO without a rebuild.
  if (graphFilters.linkKind === "other") return link.type !== "family";
  return true;
}

/** Non-blood links: visible when filter is all/other, or on focused node. */
function isAssocVisible(link) {
  if (link.type === "family") return true;
  // Only those of the depth that was chosen are in the graph
  if (link.type === "kin" && !lastFocusedNode) return true;
  if (link.type !== "kin" && (graphFilters.linkKind === "all" || graphFilters.linkKind === "other")) {
    return true;
  }
  const ego = lastFocusedNode?.id;
  if (!ego) return false;
  const { sourceId, targetId } = linkEnds(link);
  return sourceId === ego || targetId === ego;
}

/** Set by createGraph — redraws node transforms + link paths. */
let redrawGraphGeometry = () => {};
/** Find new places for the labels on the lines, after people have moved for good. */
let relabelGraphLinks = () => {};
/** The labels were placed for the people of an event only: place them again once it is left. */
let labelsForEvent = false;

const isEventView = () => Boolean(graphSvg?.classed("is-event-view"));
/** Active d3.zoom behavior + svg selection (for focus fit). */
let graphZoom = null;
let graphSvg = null;

/**
 * A tap on a person stops its touchend, so d3-zoom never sees that touch end and keeps the
 * gesture open. The next moves of the view would be sent to it, and lost after a redraw.
 */
function dropUnfinishedZoomGesture() {
  const node = graphSvg?.node();
  if (node) delete node.__zooming;
}

/** The + and − buttons: they act on what is shown, the map or the graph. */
function zoomGraphBy(factor) {
  if (window.PlacesMap?.zoomBy?.(factor > 1 ? 1 : -1)) return;
  if (!graphZoom || !graphSvg) return;
  dropUnfinishedZoomGesture();
  graphSvg
    .transition()
    .duration(220)
    .ease(d3.easeCubicOut)
    .call(graphZoom.scaleBy, factor);
}

/** Visible graph/map area above the chapter frieze, below the reading chrome. */
function visibleStageFrame() {
  const container = document.getElementById("graphContainer");
  if (!container) return null;
  const box = container.getBoundingClientRect();
  let top = box.top;
  let bottom = box.bottom;
  const chrome = [
    container.querySelector(".stage-topbar"),
    document.querySelector(".focus-chip:not(.is-hidden)"),
  ];
  chrome.forEach((el) => {
    if (!el || el.hidden) return;
    const rect = el.getBoundingClientRect();
    if (rect.height < 2 || rect.bottom <= box.top || rect.top >= box.bottom) return;
    top = Math.max(top, rect.bottom + 8);
  });
  const panel = document.getElementById("narrativePanel");
  if (panel && !panel.classList.contains("is-hidden")) {
    const face = panel.classList.contains("is-collapsed")
      ? panel
      : document.getElementById("narrativeBody") || panel;
    const rect = face.getBoundingClientRect();
    if (rect.height > 2) bottom = Math.min(bottom, rect.top - 8);
  }
  if (bottom - top < 80) {
    top = box.top;
    bottom = box.bottom;
  }
  return {
    box,
    top,
    bottom,
    centerX: box.left + box.width / 2,
    centerY: (top + bottom) / 2,
  };
}

function liveGraphNode(nodeOrId) {
  const id = typeof nodeOrId === "string" ? nodeOrId : nodeOrId?.id;
  if (!id) return null;
  const rendered = [...document.querySelectorAll("#graphContainer .node")]
    .map((el) => el.__data__)
    .find((item) => item && item.id === id);
  if (rendered && Number.isFinite(rendered.x) && Number.isFinite(rendered.y)) return rendered;
  const stored = (allNodes || []).find((item) => item.id === id);
  if (stored && Number.isFinite(stored.x) && Number.isFinite(stored.y)) return stored;
  if (nodeOrId && typeof nodeOrId === "object" && Number.isFinite(nodeOrId.x) && Number.isFinite(nodeOrId.y)) {
    return nodeOrId;
  }
  return null;
}

function renderedNodeCircle(id) {
  const group = [...document.querySelectorAll("#graphContainer .node")].find(
    (el) => el.__data__?.id === id
  );
  return group?.querySelector("circle") || null;
}

/** Pan the current zoom so a frieze character sits in the visible area above the frieze. */
function centerGraphOnNode(node) {
  if (!graphZoom || !graphSvg || !node) return;
  const live = liveGraphNode(node);
  if (!live) return;
  const svgNode = graphSvg.node();
  const frame = visibleStageFrame();
  if (!svgNode || !frame) return;
  const rect = svgNode.getBoundingClientRect();
  const transform = d3.zoomTransform(svgNode);
  const circle = renderedNodeCircle(live.id);
  const circleRect = circle?.getBoundingClientRect();
  const screenX = circleRect
    ? circleRect.left + circleRect.width / 2 - rect.left
    : transform.applyX(live.x);
  const screenY = circleRect
    ? circleRect.top + circleRect.height / 2 - rect.top
    : transform.applyY(live.y);
  const targetX = frame.centerX - rect.left;
  const targetY = frame.centerY - rect.top;
  const dx = (targetX - screenX) / transform.k;
  const dy = (targetY - screenY) / transform.k;
  if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
  const next = transform.translate(dx, dy);
  // Apply immediately so the character is centered on the click itself.
  graphSvg.interrupt();
  graphSvg.call(graphZoom.transform, next);
}

let centerGraphTimer = 0;
let centerGraphFrame = 0;

function scheduleCenterGraphOnNode(node) {
  if (!node) return;
  const id = node.id;
  const run = () => {
    centerGraphOnNode(liveGraphNode(id) || node);
  };
  run();
  if (centerGraphFrame) cancelAnimationFrame(centerGraphFrame);
  if (centerGraphTimer) clearTimeout(centerGraphTimer);
  centerGraphFrame = requestAnimationFrame(() => {
    centerGraphFrame = 0;
    run();
  });
  // Focus can still move the node for a moment after the click.
  centerGraphTimer = setTimeout(() => {
    centerGraphTimer = 0;
    run();
  }, 460);
}
/** Chapter scope draws a fixed cast; its force simulation never runs. */
function isChapterScope() {
  return readingScopeValue(graphFilters.scope) === "chapter";
}

/** True while a focus fan-out has moved nodes off their home packing. */
let focusFanActive = false;
/** Character at the hub of the fan, and how far it is open (0 = home, 1 = open). */
let focusFanEgoId = null;
const EVERYBODY = "*"; // no hub: all the lines are straight
let focusFanProgress = 0;

function snapshotHomePositionsIfNeeded() {
  (allNodes || []).forEach((n) => {
    if (n.homeX == null && n.x != null) {
      n.homeX = n.x;
      n.homeY = n.y;
      n.homeTargetX = n.targetX != null ? n.targetX : n.x;
    }
  });
}

function clearFocusLinkLanes() {
  (allLinks || []).forEach((l) => {
    delete l._focusLane;
    delete l._focusLaneCount;
  });
}

function clearFocusLabelPlaces() {
  d3.selectAll("g.chapter-link-label").each((d) => {
    delete d._focusLabelPlace;
  });
}

/** Collect the direct neighbors moved by the focus fan (same star as the highlight). */
function focusDirectNeighborIds(egoId) {
  const keep = makeHoverStarLinkKeep(egoId);
  const neighborIds = new Set();
  const assoLinks = [];
  (allLinks || []).forEach((l) => {
    const { sourceId, targetId } = linkEnds(l);
    if (!keep(l)) return;
    const other = sourceId === egoId ? targetId : sourceId;
    if (other === egoId) return;
    neighborIds.add(other);
    if (l.type !== "family") assoLinks.push({ link: l, otherId: other });
  });
  return { neighborIds, assoLinks };
}

function assignFocusAssoLanes(assoLinks, neighbors) {
  assoLinks.sort((a, b) => {
    const na = neighbors.findIndex((node) => node.id === a.otherId);
    const nb = neighbors.findIndex((node) => node.id === b.otherId);
    return na - nb;
  });
  assoLinks.forEach((a, i) => {
    a.link._focusLane = i;
    a.link._focusLaneCount = assoLinks.length;
  });
}

/** Name pill of a force-layout node placed at (x, y); text starts right of the circle. */
function focusNameBox(node, x, y) {
  return {
    left: x - 12,
    right: x + 8 + estimateNodeLabelWidth(node),
    top: y - 14,
    bottom: y + 30,
  };
}

/** Relation labels drawn on the edges of `egoId`, with their size and preferred spots. */
/** Size of the text of a link: measured here when it was hidden at the last placement. */
function linkTextSize(label, node) {
  try {
    const box = d3.select(node).select("text.chapter-link-label-text").node()?.getBBox();
    if (box?.width > 0) return { width: box.width + 10, height: box.height + 6 };
  } catch (_) {
    /* getBBox can fail before the graph is painted */
  }
  return label._chapterLabelSize || { width: 72, height: 20 };
}

function focusRelationLabels(egoId) {
  const out = [];
  d3.selectAll("g.chapter-link-label").each(function (d) {
    const { sourceId, targetId } = linkEnds(d);
    if (sourceId !== egoId && targetId !== egoId) return;
    const fromSource = sourceId === egoId;
    // Directed roles come in pairs: keep each one on its own person's side
    const own = d._chapterAlong;
    const fromEgo = own == null ? null : fromSource ? own : 1 - own;
    out.push({
      datum: d,
      otherId: fromSource ? targetId : sourceId,
      fromSource,
      side: fromEgo == null ? "any" : fromEgo < 0.5 ? "near" : "far",
      size: linkTextSize(d, this),
      spots:
        fromEgo == null
          ? [0.58, 0.66, 0.5, 0.74, 0.42, 0.34]
          : fromEgo < 0.5
            ? [0.42, 0.36, 0.48, 0.3]
            : [0.68, 0.74, 0.62, 0.8],
    });
  });
  return out;
}

/**
 * Place the ring of neighbors for one radius / label scale. Pure arithmetic on
 * the focused star only — no DOM measuring, no pass over unrelated links.
 */
function tryFocusRing(ego, center, neighbors, labels, radius, scale) {
  const spots = new Map();
  const boxes = [focusNameBox(ego, center.x, center.y)];
  let collisions = 0;
  const hits = (box) => boxes.some((other) => chapterBoxesOverlap(box, other, 2));
  neighbors.forEach((node, i) => {
    const angle = (2 * Math.PI * i) / neighbors.length - Math.PI / 2;
    const spot = {
      x: center.x + Math.cos(angle) * radius,
      y: center.y + Math.sin(angle) * radius,
    };
    spots.set(node.id, spot);
    const box = focusNameBox(node, spot.x, spot.y);
    if (hits(box)) collisions += 1;
    boxes.push(box);
  });
  const places = [];
  labels.forEach((label) => {
    const spot = spots.get(label.otherId);
    if (!spot) return;
    const boxAt = (along) =>
      chapterLabelBox(
        {
          x: center.x + (spot.x - center.x) * along,
          y: center.y + (spot.y - center.y) * along,
        },
        label.size.width * scale,
        label.size.height * scale
      );
    let along = label.spots.find((candidate) => !hits(boxAt(candidate)));
    if (along == null) {
      along = label.spots[0];
      collisions += 1;
    }
    boxes.push(boxAt(along));
    places.push({
      datum: label.datum,
      place: { along: label.fromSource ? along : 1 - along, dx: 0, dy: 0, scale },
    });
  });
  return { radius, spots, boxes, places, collisions };
}

/**
 * Easy route to readable labels: open the ring step by step, then shrink the
 * relation text, and stop at the first setting where nothing collides.
 */
function solveFocusRing(ego, center, neighbors) {
  const labels = focusRelationLabels(ego.id);
  const maxRadius = Math.max(420, neighbors.length * 22);
  const steps = [];
  for (let r = 180; r <= 300; r += 30) steps.push([r, 1]);
  for (let r = 240; r <= 300; r += 30) steps.push([r, 0.85]);
  for (let r = 330; r <= maxRadius; r += 30) steps.push([r, 0.85]);
  steps.push([maxRadius, 0.72]);
  let best = null;
  for (const [radius, scale] of steps) {
    const ring = tryFocusRing(ego, center, neighbors, labels, radius, scale);
    if (!best || ring.collisions < best.collisions) best = ring;
    if (!best.collisions) break;
  }
  return best;
}

/** Slide unrelated characters outward until their name clears the focused star. */
function clearBystandersFromRing(ring, center, bystanders) {
  const spots = new Map();
  const boxes = [...ring.boxes];
  bystanders
    .map((node) => {
      const x = node.homeX ?? node.x;
      const y = node.homeY ?? node.y;
      return { node, x, y, dist: Math.hypot(x - center.x, y - center.y) };
    })
    .sort((a, b) => b.dist - a.dist)
    .forEach(({ node, x, y, dist }) => {
      const heading = dist > 1 ? Math.atan2(y - center.y, x - center.x) : 0;
      const start = Math.max(dist, ring.radius + 70);
      let spot = null;
      let box = null;
      // Same direction first, then slightly to either side, then further out
      search: for (let step = 0; step < 12; step += 1) {
        for (const turn of [0, 0.2, -0.2, 0.4, -0.4]) {
          const reach = start + step * 32;
          spot = {
            x: center.x + Math.cos(heading + turn) * reach,
            y: center.y + Math.sin(heading + turn) * reach,
          };
          box = focusNameBox(node, spot.x, spot.y);
          if (!boxes.some((other) => chapterBoxesOverlap(box, other, 4))) break search;
        }
      }
      boxes.push(box);
      spots.set(node.id, spot);
    });
  return spots;
}

/** Where a person stands in the layered views, as FocusLayout expects it. */
function focusLayoutPerson(node, tie, axis = { a: 1, b: 0 }) {
  const y = axis.a * (node.homeY ?? node.y) + axis.b;
  return { id: node.id, x: node.homeX ?? node.x, y, half: estimateNodeLabelHalfWidth(node), tie };
}

/**
 * Heights of the layered views while a person is selected: y -> a * y + b. Years far apart are
 * brought closer, all by the same factor and around the person, so the axis stays true.
 */
let focusAxis = { a: 1, b: 0 };

function focusAxisFor(egoY, neighbors, share = 0.75) {
  const frame = visibleStageFrame();
  if (!frame || !neighbors.length) return { a: 1, b: 0 };
  const reach = Math.max(...neighbors.map((n) => Math.abs((n.homeY ?? n.y) - egoY)));
  // What the view can show on one side of the person at the smallest readable size. A person may
  // stand off the middle (three quarters of the view), the people of an event are in the middle.
  const room = ((frame.bottom - frame.top - 24) * share) / 0.85 - 60;
  const a = Math.max(0.12, Math.min(1, room / Math.max(reach, 1)));
  return { a, b: egoY * (1 - a) };
}

function drawFocusAxis({ a, b }) {
  focusAxis = { a, b };
  d3.selectAll(".timeline-axis .timeline-guide, .timeline-axis .timeline-label").each(function () {
    const label = this.classList.contains("timeline-label");
    const names = label ? ["y"] : ["y1", "y2"];
    if (this.dataset.y == null) this.dataset.y = String(Number(this.getAttribute(names[0])) - (label ? 4 : 0));
    const y = a * Number(this.dataset.y) + b + (label ? 4 : 0);
    names.forEach((name) => this.setAttribute(name, y));
  });
}

/** How each direct relation is tied to the person: it decides on which side they go. */
function focusTies(egoId, neighborIds) {
  const ties = new Map([...neighborIds].map((id) => [id, "other"]));
  (allLinks || []).forEach((l) => {
    if (l.type !== "family" && l.type !== "kin") return;
    const { sourceId, targetId } = linkEnds(l);
    const other = sourceId === egoId ? targetId : targetId === egoId ? sourceId : null;
    if (!ties.has(other)) return;
    const relation = String(l.relation || "").toLowerCase();
    if (relation === "spouse") ties.set(other, "spouse");
    else if (ties.get(other) !== "spouse") ties.set(other, relation === "sibling" ? "sibling" : "family");
  });
  return ties;
}

/** Selected person whose place in the view is still to be set after the graph was redrawn. */
let focusToFrame = null;

/**
 * Put the selected person in the middle of the visible area, at a size where their relations
 * fit and names can be read. Uses the places people are moving to, not where they are now.
 */
function frameFocusedPerson(egoId, spots, { animate = true, texts = [] } = {}) {
  focusToFrame = null;
  syncFocusChip(); // it takes a part of the view
  const ego = (allNodes || []).find((n) => n.id === egoId);
  const svgNode = graphSvg?.node();
  const frame = visibleStageFrame();
  if (!ego || !svgNode || !graphZoom || !frame) return;
  const place = (node) => spots?.get(node.id) || { x: node.homeX ?? node.x, y: node.homeY ?? node.y };
  const center = place(ego);
  const { neighborIds } = focusDirectNeighborIds(egoId);
  const layered = isLayeredLayout();
  const boxes = (allNodes || [])
    .filter((n) => neighborIds.has(n.id))
    .map((n) => {
      const spot = place(n);
      return layered
        ? FocusLayout.boxOf({ y: spot.y, half: estimateNodeLabelHalfWidth(n) }, spot.x)
        : focusNameBox(n, spot.x, spot.y);
    });
  boxes.push(...texts);
  const view = FocusLayout.viewOf(center, boxes, {
    width: frame.box.width - 48,
    height: frame.bottom - frame.top - 24,
    // A ring of twenty people says nothing when only two of them can be seen
  }, layered ? {} : { min: 0.6 });
  const rect = svgNode.getBoundingClientRect();
  const next = d3.zoomIdentity
    .translate(frame.centerX - rect.left + view.dx, frame.centerY - rect.top + view.dy)
    .scale(view.scale)
    .translate(-center.x, -center.y);
  graphSvg.interrupt();
  dropUnfinishedZoomGesture();
  // Same time and pace as the people sliding into place, so it reads as one movement
  if (animate) graphSvg.transition().duration(420).ease(d3.easeCubicOut).call(graphZoom.transform, next);
  else graphSvg.call(graphZoom.transform, next);
}

/**
 * Arrange the graph around the selected person: a ring in the free view, sideways only in the
 * layered ones, where the height is a generation or a birth year.
 * @param {{animate?: boolean, frame?: boolean}} options `frame` also centers the view on them
 */
function applyFocusNeighborSpread(egoId, { animate = true, frame = true } = {}) {
  const ego = (allNodes || []).find((n) => n.id === egoId);
  if (!ego || ego.x == null) return;

  focusToFrame = null; // arranged now, so not again at the next frame
  snapshotHomePositionsIfNeeded();
  clearFocusLinkLanes();
  d3.selection().interrupt("focus-fan");

  let texts = []; // names and texts of the ring, for the view to show them whole
  const { neighborIds, assoLinks } = focusDirectNeighborIds(egoId);
  const neighbors = (allNodes || []).filter((n) => neighborIds.has(n.id));

  const egoX = ego.homeX ?? ego.x;
  const egoY = ego.homeY ?? ego.y;
  neighbors.sort((a, b) => {
    const aa = Math.atan2((a.homeY ?? a.y) - egoY, (a.homeX ?? a.x) - egoX);
    const bb = Math.atan2((b.homeY ?? b.y) - egoY, (b.homeX ?? b.x) - egoX);
    return aa - bb;
  });
  assignFocusAssoLanes(assoLinks, neighbors);

  clearFocusLabelPlaces();

  // Everyone goes home, except the ring and whoever stands in its way
  const spots = new Map([[egoId, { x: egoX, y: egoY }]]);
  const layered = isLayeredLayout();
  syncFocusChip(); // it takes a part of the view
  const axis = layered ? focusAxisFor(egoY, neighbors) : { a: 1, b: 0 };
  if (layered) {
    const ties = focusTies(egoId, neighborIds);
    const everybody = (allNodes || []).filter((n) => n.id !== egoId);
    FocusLayout.gather(
      focusLayoutPerson(ego, undefined, axis),
      everybody.filter((n) => neighborIds.has(n.id)).map((n) => focusLayoutPerson(n, ties.get(n.id), axis)),
      everybody.filter((n) => !neighborIds.has(n.id)).map((n) => focusLayoutPerson(n, undefined, axis))
    ).forEach((x, id) => {
      const node = (allNodes || []).find((n) => n.id === id);
      spots.set(id, { x, y: axis.a * (node.homeY ?? node.y) + axis.b });
    });
  } else if (neighbors.length) {
    const center = { x: egoX, y: egoY };
    const ring = solveFocusRing(ego, center, neighbors);
    texts = ring.boxes;
    ring.spots.forEach((spot, id) => spots.set(id, spot));
    ring.places.forEach(({ datum, place }) => {
      datum._focusLabelPlace = place;
    });
    clearBystandersFromRing(
      ring,
      center,
      (allNodes || []).filter((n) => n.id !== egoId && !neighborIds.has(n.id))
    ).forEach((spot, id) => spots.set(id, spot));
  }

  focusFanEgoId = layered ? null : egoId; // only the ring straightens its lines
  focusFanProgress = 0;
  focusFanActive = true;
  if (frame) frameFocusedPerson(egoId, spots, { animate, texts });
  slidePeopleTo(spots, axis, { animate });
}

/** Move everybody to their spot, or home when they have none. */
function slidePeopleTo(spots, axis, { animate = true } = {}) {
  const layered = isLayeredLayout();
  const axisFrom = focusAxis;
  const from = new Map(
    (allNodes || []).map((node) => [node.id, { x: node.x, y: node.y, yo: node.focusYOffset || 0 }])
  );

  const applyAt = (t) => {
    focusFanProgress = t;
    (allNodes || []).forEach((node) => {
      const f = from.get(node.id);
      if (!f) return;
      const spot = spots.get(node.id);
      const destX = spot ? spot.x : node.homeX ?? f.x;
      const destYo = spot ? spot.y - (node.homeY ?? f.y - f.yo) : 0;
      node.x = f.x + (destX - f.x) * t;
      node.focusYOffset = f.yo + (destYo - f.yo) * t;
      const homeY = node.homeY ?? f.y - f.yo;
      node.y = homeY + node.focusYOffset;
      node.targetX = destX;
      if (layered) node.fy = node.y;
    });
    if (layered) drawFocusAxis({ a: axisFrom.a + (axis.a - axisFrom.a) * t, b: axisFrom.b + (axis.b - axisFrom.b) * t });
    // The labels of the lines were placed for the previous positions
    if (t >= 1 && (layered || labelsForEvent || isEventView())) relabelGraphLinks();
    redrawGraphGeometry({ hiddenLabels: t >= 1 });
  };

  if (simulation) simulation.stop();
  if (!animate) {
    applyAt(1);
    return;
  }

  d3.transition("focus-fan")
    .duration(420)
    .ease(d3.easeCubicOut)
    .tween("focus-fan", () => (t) => applyAt(t));
}

function restoreFocusNeighborSpread({ animate = true } = {}) {
  d3.selection().interrupt("focus-fan");
  if (!focusFanActive && !(allNodes || []).some((n) => n.focusYOffset)) {
    clearFocusLinkLanes();
    return;
  }
  clearFocusLinkLanes();
  const from = new Map(
    (allNodes || []).map((node) => [
      node.id,
      { x: node.x, y: node.y, yo: node.focusYOffset || 0 },
    ])
  );

  const fromProgress = focusFanProgress;
  const axisFrom = focusAxis;

  const finish = () => {
    if (isLayeredLayout()) drawFocusAxis({ a: 1, b: 0 });
    (allNodes || []).forEach((node) => {
      if (node.homeX != null) {
        node.x = node.homeX;
        node.targetX = node.homeTargetX ?? node.homeX;
      }
      node.focusYOffset = 0;
      if (node.homeY != null) node.y = node.homeY;
      if (isLayeredLayout() && node.homeY != null) node.fy = node.homeY;
    });
    focusFanActive = false;
    focusFanEgoId = null;
    focusFanProgress = 0;
    clearFocusLabelPlaces();
    if (isLayeredLayout() || labelsForEvent) relabelGraphLinks();
    redrawGraphGeometry();
    // The chapter cast is a fixed layout: physics would pull it into a knot
    if (simulation && !isChapterScope()) simulation.alpha(0.12).restart();
  };

  if (!animate) {
    finish();
    return;
  }

  if (simulation) simulation.stop();
  d3.transition("focus-fan")
    .duration(380)
    .ease(d3.easeCubicOut)
    .tween("focus-fan-restore", () => (t) => {
      focusFanProgress = fromProgress * (1 - t);
      (allNodes || []).forEach((node) => {
        const f = from.get(node.id);
        if (!f) return;
        const toX = node.homeX ?? f.x;
        const toY = node.homeY ?? f.y;
        node.x = f.x + (toX - f.x) * t;
        node.y = f.y + (toY - f.y) * t;
        node.focusYOffset = f.yo * (1 - t);
        node.targetX = toX;
        if (isLayeredLayout()) node.fy = node.y;
      });
      if (isLayeredLayout()) drawFocusAxis({ a: axisFrom.a + (1 - axisFrom.a) * t, b: axisFrom.b * (1 - t) });
      redrawGraphGeometry({ hiddenLabels: false });
    })
    .on("end", finish);
}

function getFilteredGraphData() {
  const sourceNodes = window.allNodes || [];
  const sourceLinks = window.allLinks || [];
  const fullNodes = familyTree.nodes.length ? familyTree.nodes : sourceNodes;
  const fullLinks = familyTree.nodes.length ? familyTree.links : sourceLinks;
  let nodes = sourceNodes.filter(nodeMatchesGraphFilters);

  // When the family nucleus is active, force-include the focused character's
  // spouse / parents / children / siblings even if the chapter filter hides them.
  let nucleusIds = null;
  if (focusScope === "nucleus" && lastFocusedNode) {
    nucleusIds = familyNucleusIds(lastFocusedNode.id, nucleusKind, fullLinks);
    const nucleusNodes = fullNodes.filter((n) => nucleusIds.has(n.id));
    const existingIds = new Set(nodes.map((n) => n.id));
    nucleusNodes.forEach((n) => {
      if (!existingIds.has(n.id)) nodes.push(n);
    });
  }

  const kin = kinSelection();
  const ids = new Set(nodes.map((n) => n.id));
  const outsiders = new Set();
  [...familyGuests, ...(kin?.bridges || [])].forEach((id) => {
    const person = !ids.has(id) && familyTree.nodes.find((n) => n.id === id);
    if (!person) return;
    ids.add(id);
    outsiders.add(id);
    nodes.push({ ...person, kinBridge: true });
  });

  let links = sourceLinks.filter((l) => {
    const { sourceId, targetId } = linkEnds(l);
    if (!ids.has(sourceId) || !ids.has(targetId)) return false;
    return linkMatchesKindFilter(l);
  });

  // Also force-include family links between nucleus members.
  if (nucleusIds) {
    const nucleusLinks = fullLinks.filter((l) => {
      const { sourceId, targetId } = linkEnds(l);
      return nucleusIds.has(sourceId) && nucleusIds.has(targetId) && l.type === "family";
    });
    const existingKeys = new Set(links.map((l) => chapterPairKey(l)));
    nucleusLinks.forEach((l) => {
      const key = chapterPairKey(l);
      if (!existingKeys.has(key)) links.push(l);
    });
  }

  // The family links of the people who are not in the chapter
  if (outsiders.size) {
    const settled = (id) => !outsiders.has(id) || familyGuests.has(id);
    familyTree.links.forEach((l) => {
      const { sourceId, targetId } = linkEnds(l);
      if (l.type !== "family" || !ids.has(sourceId) || !ids.has(targetId)) return;
      if (!outsiders.has(sourceId) && !outsiders.has(targetId)) return;
      if ((settled(sourceId) && settled(targetId)) || kin?.edges.has(linkPairKey(l))) links.push(l);
    });
  }

  if (!isFirstDegreeShown()) links = links.filter((l) => l.type !== "family");
  links.push(...deducedKinLinks(ids));

  return { nodes, links };
}

function readFiltersFromDom() {
  const search = document.getElementById("searchBox");
  graphFilters.query = search?.value || "";
  const sex =
    document.querySelector('input[name="filterSex"]:checked')?.value || "all";
  graphFilters.sex = sex === "M" || sex === "F" ? sex : "all";
  graphFilters.birthAfter = parseFilterYear(
    document.getElementById("filterBirthAfter")?.value
  );
  graphFilters.birthBefore = parseFilterYear(
    document.getElementById("filterBirthBefore")?.value
  );
  const vitality =
    document.querySelector('input[name="filterVitality"]:checked')?.value ||
    "all";
  graphFilters.vitality =
    vitality === "living" || vitality === "deceased" ? vitality : "all";
  graphFilters.bookEvidence = Boolean(
    document.getElementById("filterBookEvidence")?.checked
  );
  const linkKind =
    document.querySelector('input[name="filterLinkKind"]:checked')?.value ||
    graphFilters.linkKind ||
    "blood";
  graphFilters.linkKind =
    linkKind === "all" || linkKind === "other" ? linkKind : "blood";
  const scope =
    document.querySelector('input[name="filterScope"]:checked')?.value ||
    "chapter";
  graphFilters.scope =
    scope === "volume" || scope === "series" ? scope : "chapter";
}

function writeFiltersToDom() {
  const search = document.getElementById("searchBox");
  if (search) search.value = graphFilters.query;
  document.querySelectorAll('input[name="filterSex"]').forEach((el) => {
    el.checked = el.value === graphFilters.sex;
  });
  const after = document.getElementById("filterBirthAfter");
  const before = document.getElementById("filterBirthBefore");
  if (after) after.value = graphFilters.birthAfter ?? "";
  if (before) before.value = graphFilters.birthBefore ?? "";
  document.querySelectorAll('input[name="filterVitality"]').forEach((el) => {
    el.checked = el.value === graphFilters.vitality;
  });
  document.querySelectorAll('input[name="filterLinkKind"]').forEach((el) => {
    el.checked = el.value === graphFilters.linkKind;
  });
  document.querySelectorAll('input[name="filterScope"]').forEach((el) => {
    el.checked = el.value === graphFilters.scope;
  });
  const book = document.getElementById("filterBookEvidence");
  if (book) book.checked = graphFilters.bookEvidence;
  syncFiltersBadge();
}

function persistGraphFilters() {
  try {
    localStorage.setItem("cm_graph_filters", JSON.stringify(graphFilters));
  } catch (_) {
    /* ignore */
  }
}

function loadGraphFilters() {
  try {
    const raw = localStorage.getItem("cm_graph_filters");
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return;
    graphFilters = {
      query: String(parsed.query || ""),
      sex: parsed.sex === "M" || parsed.sex === "F" ? parsed.sex : "all",
      birthAfter: parseFilterYear(parsed.birthAfter),
      birthBefore: parseFilterYear(parsed.birthBefore),
      vitality:
        parsed.vitality === "living" || parsed.vitality === "deceased"
          ? parsed.vitality
          : "all",
      bookEvidence: Boolean(parsed.bookEvidence),
      linkKind:
        parsed.linkKind === "all" || parsed.linkKind === "other"
          ? parsed.linkKind
          : "blood",
      scope:
        parsed.scope === "volume" || parsed.scope === "series"
          ? parsed.scope
          : "chapter",
    };
  } catch (_) {
    /* ignore */
  }
}

function applyGraphFilters({ debounce = false } = {}) {
  if (debounce) {
    clearTimeout(filtersApplyTimer);
    filtersApplyTimer = setTimeout(() => applyGraphFilters({ debounce: false }), 140);
    return;
  }
  readFiltersFromDom();
  persistGraphFilters();
  syncFiltersBadge();
  if (typeof window.reapplyReadingScope === "function") {
    window.reapplyReadingScope();
    return;
  }
  if (!window.allNodes?.length) return;
  rebuildCurrentGraph();
}

function resetGraphFilters() {
  clearGraphFiltersState();
  if (typeof window.reapplyReadingScope === "function") {
    window.reapplyReadingScope();
    return;
  }
  if (!window.allNodes?.length) return;
  rebuildCurrentGraph();
}

function setFiltersPopoverOpen(open) {
  const pop = document.getElementById("filtersPopover");
  const toggle = document.getElementById("filtersToggle");
  if (!pop || !toggle) return;
  pop.classList.toggle("is-hidden", !open);
  toggle.setAttribute("aria-expanded", open ? "true" : "false");
  const topbar = document.querySelector(".stage-topbar");
  if (open) {
    bringOverlayToFront(topbar);
    document.getElementById("searchBox")?.focus();
  } else {
    clearOverlayFront(topbar);
  }
}

function rebuildCurrentGraph() {
  if (getLayoutMode() === "map") {
    window.PlacesMap?.show();
    return;
  }
  window.PlacesMap?.hide();
  if (!window.allNodes?.length) return;
  if (!familyTree.nodes.length) setFamilyTree(window.allNodes, window.allLinks);
  // A fan still opening would drag the new graph to the places of the old one
  d3.selection().interrupt("focus-fan");
  const focusedId = lastFocusedNode?.id || null;
  const focusedLink = lastFocusedLink
    ? {
        source: linkEnds(lastFocusedLink).sourceId,
        target: linkEnds(lastFocusedLink).targetId,
      }
    : null;

  // With a person selected, a redrawn graph must not throw everybody somewhere else
  const before = focusedId ? new Map((allNodes || []).filter((n) => n.x != null).map((n) => [n.id, n])) : new Map();
  const egoBefore = before.get(focusedId);
  const heldAt = egoBefore && graphSvg?.node() ? d3.zoomTransform(graphSvg.node()).apply([egoBefore.x, egoBefore.y]) : null;
  const startAt = (id) => {
    if (!egoBefore) return {};
    const known = before.get(id);
    if (known) return { startX: known.homeX ?? known.x, startY: known.homeY ?? known.y };
    return { startX: (egoBefore.homeX ?? egoBefore.x) + (Math.random() - 0.5) * 120, startY: (egoBefore.homeY ?? egoBefore.y) + (Math.random() - 0.5) * 120 };
  };

  const filtered = getFilteredGraphData();
  createGraph({
    nodes: filtered.nodes.map((n) => ({
      ...n,
      ...startAt(n.id),
      fx: null,
      fy: null,
      vx: 0,
      vy: 0,
    })),
    links: filtered.links.map((l) => ({
      source: typeof l.source === "object" ? l.source.id : l.source,
      target: typeof l.target === "object" ? l.target.id : l.target,
      relation: l.relation,
      type: l.type,
      notes: l.notes,
      citations: l.citations,
      ...(l.type === "kin" && { path: l.path, steps: l.steps }),
    })),
  });

  // Re-bind focus after DOM rebuild (e.g. modal open → resize)
  if (focusedId) {
    lastFocusedNode = allNodes.find((n) => n.id === focusedId) || null;
    if (!lastFocusedNode) {
      // Focused character hidden by filters — clear pin, keep modal closed later
      lastFocusedNode = null;
    } else if (heldAt) {
      // Keep them under the pointer: the move to the middle starts from there
      const { k } = d3.zoomTransform(graphSvg.node());
      const next = d3.zoomIdentity.translate(heldAt[0] - k * lastFocusedNode.x, heldAt[1] - k * lastFocusedNode.y).scale(k);
      graphSvg.interrupt();
      graphSvg.call(graphZoom.transform, next);
    }
  }
  if (focusedLink) {
    lastFocusedLink =
      allLinks.find((l) => {
        const e = linkEnds(l);
        return (
          (e.sourceId === focusedLink.source &&
            e.targetId === focusedLink.target) ||
          (e.sourceId === focusedLink.target &&
            e.targetId === focusedLink.source)
        );
      }) || null;
  }
  restorePersistentEmphasis();
  syncFocusChip();
}

/**
 * Pedigree generations from family links only (no dates).
 * Parent → child increases generation; spouses & siblings share a band.
 * Top of the graph = oldest generation (ancestors), bottom = descendants.
 */
function assignGenerations(nodes, links) {
  const idSet = new Set(nodes.map((n) => n.id));
  const parentsOf = new Map();
  const spousesOf = new Map();
  const siblingsOf = new Map();

  function addUndirected(map, a, b) {
    if (!map.has(a)) map.set(a, []);
    if (!map.has(b)) map.set(b, []);
    map.get(a).push(b);
    map.get(b).push(a);
  }

  const rawParents = new Map();
  links.forEach((l) => {
    if (l.type !== "family") return;
    const sid = typeof l.source === "object" ? l.source.id : l.source;
    const tid = typeof l.target === "object" ? l.target.id : l.target;
    if (!idSet.has(sid) || !idSet.has(tid)) return;
    if (l.relation === "Parent") {
      if (!rawParents.has(tid)) rawParents.set(tid, []);
      rawParents.get(tid).push(sid);
    } else if (l.relation === "Spouse") {
      addUndirected(spousesOf, sid, tid);
    } else if (l.relation === "Sibling") {
      addUndirected(siblingsOf, sid, tid);
    }
  });

  const descendsFrom = (personId, ancestorId, seen = new Set()) => {
    if (!personId || !ancestorId || seen.has(personId)) return false;
    seen.add(personId);
    const parents = rawParents.get(personId) || [];
    for (const parentId of parents) {
      if (parentId === ancestorId || descendsFrom(parentId, ancestorId, seen)) {
        return true;
      }
    }
    return false;
  };

  rawParents.forEach((parents, childId) => {
    const kept = parents.filter((parentId) => !descendsFrom(parentId, childId));
    if (kept.length) parentsOf.set(childId, kept);
  });

  const parent = new Map();
  nodes.forEach((n) => parent.set(n.id, n.id));
  const find = (id) => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root);
    let cur = id;
    while (cur !== root) {
      const next = parent.get(cur);
      parent.set(cur, root);
      cur = next;
    }
    return root;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  const unionMap = (map) => {
    map.forEach((peers, id) => {
      peers.forEach((peer) => union(id, peer));
    });
  };
  unionMap(spousesOf);
  unionMap(siblingsOf);

  // Kinship ASSO are generation constraints, not spouse/sibling unions.
  // Unioning cousins would pull an uncle into his nephew's band.
  const kinship = [];
  links.forEach((l) => {
    if (l.type !== "association") return;
    const role = kinshipRole(l.relation);
    if (!role) return;
    const sid = typeof l.source === "object" ? l.source.id : l.source;
    const tid = typeof l.target === "object" ? l.target.id : l.target;
    if (!idSet.has(sid) || !idSet.has(tid) || sid === tid) return;
    kinship.push({ from: sid, to: tid, role });
  });

  const componentParents = new Map();
  const addComponentParent = (childId, parentId, delta) => {
    const childRoot = find(childId);
    const parentRoot = find(parentId);
    if (!childRoot || !parentRoot || parentRoot === childRoot) return;
    if (!componentParents.has(childRoot)) componentParents.set(childRoot, new Map());
    const prev = componentParents.get(childRoot).get(parentRoot) ?? 0;
    componentParents.get(childRoot).set(parentRoot, Math.max(prev, delta));
  };
  parentsOf.forEach((parents, childId) => {
    parents.forEach((parentId) => addComponentParent(childId, parentId, 1));
  });

  const componentDescendsFrom = (childRoot, ancestorRoot, seen = new Set()) => {
    if (!childRoot || !ancestorRoot || seen.has(childRoot)) return false;
    seen.add(childRoot);
    const parents = componentParents.get(childRoot);
    if (!parents) return false;
    for (const parentRoot of parents.keys()) {
      if (
        parentRoot === ancestorRoot ||
        componentDescendsFrom(parentRoot, ancestorRoot, seen)
      ) {
        return true;
      }
    }
    return false;
  };

  // Uncle / grandparent ASSO place blood relatives on distinct bands
  // even when the FAM parent link is missing. Skip edges that close a cycle.
  kinship.forEach(({ from, to, role }) => {
    if (role === "cousin") return;
    const holderOlder = role === "uncle" || role === "grandparent";
    const olderId = holderOlder ? from : to;
    const youngerId = holderOlder ? to : from;
    const delta = role === "grandparent" || role === "grandchild" ? 2 : 1;
    const olderRoot = find(olderId);
    const youngerRoot = find(youngerId);
    if (olderRoot === youngerRoot) return;
    if (componentDescendsFrom(olderRoot, youngerRoot)) return;
    addComponentParent(youngerId, olderId, delta);
  });

  const componentGen = new Map();
  const roots = new Set(nodes.map((n) => find(n.id)));
  roots.forEach((id) => componentGen.set(id, 0));
  let changed = true;
  let guard = 0;
  const maxIter = Math.max(8, roots.size + 2);
  const maxGen = Math.max(1, roots.size);
  while (changed && guard++ < maxIter) {
    changed = false;
    componentParents.forEach((parents, childRoot) => {
      const next = Math.max(
        ...[...parents.entries()].map(
          ([p, delta]) => (componentGen.get(p) ?? 0) + delta
        )
      );
      if (next > (componentGen.get(childRoot) ?? 0) && next <= maxGen) {
        componentGen.set(childRoot, next);
        changed = true;
      }
    });
  }

  // Counted from the oldest ancestors, a parent whose own parents are unknown is in the first
  // generation, however late their children come. Bring them just above their eldest child.
  const componentChildren = new Map();
  componentParents.forEach((parents, childRoot) => {
    parents.forEach((delta, parentRoot) => {
      if (!componentChildren.has(parentRoot)) componentChildren.set(parentRoot, []);
      componentChildren.get(parentRoot).push([childRoot, delta]);
    });
  });
  changed = true;
  guard = 0;
  while (changed && guard++ < maxIter) {
    changed = false;
    componentChildren.forEach((children, parentRoot) => {
      const latest = Math.min(...children.map(([child, delta]) => (componentGen.get(child) ?? 0) - delta));
      if (latest > (componentGen.get(parentRoot) ?? 0)) {
        componentGen.set(parentRoot, latest);
        changed = true;
      }
    });
  }

  nodes.forEach((n) => {
    n.generation = componentGen.get(find(n.id)) ?? 0;
  });
  return nodes;
}

/**
 * Generations and birth years must come from the full snapshot.
 * Chapter / volume filters drop parent links; recomputing on the
 * visible subset collapses everyone onto one band.
 */
function stampLayoutAnchors(nodes, links) {
  if (!nodes?.length) return nodes;
  inferBirthYears(nodes, links || []);
  assignGenerations(nodes, links || []);
  const knownBirths = nodes.some((n) => parseBirthYear(n.birth?.date) != null);
  if (!knownBirths) {
    nodes.forEach((n) => {
      n.birthYear = 1200 + (n.generation ?? 0) * 25;
      n.birthYearInferred = true;
    });
  }
  return nodes;
}

function layoutAnchorsReady(nodes) {
  return (
    Array.isArray(nodes) &&
    nodes.length > 0 &&
    nodes.every(
      (n) => Number.isFinite(n.generation) && Number.isFinite(n.birthYear)
    )
  );
}

/**
 * Connected components over blood edges (Parent/Spouse) so distinct
 * family trees can be laid out side-by-side without interleaving.
 */
function familyTreeComponents(nodes, links) {
  const ids = nodes.map((n) => n.id);
  const parent = new Map(ids.map((id) => [id, id]));
  const find = (a) => {
    let cur = a;
    while (parent.get(cur) !== cur) cur = parent.get(cur);
    let walk = a;
    while (walk !== cur) {
      const next = parent.get(walk);
      parent.set(walk, cur);
      walk = next;
    }
    return cur;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  const idSet = new Set(ids);
  links.forEach((l) => {
    const sid = typeof l.source === "object" ? l.source.id : l.source;
    const tid = typeof l.target === "object" ? l.target.id : l.target;
    if (!idSet.has(sid) || !idSet.has(tid)) return;
    if (l.type === "family") {
      // Parent / Spouse / Sibling — keep blood siblings in the same tree component
      // (e.g. Marigny brothers with a CHIL-only FAM and no parents on record).
      union(sid, tid);
      return;
    }
    if (l.type === "association" && kinshipRole(l.relation)) {
      union(sid, tid);
    }
  });
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const groups = new Map();
  ids.forEach((id) => {
    const r = find(id);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(byId.get(id));
  });
  return [...groups.values()];
}

/** Canvas text metrics matching label CSS (IBM Plex Sans / 12px + 9.5px). */
let _labelMeasureCtx = null;
function getLabelMeasureCtx() {
  if (_labelMeasureCtx) return _labelMeasureCtx;
  const canvas = document.createElement("canvas");
  _labelMeasureCtx = canvas.getContext("2d");
  return _labelMeasureCtx;
}

/** Full label pill width (name + secondary line + padding). */
function estimateNodeLabelWidth(node) {
  if (!node) return 48;
  if (!labelWidthCache) labelWidthCache = new Map();
  const key = String(node.id || "");
  const cached = labelWidthCache.get(key);
  if (cached != null) return cached;
  const ctx = getLabelMeasureCtx();
  if (!ctx) {
    return Math.max(96, 28 + Math.min(String(node?.name || "").length, 32) * 7.2);
  }
  const name = String(node?.name || "?");
  const secondary = shownBirthYear(node) || "99 ans";
  ctx.font = '650 12px "IBM Plex Sans", "Segoe UI", sans-serif';
  const nameW = ctx.measureText(name).width;
  ctx.font = '600 9.5px "IBM Plex Sans", "Segoe UI", sans-serif';
  const secW = ctx.measureText(secondary).width;
  const width = Math.ceil(Math.max(nameW, secW) + 18);
  labelWidthCache.set(key, width);
  return width;
}

function estimateNodeLabelHalfWidth(node) {
  return estimateNodeLabelWidth(node) / 2;
}

/** Air between adjacent label pills (layered layouts). */
const LABEL_PILL_GAP = 18;
/** Vertical band where two under-node labels can collide. */
const LABEL_PILL_BAND_H = 48;
/** Minimum gap between layered rows so under-node labels stay readable. */
const MIN_LAYER_ROW_GAP = 128;
/** Nearby layered rows still need horizontal label clearance. */
const LAYER_LABEL_BAND_H = 150;

/**
 * Push nodes apart in X so under-node label pills never overlap
 * when they share a similar vertical band. Prefers shifting right
 * so left anchors stay stable.
 */
function resolveLabelPillOverlaps(nodes, getY, bandH = LABEL_PILL_BAND_H) {
  if (!nodes?.length) return;
  const GAP = LABEL_PILL_GAP;
  // Max 4 passes — most layouts stabilize in 1-2; extra passes are wasted CPU.
  for (let iter = 0; iter < 4; iter++) {
    const sorted = [...nodes].sort(
      (a, b) => (a.targetX ?? a.x ?? 0) - (b.targetX ?? b.x ?? 0)
    );
    let moved = false;
    for (let i = 0; i < sorted.length; i++) {
      const a = sorted[i];
      const ax = a.targetX ?? a.x ?? 0;
      const ay = getY(a);
      const ha = estimateNodeLabelHalfWidth(a);
      for (let j = i + 1; j < sorted.length; j++) {
        const b = sorted[j];
        const bx = b.targetX ?? b.x ?? 0;
        const minDist = ha + estimateNodeLabelHalfWidth(b) + GAP;
        if (bx - ax > minDist + 240) break;
        if (Math.abs(getY(b) - ay) > bandH) continue;
        if (bx - ax >= minDist) continue;
        const push = minDist - (bx - ax);
        b.targetX = (b.targetX ?? b.x ?? 0) + push;
        b.x = b.targetX;
        moved = true;
        break;
      }
    }
    if (!moved) break;
  }
}

/**
 * MyHeritage-style layered genealogy placement:
 * family trees side-by-side, spouse units adjacent, children under parents.
 * Width grows with label sizes — never squeeze pills into the viewport.
 * Sets node.targetX (+ x). Returns content max X (right edge of labels).
 */
function layoutGenealogyPositions(nodes, links, marginLeft, _minLayoutWidth) {
  const comps = familyTreeComponents(nodes, links);
  const trees = comps.filter((c) => c.length > 1);
  const isolates = comps.filter((c) => c.length === 1).map((c) => c[0]);
  trees.sort((a, b) => {
    const size = b.length - a.length;
    if (size) return size;
    const na = String(a[0]?.name || "");
    const nb = String(b[0]?.name || "");
    return na.localeCompare(nb, "fr");
  });

  const treeGap = 220;
  let cursor = marginLeft + 36;

  trees.forEach((comp) => {
    layoutGenealogyComponent(comp, links, cursor);
    const right = Math.max(
      ...comp.map(
        (n) => (n.targetX ?? n.x ?? cursor) + estimateNodeLabelHalfWidth(n)
      ),
      cursor
    );
    cursor = right + treeGap;
  });

  // Loners (no blood ties in the snapshot) — spaced by their own label width
  if (isolates.length) {
    isolates.sort((a, b) =>
      String(a.name || "").localeCompare(String(b.name || ""), "fr")
    );
    let x = cursor + 40;
    isolates.forEach((n) => {
      const half = estimateNodeLabelHalfWidth(n);
      n.targetX = x + half;
      n.x = n.targetX;
      x = n.targetX + half + LABEL_PILL_GAP + 8;
    });
  }

  return nodes;
}

/**
 * Lay out one blood-connected family tree starting at originX.
 * Grows to the right as needed — no viewport width clamp.
 */
function layoutGenealogyComponent(nodes, links, originX) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const spouseOf = new Map();
  const parentsOf = new Map(); // child -> [parent ids]
  const childrenOf = new Map(); // parent -> [child ids]

  const add = (map, key, val) => {
    if (!map.has(key)) map.set(key, []);
    const arr = map.get(key);
    if (!arr.includes(val)) arr.push(val);
  };

  const siblingsOf = new Map();
  links.forEach((l) => {
    if (l.type !== "family") return;
    const sid = typeof l.source === "object" ? l.source.id : l.source;
    const tid = typeof l.target === "object" ? l.target.id : l.target;
    if (!byId.has(sid) || !byId.has(tid)) return;
    if (l.relation === "Spouse") {
      spouseOf.set(sid, tid);
      spouseOf.set(tid, sid);
    } else if (l.relation === "Parent") {
      add(parentsOf, tid, sid);
      add(childrenOf, sid, tid);
    } else if (l.relation === "Sibling") {
      add(siblingsOf, sid, tid);
      add(siblingsOf, tid, sid);
    }
  });

  const gens = [
    ...new Set(nodes.map((n) => n.generation ?? 0)),
  ].sort((a, b) => a - b);

  /** Build spouse-aware units per generation (pair or singleton). */
  function unitsForGen(g) {
    const members = nodes.filter((n) => (n.generation ?? 0) === g);
    const seen = new Set();
    const units = [];
    const sorted = [...members].sort((a, b) => {
      const ya = a.birthYear ?? 0;
      const yb = b.birthYear ?? 0;
      if (ya !== yb) return ya - yb;
      return String(a.name || "").localeCompare(String(b.name || ""), "fr");
    });
    sorted.forEach((n) => {
      if (seen.has(n.id)) return;
      const spId = spouseOf.get(n.id);
      const sp = spId ? byId.get(spId) : null;
      if (sp && (sp.generation ?? 0) === g && !seen.has(sp.id)) {
        // Husband / male left when sexes differ
        const left =
          n.sex === "M" && sp.sex !== "M"
            ? n
            : sp.sex === "M" && n.sex !== "M"
              ? sp
              : String(n.name || "").localeCompare(String(sp.name || ""), "fr") <=
                  0
                ? n
                : sp;
        const right = left === n ? sp : n;
        units.push({ ids: [left.id, right.id], nodes: [left, right] });
        seen.add(left.id);
        seen.add(right.id);
      } else {
        units.push({ ids: [n.id], nodes: [n] });
        seen.add(n.id);
      }
    });
    // Keep sibling units contiguous (CHIL-only FAMs have no parent barycenter)
    return clusterUnitsBySibling(units, siblingsOf);
  }

  /** Reorder generation units so sibling-linked units sit next to each other. */
  function clusterUnitsBySibling(units, sibMap) {
    if (units.length < 2) return units;
    const unitOfId = new Map();
    units.forEach((u, i) => u.ids.forEach((id) => unitOfId.set(id, i)));
    const parentIdx = units.map((_, i) => i);
    const findIdx = (i) => {
      let cur = i;
      while (parentIdx[cur] !== cur) cur = parentIdx[cur];
      let walk = i;
      while (walk !== cur) {
        const next = parentIdx[walk];
        parentIdx[walk] = cur;
        walk = next;
      }
      return cur;
    };
    const unionIdx = (a, b) => {
      const ra = findIdx(a);
      const rb = findIdx(b);
      if (ra !== rb) parentIdx[ra] = rb;
    };
    units.forEach((u, i) => {
      u.ids.forEach((id) => {
        (sibMap.get(id) || []).forEach((sid) => {
          if (unitOfId.has(sid)) unionIdx(i, unitOfId.get(sid));
        });
      });
    });
    const clusters = new Map();
    units.forEach((u, i) => {
      const r = findIdx(i);
      if (!clusters.has(r)) clusters.set(r, []);
      clusters.get(r).push(u);
    });
    const ordered = [];
    clusters.forEach((group) => {
      group.sort((a, b) =>
        String(a.nodes[0]?.name || "").localeCompare(
          String(b.nodes[0]?.name || ""),
          "fr"
        )
      );
      ordered.push(...group);
    });
    return ordered;
  }

  const unitsByGen = new Map();
  gens.forEach((g) => unitsByGen.set(g, unitsForGen(g)));

  const indexOf = new Map(); // nodeId -> unit index in its gen
  function reindex(g) {
    const units = unitsByGen.get(g) || [];
    units.forEach((u, i) => u.ids.forEach((id) => indexOf.set(id, i)));
  }
  gens.forEach(reindex);

  function unitBarycenter(unit, neighborIds) {
    const scores = [];
    unit.ids.forEach((id) => {
      (neighborIds(id) || []).forEach((nid) => {
        if (indexOf.has(nid)) scores.push(indexOf.get(nid));
      });
    });
    if (!scores.length) return null;
    return scores.reduce((a, b) => a + b, 0) / scores.length;
  }

  const nameKey = (unit) => String(unit.nodes[0]?.name || "");

  // Barycenter sweeps to untangle
  for (let iter = 0; iter < 12; iter++) {
    for (let gi = 1; gi < gens.length; gi++) {
      const g = gens[gi];
      const units = unitsByGen.get(g);
      units.forEach((u) => {
        u._score = unitBarycenter(u, (id) => parentsOf.get(id));
      });
      units.sort((a, b) => {
        const sa = a._score;
        const sb = b._score;
        if (sa == null && sb == null) return 0;
        if (sa == null) return 1;
        if (sb == null) return -1;
        return (
          sa - sb ||
          nameKey(a).localeCompare(nameKey(b), "fr")
        );
      });
      reindex(g);
    }
    for (let gi = gens.length - 2; gi >= 0; gi--) {
      const g = gens[gi];
      const units = unitsByGen.get(g);
      units.forEach((u) => {
        u._score = unitBarycenter(u, (id) => childrenOf.get(id));
      });
      units.sort((a, b) => {
        const sa = a._score;
        const sb = b._score;
        if (sa == null && sb == null) return 0;
        if (sa == null) return 1;
        if (sb == null) return -1;
        return (
          sa - sb ||
          nameKey(a).localeCompare(nameKey(b), "fr")
        );
      });
      reindex(g);
    }
  }

  const unitGap = LABEL_PILL_GAP;

  function measureUnit(unit) {
    if (unit.nodes.length === 2) {
      const h0 = estimateNodeLabelHalfWidth(unit.nodes[0]);
      const h1 = estimateNodeLabelHalfWidth(unit.nodes[1]);
      // Centers far enough that the two pills never touch
      unit._spouseGap = Math.max(h0 + h1 + LABEL_PILL_GAP, 100);
      // Footprint: left pill edge → right pill edge
      unit._w = unit._spouseGap + h0 + h1;
    } else {
      const h = estimateNodeLabelHalfWidth(unit.nodes[0]);
      unit._spouseGap = 0;
      unit._w = h * 2;
    }
  }

  function assignUnitCenters(unit) {
    const cx = unit._cx;
    if (unit.nodes.length === 2) {
      unit.nodes[0].targetX = cx - unit._spouseGap / 2;
      unit.nodes[1].targetX = cx + unit._spouseGap / 2;
    } else {
      unit.nodes[0].targetX = cx;
    }
    unit.nodes.forEach((n) => {
      n.x = n.targetX;
    });
  }

  /** Prefer the member with the largest sibship so in-laws don't yank the block. */
  function primaryBloodChildId(unit, genMembers) {
    let bestId = null;
    let bestScore = -1;
    unit.ids.forEach((id) => {
      const parents = parentsOf.get(id) || [];
      if (!parents.length) return;
      const key = [...parents].sort().join("+");
      let score = 0;
      genMembers.forEach((n) => {
        if (unit.ids.includes(n.id)) return;
        const pp = parentsOf.get(n.id) || [];
        if (pp.length && [...pp].sort().join("+") === key) score += 1;
      });
      score += parents.length * 0.1;
      if (score > bestScore) {
        bestScore = score;
        bestId = id;
      }
    });
    return bestId;
  }

  function parentCoupleKey(unit, genMembers) {
    const primary = primaryBloodChildId(unit, genMembers);
    const parentIds = primary
      ? parentsOf.get(primary) || []
      : [...new Set(unit.ids.flatMap((id) => parentsOf.get(id) || []))];
    if (!parentIds.length) {
      return `solo:${unit.ids.slice().sort().join("-")}`;
    }
    return [...parentIds].sort().join("+");
  }

  function parentAnchorX(unit, genMembers) {
    const primary = primaryBloodChildId(unit, genMembers);
    const ids = primary ? [primary] : unit.ids;
    const refs = [];
    ids.forEach((id) => {
      (parentsOf.get(id) || []).forEach((p) => {
        const pn = byId.get(p);
        if (pn?.targetX != null) refs.push(pn.targetX);
      });
    });
    if (!refs.length) return null;
    return refs.reduce((a, b) => a + b, 0) / refs.length;
  }

  /**
   * Pack a generation: keep each sibship (same parents) as one contiguous
   * block centered under the parents. Never compress below label widths.
   */
  function placeRow(units, preferParentAnchor) {
    units.forEach(measureUnit);
    const genMembers = units.flatMap((u) => u.nodes);

    const groupMap = new Map();
    units.forEach((unit) => {
      const key = parentCoupleKey(unit, genMembers);
      if (!groupMap.has(key)) groupMap.set(key, []);
      groupMap.get(key).push(unit);
    });

    const groups = [...groupMap.entries()].map(([key, members]) => {
      members.sort(
        (a, b) =>
          (a.nodes[0].birthYear ?? 0) - (b.nodes[0].birthYear ?? 0) ||
          nameKey(a).localeCompare(nameKey(b), "fr")
      );
      const anchors = members
        .map((m) => parentAnchorX(m, genMembers))
        .filter((x) => x != null);
      const desired =
        anchors.length > 0
          ? anchors.reduce((a, b) => a + b, 0) / anchors.length
          : null;
      const width =
        members.reduce((a, u) => a + u._w, 0) +
        unitGap * Math.max(0, members.length - 1);
      return { key, members, desired, width };
    });

    if (!preferParentAnchor || groups.every((g) => g.desired == null)) {
      let cursor = originX + 24;
      groups.forEach((group) => {
        group.cx = cursor + group.width / 2;
        cursor += group.width + unitGap;
      });
    } else {
      groups.forEach((group) => {
        group.cx =
          group.desired != null ? group.desired : originX + group.width / 2;
      });
      groups.sort(
        (a, b) =>
          (a.desired ?? 0) - (b.desired ?? 0) ||
          nameKey(a.members[0]).localeCompare(nameKey(b.members[0]), "fr")
      );

      // Push right only — never squeeze groups back together
      for (let i = 1; i < groups.length; i++) {
        const prev = groups[i - 1];
        const minCx =
          prev.cx + prev.width / 2 + unitGap + groups[i].width / 2;
        if (groups[i].cx < minCx) groups[i].cx = minCx;
      }

      // Keep the row starting near the tree origin (shift as a block if needed)
      if (groups.length) {
        const left = groups[0].cx - groups[0].width / 2;
        if (left < originX + 12) {
          const shift = originX + 12 - left;
          groups.forEach((g) => (g.cx += shift));
        }
      }
    }

    // Expand each group’s members left→right around group.cx
    groups.forEach((group) => {
      let x0 = group.cx - group.width / 2;
      group.members.forEach((unit) => {
        unit._cx = x0 + unit._w / 2;
        x0 += unit._w + unitGap;
        assignUnitCenters(unit);
      });
    });

    // Rewrite unitsByGen order for this gen (left → right)
    const ordered = [];
    groups
      .slice()
      .sort((a, b) => a.cx - b.cx)
      .forEach((g) => ordered.push(...g.members));
    return ordered;
  }

  gens.forEach((g, gi) => {
    const ordered = placeRow(unitsByGen.get(g) || [], gi > 0);
    unitsByGen.set(g, ordered);
    reindex(g);
  });

  // Light parent-centering pass without breaking sibship blocks
  for (let iter = 0; iter < 2; iter++) {
    gens.forEach((g, gi) => {
      if (gi === 0) return;
      const ordered = placeRow(unitsByGen.get(g) || [], true);
      unitsByGen.set(g, ordered);
      reindex(g);
    });
  }

  // Separate pills on the same generation row inside this tree
  resolveLabelPillOverlaps(nodes, (n) => (n.generation ?? 0) * 1000);

  return nodes;
}

// Create tooltip for links
const linkTooltip = d3
  .select("body")
  .append("div")
  .attr("class", "link-tooltip")
  .style("position", "absolute")
  .style("padding", "10px")
  .style("pointer-events", "none")
  .style("display", "none")
  .style("z-index", "50");

function parseGedcom(data) {
  const lines = data.split("\n");
  const individuals = {};
  const families = {};
  const notes = {};

  let currentIndividual = null;
  let currentFamily = null;
  let currentNote = null;
  let currentPair = null;
  let currentField = null;
  let currentContext = null;
  let currentEvent = null;
  const pairLabels = [];

  function formatName(name) {
    return String(name || "")
      .replace(/\//g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function addNickname(indi, raw) {
    const v = String(raw || "")
      .replace(/^["'«]+|["'»]+$/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!v || !indi) return;
    if (!Array.isArray(indi.nicknames)) indi.nicknames = [];
    const key = v.toLowerCase();
    if (indi.nicknames.some((n) => n.toLowerCase() === key)) return;
    if (String(indi.name || "").toLowerCase() === key) return;
    indi.nicknames.push(v);
    indi.nickname = indi.nicknames.join(" · ");
  }

  lines.forEach((line) => {
    const parts = line.trim().split(" ");
    const level = parts[0];
    const tag = parts[1];
    const value = parts.slice(2).join(" ");

    if (level === "0") {
      currentField = null;
      currentContext = null;
      currentEvent = null;

      if (tag.startsWith("@I")) {
        currentIndividual = {
          id: tag,
          name: "",
          nickname: null,
          nicknames: [],
          sex: null,
          birth: null,
          death: null,
          occupation: null,
          notes: [],
          quotes: [],
          firstMentions: [],
          events: [],
          associations: [],
          familiesAsChild: [],
          familiesAsSpouse: [],
        };
        individuals[tag] = currentIndividual;
        currentFamily = null;
        currentNote = null;
      } else if (tag.startsWith("@F")) {
        currentFamily = {
          id: tag,
          husband: null,
          wife: null,
          children: [],
          notes: [],
          citations: [],
        };
        families[tag] = currentFamily;
        currentIndividual = null;
        currentNote = null;
      } else if (tag.startsWith("@N")) {
        currentNote = { id: tag, text: [] };
        notes[tag] = currentNote;
        currentField = currentNote.text;
        currentIndividual = null;
        currentFamily = null;
        currentPair = null;
      } else if (tag.startsWith("@P") || value === "_PAIR") {
        currentPair = { a: null, b: null, label: "" };
        pairLabels.push(currentPair);
        currentIndividual = null;
        currentFamily = null;
        currentNote = null;
      }
    } else {
      if (tag === "CONC" && currentField) {
        currentField[currentField.length - 1] += value;
      } else if (tag === "CONT" && currentField) {
        currentField.push(value);
      } else if (currentIndividual) {
        if (level === "1") {
          currentEvent = null;
          currentContext = null;

          switch (tag) {
            case "NAME": {
              const formatted = formatName(value);
              if (!currentIndividual.name) {
                currentIndividual.name = formatted;
              } else {
                addNickname(currentIndividual, formatted);
              }
              currentContext = "name";
              currentField = null;
              break;
            }
            case "NOTE":
              currentIndividual.notes.push(value);
              currentContext = "note";
              currentField = currentIndividual.notes;
              break;
            case "QUOT":
              currentIndividual._currentQuote = {
                text: value,
                type: null,
              };
              currentIndividual.quotes.push(currentIndividual._currentQuote);
              currentContext = "quote";
              currentField = null;
              break;
            case "ASSO":
              currentIndividual.associations.push({
                person: value,
                relation: null,
                notes: [],
                citations: [],
              });
              currentContext = "association";
              break;
            case "EVEN":
              currentEvent = {
                value: value,
                type: null,
                date: null,
                place: null,
                notes: [],
              };
              currentIndividual.events.push(currentEvent);
              currentContext = "event";
              break;
            case "SEX":
              currentIndividual.sex = value;
              break;
            case "BIRT":
              currentIndividual.birth = { date: null, place: null };
              currentEvent = currentIndividual.birth;
              currentContext = "birth";
              break;
            case "DEAT":
              currentIndividual.death = {
                date: null,
                place: null,
                status: true,
              };
              currentEvent = currentIndividual.death;
              currentContext = "death";
              break;
            case "OCCU":
              currentIndividual.occupation = value;
              break;
            case "FAMC":
              currentIndividual.familiesAsChild.push(value);
              break;
            case "FAMS":
              currentIndividual.familiesAsSpouse.push(value);
              break;
          }
        } else if (level === "2") {
          switch (currentContext) {
            case "name":
              if (tag === "NICK" || tag === "_AKA" || tag === "AKA") {
                addNickname(currentIndividual, value);
              }
              if (tag === "EMAIL") currentIndividual.email = value;
              break;

            case "quote":
              if (currentIndividual._currentQuote) {
                if (tag === "TYPE") {
                  currentIndividual._currentQuote.type = value;
                } else if (tag === "CONC") {
                  currentIndividual._currentQuote.text += value;
                } else if (tag === "CONT") {
                  currentIndividual._currentQuote.text += " " + value;
                }
              }
              break;

            case "note":
              currentField.push(value);
              break;

            case "association":
              const assoc = currentIndividual.associations.at(-1);
              if (assoc) {
                if (tag === "RELA") assoc.relation = value;
                if (tag === "_LABL") assoc.label = value;
                if (tag === "FROM") assoc.from = value;
                if (tag === "TO") assoc.to = value;
                if (tag === "NOTE") assoc.notes.push(value);
                if (tag === "QUOT") {
                  assoc.citations.push(value);
                  currentField = assoc.citations;
                }
              }
              break;

            case "event":
            case "birth":
            case "death":
              if (currentEvent) {
                if (tag === "DATE")
                  currentEvent.date =
                    value.toLowerCase() === "unknown" ? null : value;
                if (tag === "PLAC")
                  currentEvent.place =
                    value.toLowerCase() === "unknown" ? null : value;
                if (tag === "TYPE") currentEvent.type = value;
                if (tag === "NOTE") {
                  if (!currentEvent.notes) currentEvent.notes = [];
                  currentEvent.notes.push(value);
                  currentField = currentEvent.notes;
                }
                if (tag === "QUOT") {
                  if (!currentEvent.citations) currentEvent.citations = [];
                  currentEvent.citations.push(value);
                  currentField = currentEvent.citations;
                }
              }
              break;
          }
        } else if (level === "3" && currentContext === "association") {
          const assoc = currentIndividual.associations.at(-1);
          if (assoc?.citations?.length) {
            if (tag === "CONC") {
              assoc.citations[assoc.citations.length - 1] += value;
            } else if (tag === "CONT") {
              assoc.citations[assoc.citations.length - 1] += " " + value;
            }
          }
        }
      } else if (currentFamily && level === "1") {
        if (!currentFamily.notes) currentFamily.notes = [];
        if (!currentFamily.citations) currentFamily.citations = [];
        if (!currentFamily.childMeta) currentFamily.childMeta = {};
        switch (tag) {
          case "HUSB":
            currentFamily.husband = value;
            currentContext = "family";
            currentField = null;
            break;
          case "WIFE":
            currentFamily.wife = value;
            currentContext = "family";
            currentField = null;
            break;
          case "CHIL":
            currentFamily.children.push(value);
            if (!currentFamily.childMeta[value]) {
              currentFamily.childMeta[value] = { notes: [], citations: [] };
            }
            currentContext = "family-child";
            currentFamily._currentChild = value;
            currentField = null;
            break;
          case "NOTE":
            currentFamily.notes.push(value);
            currentContext = "family-note";
            currentField = currentFamily.notes;
            break;
          case "QUOT":
            currentFamily.citations.push(value);
            currentContext = "family-quote";
            currentField = currentFamily.citations;
            break;
        }
      } else if (currentFamily && level === "2" && currentContext === "family-child") {
        const childId = currentFamily._currentChild;
        const meta = childId ? currentFamily.childMeta?.[childId] : null;
        if (meta) {
          if (tag === "NOTE") {
            meta.notes.push(value);
            currentField = meta.notes;
          } else if (tag === "QUOT") {
            meta.citations.push(value);
            currentField = meta.citations;
          } else if (tag === "CONC" && currentField?.length) {
            currentField[currentField.length - 1] += value;
          } else if (tag === "CONT" && currentField?.length) {
            currentField[currentField.length - 1] += " " + value;
          }
        }
      } else if (
        currentFamily &&
        level === "2" &&
        (currentContext === "family-note" || currentContext === "family-quote")
      ) {
        if (tag === "CONC" && currentField?.length) {
          currentField[currentField.length - 1] += value;
        } else if (tag === "CONT" && currentField) {
          currentField.push(value);
        }
      } else if (currentNote && level === "1" && tag === "NOTE") {
        currentNote.text.push(value);
      } else if (currentPair && level === "1") {
        if (tag === "FROM") currentPair.a = value;
        else if (tag === "TO") currentPair.b = value;
        else if (tag === "LABL" || tag === "_LABL") currentPair.label = value;
        else if (tag === "BETW" || tag === "_BETWEEN") currentPair.between = value;
      }
    }
  });

  // Résolution des références de notes
  Object.values(individuals).forEach((individual) => {
    individual.notes = individual.notes.map((noteId) =>
      notes[noteId] ? notes[noteId].text.join("\n") : noteId
    );
  });

  // Normalise quotes + extrait les « premières mentions » (preuve d'apparition)
  const isFirstMentionType = (type) =>
    /premi[eè]re\s+mention|first\s+mention|primera\s+menci[oó]n/i.test(
      String(type || "")
    );
  const stripOuterQuotes = (s) =>
    String(s || "")
      .trim()
      .replace(/^["«»']+|["«»']+$/g, "")
      .trim();
  const pushUnique = (arr, value) => {
    const v = stripOuterQuotes(value);
    if (!v) return;
    if (!arr.includes(v)) arr.push(v);
  };

  Object.values(individuals).forEach((individual) => {
    const dialogueQuotes = [];
    const firstMentions = [];

    (individual.quotes || []).forEach((q) => {
      if (typeof q === "string") {
        pushUnique(dialogueQuotes, q);
        return;
      }
      const text = q?.text || "";
      if (isFirstMentionType(q?.type)) pushUnique(firstMentions, text);
      else pushUnique(dialogueQuotes, text);
    });

    (individual.events || []).forEach((e) => {
      if (!isFirstMentionType(e.type)) return;
      (e.notes || []).forEach((n) => pushUnique(firstMentions, n));
      (e.citations || []).forEach((c) => pushUnique(firstMentions, c));
    });

    individual.quotes = dialogueQuotes;
    individual.firstMentions = firstMentions;
    delete individual._currentQuote;
  });

  const nodes = Object.values(individuals);
  const links = [];

  // Associations
  nodes.forEach((node) => {
    node.associations.forEach((assoc) => {
      links.push({
        source: node.id,
        target: assoc.person,
        relation: assoc.relation,
        from: assoc.from,
        to: assoc.to,
        label: assoc.label || "",
        type: "association",
        notes: assoc.notes || [],
        citations: assoc.citations || [],
      });
    });
  });

  // Familles
  // FAM-level QUOT proves the couple / household in the text → Spouse only.
  // Per-child 2 QUOT/NOTE under 1 CHIL → Parent links for that child only.
  // Sibling edges stay clean (no recycled marriage quotes).
  Object.values(families).forEach((fam) => {
    const { husband, wife, children } = fam;
    const famNotes = fam.notes || [];
    const famCitations = fam.citations || [];
    const childMeta = fam.childMeta || {};

    // Couple
    if (husband && wife) {
      links.push({
        source: husband,
        target: wife,
        relation: "Spouse",
        type: "family",
        notes: famNotes,
        citations: famCitations,
      });
    }

    // Parents → Enfants
    children.forEach((child) => {
      const meta = childMeta[child] || {};
      const childNotes = meta.notes || [];
      const childCitations = meta.citations || [];
      if (husband) {
        links.push({
          source: husband,
          target: child,
          relation: "Parent",
          type: "family",
          notes: childNotes,
          citations: childCitations,
        });
      }
      if (wife) {
        links.push({
          source: wife,
          target: child,
          relation: "Parent",
          type: "family",
          notes: childNotes,
          citations: childCitations,
        });
      }
    });

    // Frères et sœurs
    for (let i = 0; i < children.length; i++) {
      for (let j = i + 1; j < children.length; j++) {
        links.push({
          source: children[i],
          target: children[j],
          relation: "Sibling",
          type: "family",
          notes: [],
          citations: [],
        });
      }
    }
  });

  const bareGedId = (id) => String(id || "").replace(/@/g, "");
  pairLabels.forEach((pair) => {
    if (!pair?.label || !pair.a || !pair.b) return;
    const key = [bareGedId(pair.a), bareGedId(pair.b)].sort().join("|");
      links.forEach((link) => {
        const ends = [bareGedId(link.source), bareGedId(link.target)].sort().join("|");
        if (ends === key) {
          link.pairLabel = pair.label;
          link.between = pair.between;
        }
      });
  });

  return { nodes, links, pairLabels };
}

function getGraphSize() {
  const el = document.getElementById("graphContainer");
  if (el) {
    const rect = el.getBoundingClientRect();
    return {
      width: Math.max(rect.width || 0, 320),
      height: Math.max(rect.height || 0, 320),
    };
  }
  return { width: window.innerWidth, height: window.innerHeight };
}

function graphCaptionY() {
  const host = document.getElementById("graphContainer");
  const hostTop = host ? host.getBoundingClientRect().top : 0;
  let bottom = 8;
  const consider = (el) => {
    if (!el || el.classList.contains("is-hidden")) return;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return;
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return;
    if (rect.bottom <= hostTop || rect.top >= hostTop + 120) return;
    bottom = Math.max(bottom, rect.bottom - hostTop);
  };
  consider(document.getElementById("sidebarToggle"));
  return Math.max(22, Math.round(bottom + 16));
}

let chapterLinkShown = null;
let chapterLinkFaint = null;

function chapterLinkLabelVisible(link) {
  const pairLinks = link?._chapterPairLinks || [link];
  return pairLinks.some((item) => {
    if (!isLinkInDepth(item)) return false;
    if (typeof chapterLinkShown === "function" && !chapterLinkShown(item)) return false;
    return true;
  });
}

function syncChapterLinkLabelVisibility() {
  d3.selectAll("g.chapter-link-label").each(function (d) {
    const isVisible = chapterLinkLabelVisible(d);
    const isFaint = !isVisible && Boolean(chapterLinkFaint?.(drawnLink(d)));
    d3.select(this).style("opacity", isVisible ? 1 : isFaint ? 0.4 : 0).style("pointer-events", isVisible || isFaint ? "all" : "none");
  });
}

/**
 * Where a relation label sits on its line right now. Placement is solved once
 * per graph (or per focus) as "how far along + offset", so moving nodes only
 * needs one path sample per label.
 */
function chapterLinkLabelTransform(label, path) {
  const home = label._chapterLabelPlace || { along: 0.5, dx: 0, dy: 0, scale: 1 };
  const focus = label._focusLabelPlace;
  const t = focus ? focusFanProgress : 0;
  const mix = (key) => home[key] + ((focus ? focus[key] : 0) - home[key]) * t;
  let point = null;
  try {
    const len = path?.getTotalLength() || 0;
    if (len > 0) point = path.getPointAtLength(len * mix("along"));
  } catch (_) {
    /* path not rendered yet */
  }
  if (!point) return null;
  return `translate(${point.x + mix("dx")},${point.y + mix("dy")}) scale(${mix("scale")})`;
}

function chapterBoxesOverlap(a, b, pad) {
  const gap = pad || 0;
  return !(
    a.right + gap < b.left ||
    a.left - gap > b.right ||
    a.bottom + gap < b.top ||
    a.top - gap > b.bottom
  );
}

function chapterNodeObstacle(node) {
  const half = estimateNodeLabelHalfWidth(node);
  return {
    left: (node.x ?? 0) - half - 2,
    right: (node.x ?? 0) + half + 2,
    top: (node.y ?? 0) - 16,
    bottom: (node.y ?? 0) + 54,
  };
}

function chapterLabelBox(point, width, height) {
  return {
    left: point.x - width / 2,
    right: point.x + width / 2,
    top: point.y - height / 2,
    bottom: point.y + height / 2,
  };
}

function chapterStraightLinkSample(link, linkEndNode, along) {
  const src = linkEndNode(link.source);
  const tgt = linkEndNode(link.target);
  if (!src || !tgt || src.x == null || tgt.x == null) return null;
  const dx = tgt.x - src.x;
  const dy = tgt.y - src.y;
  return {
    x: src.x + dx * along,
    y: src.y + dy * along,
    tx: dx,
    ty: dy,
    len: Math.hypot(dx, dy) || 1,
  };
}

// Keep each relation label on its drawn curve, then slide it only as far as
// needed to clear nearby names and other labels, without leaving its line. Costly: once per graph build,
// never while nodes move (see chapterLinkLabelTransform).
function placeChapterLinkLabels(labelSelection, nodes, linkEndNode, sampleLink, linkSamplers) {
  if (!labelSelection) return;
  const obstacles = (nodes || []).map(chapterNodeObstacle);
  const foreignPaths = (linkSamplers || []).map((entry) => {
    const points = [];
    for (let step = 1; step <= 16; step += 1) {
      const sample = entry.sample(step / 17);
      if (sample) points.push(sample);
    }
    return { link: entry.link, points };
  });
  const nearForeignLink = (point, ownLink) => {
    let best = Infinity;
    foreignPaths.forEach((path) => {
      if (path.link === ownLink) return;
      path.points.forEach((sample) => {
        const dist = Math.hypot(point.x - sample.x, point.y - sample.y);
        if (dist < best) best = dist;
      });
    });
    return best;
  };
  const placed = [];
  const items = [];
  const sampleAt = (link, along) =>
    (typeof sampleLink === "function" && sampleLink(link, along)) ||
    chapterStraightLinkSample(link, linkEndNode, along);
  labelSelection.each(function (link) {
    const text = d3.select(this).select("text.chapter-link-label-text").node();
    let width = 72;
    let height = 16;
    try {
      const box = text?.getBBox?.();
      if (box && box.width > 0) {
        width = box.width + 10;
        height = box.height + 6;
      }
    } catch (_) {
      /* getBBox can fail before the graph is painted */
    }
    const mid = sampleAt(link._chapterPathLink || link, link._chapterAlong ?? 0.5);
    link._chapterLabelSize = { width, height };
    items.push({ link, width, height, length: mid?.len || 0 });
  });
  items.sort((a, b) => a.length - b.length || a.width - b.width);
  items.forEach((item) => {
    const pathLink = item.link._chapterPathLink || item.link;
    const preferred = item.link._chapterAlong;
    const mid = sampleAt(pathLink, preferred ?? 0.5);
    if (!mid) {
      item.link._chapterLabelPlace = null;
      return;
    }
    // Long curves meet in the middle of the chapter grid. Prefer a point
    // nearer one person, still sitting on that curve.
    const anchors =
      preferred != null
        ? [preferred, Math.max(0.12, preferred - 0.06), Math.min(0.88, preferred + 0.06)]
        : [0.5, 0.42, 0.58, 0.34, 0.66, 0.27, 0.73, 0.2, 0.8];
    const candidates = [];
    anchors.forEach((along, alongIndex) => {
      const sample = sampleAt(pathLink, along);
      if (!sample) return;
      const tangent = Math.hypot(sample.tx, sample.ty) || 1;
      const nx = -sample.ty / tangent;
      const ny = sample.tx / tangent;
      const offsets = item.link._chapterPreferAbove
        ? [14, 18, 0]
        : [0, 12, -12]; // always touching its own line, or it reads as the text of another
      const above = ny <= 0 ? 1 : -1;
      offsets.forEach((offset) => {
        const point = item.link._chapterPreferAbove
          ? {
              x: sample.x + nx * above * Math.abs(offset),
              y: sample.y + ny * above * Math.abs(offset),
            }
          : { x: sample.x + nx * offset, y: sample.y + ny * offset };
        candidates.push({
          x: point.x,
          y: point.y,
          along,
          dx: point.x - sample.x,
          dy: point.y - sample.y,
          alongIndex,
          offset: Math.abs(offset),
        });
      });
    });
    const overlapArea = (a, b) => {
      const gap = 5;
      const width = Math.min(a.right, b.right) - Math.max(a.left, b.left) + gap;
      const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) + gap;
      return width > gap && height > gap ? width * height : 0;
    };
    let chosen = candidates[0] || { x: mid.x, y: mid.y, along: 0.5, dx: 0, dy: 0 };
    let bestScore = Infinity;
    candidates.forEach((candidate) => {
      const box = chapterLabelBox(candidate, item.width, item.height);
      let score = candidate.alongIndex * 0.08 + candidate.offset * 0.28;
      obstacles.forEach((obstacle) => {
        score += overlapArea(box, obstacle) * 8;
      });
      placed.forEach((other) => {
        score += overlapArea(box, other) * 14;
      });
      const foreign = nearForeignLink(candidate, pathLink);
      if (foreign < 46) score += (46 - foreign) * 3;
      const ends = linkEnds(pathLink);
      (nodes || []).forEach((node) => {
        const id = barePersonId(node.id);
        if (id === barePersonId(ends.sourceId) || id === barePersonId(ends.targetId)) return;
        const half = estimateNodeLabelHalfWidth(node);
        if (Math.abs(candidate.x - (node.x ?? 0)) < half + 8 && candidate.y > (node.y ?? 0) - 8 && candidate.y < (node.y ?? 0) + 110) {
          score += 90;
        }
      });
      if (score < bestScore) {
        bestScore = score;
        chosen = candidate;
      }
    });
    item.link._chapterLabelPlace = {
      along: chosen.along,
      dx: chosen.dx,
      dy: chosen.dy,
      scale: 1,
    };
    placed.push(chapterLabelBox(chosen, item.width, item.height));
  });
}

function barePersonId(id) {
  return String(id || "").replace(/@/g, "");
}

function layeredSameBand(sy, ty) {
  return Math.abs((sy ?? 0) - (ty ?? 0)) <= 20;
}

/** Spouse bar stays on the row in genealogy; staggered chrono rows connect both people. */
function layeredSpousePath(sx, sy, tx, ty) {
  if (layeredSameBand(sy, ty)) {
    const y = (sy + ty) / 2;
    return `M${sx},${sy}L${sx},${y}L${tx},${y}L${tx},${ty}`;
  }
  const dx = Math.abs(sx - tx);
  const dy = Math.abs(sy - ty);
  if (dx < 48 || dx < dy * 0.28) return `M${sx},${sy}L${tx},${ty}`;
  const midY = (sy + ty) / 2;
  return `M${sx},${sy}L${sx},${midY}L${tx},${midY}L${tx},${ty}`;
}

function siblingComponentNodes(seed, nodes, links) {
  const byBare = new Map((nodes || []).map((node) => [barePersonId(node.id), node]));
  const adj = new Map();
  (links || []).forEach((link) => {
    if (link?.type !== "family" || link.relation !== "Sibling") return;
    const sourceId = barePersonId(typeof link.source === "object" ? link.source.id : link.source);
    const targetId = barePersonId(typeof link.target === "object" ? link.target.id : link.target);
    if (!adj.has(sourceId)) adj.set(sourceId, []);
    if (!adj.has(targetId)) adj.set(targetId, []);
    adj.get(sourceId).push(targetId);
    adj.get(targetId).push(sourceId);
  });
  const start = barePersonId(seed?.id);
  const seen = new Set(start ? [start] : []);
  const queue = start ? [start] : [];
  while (queue.length) {
    const id = queue.shift();
    (adj.get(id) || []).forEach((next) => {
      if (seen.has(next)) return;
      seen.add(next);
      queue.push(next);
    });
  }
  return [...seen].map((id) => byBare.get(id)).filter((node) => node && node.x != null && node.y != null);
}

/** Sibling arch on a shared row; staggered chrono siblings join a side rail instead of crossing chords. */
function layeredSiblingPath(src, tgt, nodes, links) {
  const sx = src.x;
  const sy = src.y;
  const tx = tgt.x;
  const ty = tgt.y;
  if (layeredSameBand(sy, ty)) {
    const midY = Math.min(sy, ty) - 18;
    return `M${sx},${sy}C${sx},${midY} ${tx},${midY} ${tx},${ty}`;
  }
  const group = siblingComponentNodes(src, nodes, links);
  const members = group.length ? group : [src, tgt];
  const railX =
    Math.min(...members.map((node) => node.x - estimateNodeLabelHalfWidth(node))) - 36;
  return `M${sx},${sy}L${railX},${sy}L${railX},${ty}L${tx},${ty}`;
}

function chapterLinkPath(src, tgt, nodes, lane, bendScale = 1) {
  const sx = src.x;
  const sy = src.y;
  const tx = tgt.x;
  const ty = tgt.y;
  const dx = tx - sx;
  const dy = ty - sy;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  let bend = 0;
  (nodes || []).forEach((node) => {
    if (!node || node === src || node === tgt || node.x == null || node.y == null) return;
    const along = ((node.x - sx) * dx + (node.y - sy) * dy) / (len * len);
    if (along <= 0.08 || along >= 0.92) return;
    const px = sx + dx * along;
    const py = sy + dy * along;
    const dist = Math.hypot(node.x - px, node.y - py);
    const clearance = 62;
    if (dist >= clearance) return;
    const cross = dx * (node.y - sy) - dy * (node.x - sx);
    const side = cross >= 0 ? -1 : 1;
    const need = side * (clearance - dist + 36);
    if (Math.abs(need) > Math.abs(bend)) bend = need;
  });
  const laneShift = (Number(lane) || 0) * 11;
  const canonFlip = barePersonId(src.id) > barePersonId(tgt.id);
  const canonDx = canonFlip ? sx - tx : tx - sx;
  const canonDy = canonFlip ? sy - ty : ty - sy;
  const canonLen = Math.hypot(canonDx, canonDy) || 1;
  const laneNx = -canonDy / canonLen;
  const laneNy = canonDx / canonLen;
  bend *= bendScale;
  const cx = (sx + tx) / 2 + nx * bend + laneNx * laneShift;
  const cy = (sy + ty) / 2 + ny * bend + laneNy * laneShift;
  return `M${sx},${sy}Q${cx},${cy} ${tx},${ty}`;
}

function foldChapterRole(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
}

function titleChapterRole(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  return text.charAt(0).toLocaleUpperCase("fr") + text.slice(1);
}

function splitChapterRolePair(text) {
  const parts = String(text || "")
    .split(/\s+et\s+/i)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length !== 2) return null;
  if (parts.some((part) => part.length > 28 || part.split(/\s+/).length > 3)) return null;
  if (foldChapterRole(parts[0]) === foldChapterRole(parts[1])) return null;
  return parts;
}

function chapterNodeRoleText(node) {
  return foldChapterRole([node?.occupation, node?.role, node?.name].filter(Boolean).join(" "));
}

function chapterRolesDiffer(a, b) {
  const left = foldChapterRole(a);
  const right = foldChapterRole(b);
  if (!left || !right || left === right) return false;
  if (left === `${right}e` || right === `${left}e`) return false;
  if (left === `${right}s` || right === `${left}s`) return false;
  return true;
}

function directedChapterRoles(pairLinks, nodes) {
  const kin = (pairLinks || []).find((link) => link?.type === "kin");
  const terms = kin && kinTermsOf(kin);
  const assoc = (pairLinks || [])
    .filter((link) => link && link.type !== "family" && link.type !== "kin")
    .map((link) => withoutProvenKin(link, terms))
    .filter(Boolean);
  if (!assoc.length) return null;
  const nodeFor = (id, end) => {
    if (end && typeof end === "object" && end.name) return end;
    return (nodes || []).find((node) => barePersonId(node.id) === barePersonId(id)) || null;
  };
  const first = assoc[0];
  const firstEnds = linkEnds(first);
  const opposite = assoc.find((link) => {
    const ends = linkEnds(link);
    return barePersonId(ends.sourceId) === barePersonId(firstEnds.targetId);
  });
  if (
    opposite &&
    first.relation &&
    opposite.relation &&
    chapterRolesDiffer(first.relation, opposite.relation) &&
    !splitChapterRolePair(first.relation) &&
    !splitChapterRolePair(opposite.relation)
  ) {
    return {
      fromId: barePersonId(firstEnds.sourceId),
      fromRole: titleChapterRole(first.relation),
      toId: barePersonId(firstEnds.targetId),
      toRole: titleChapterRole(opposite.relation),
    };
  }
  const storedReciprocal = assoc
    .map((link) => link.reciprocal)
    .find((text) => text && chapterRolesDiffer(first.relation, text));
  if (storedReciprocal && first.relation) {
    return {
      fromId: barePersonId(firstEnds.sourceId),
      fromRole: titleChapterRole(first.relation),
      toId: barePersonId(firstEnds.targetId),
      toRole: titleChapterRole(storedReciprocal),
    };
  }
  const phrase = assoc
    .map((link) => link.relation || link.pairLabel || link.label)
    .find((text) => splitChapterRolePair(text));
  const parts = splitChapterRolePair(phrase);
  if (!parts) return null;
  const src = nodeFor(firstEnds.sourceId, first.source);
  const tgt = nodeFor(firstEnds.targetId, first.target);
  const srcText = chapterNodeRoleText(src);
  const tgtText = chapterNodeRoleText(tgt);
  const head = foldChapterRole(parts[0]);
  const tail = foldChapterRole(parts[1]);
  const srcHasHead = srcText.includes(head);
  const srcHasTail = srcText.includes(tail);
  const tgtHasHead = tgtText.includes(head);
  const tgtHasTail = tgtText.includes(tail);
  let fromRole = null;
  let toRole = null;
  if ((srcHasHead && tgtHasTail) || srcHasHead || tgtHasTail) {
    fromRole = parts[0];
    toRole = parts[1];
  }
  if ((srcHasTail && tgtHasHead) || srcHasTail || tgtHasHead) {
    fromRole = parts[1];
    toRole = parts[0];
  }
  if (!fromRole || !toRole || !chapterRolesDiffer(fromRole, toRole)) return null;
  if (!(srcHasHead || srcHasTail || tgtHasHead || tgtHasTail)) return null;
  return {
    fromId: barePersonId(firstEnds.sourceId),
    fromRole: titleChapterRole(fromRole),
    toId: barePersonId(firstEnds.targetId),
    toRole: titleChapterRole(toRole),
  };
}

function chapterPairKey(link) {
  const ends = linkEnds(link);
  return [barePersonId(ends.sourceId), barePersonId(ends.targetId)].sort().join("|");
}

function splitPairAspects(text) {
  return String(text || "")
    .split(/\s*\/\s*/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function joinPairAspects(parts) {
  const seen = new Set();
  const out = [];
  (parts || []).forEach((part) => {
    splitPairAspects(part).forEach((aspect) => {
      const key = aspect.toLocaleLowerCase("fr");
      if (!seen.has(key)) {
        seen.add(key);
        out.push(aspect);
      }
    });
  });
  return out.join(" / ");
}

function nodePairSex(node) {
  const raw = String(node?.sex || node?.gender || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
  if (raw === "m" || raw === "male" || raw === "homme" || raw === "masculin" || raw === "h") {
    return "M";
  }
  if (raw === "f" || raw === "female" || raw === "femme" || raw === "feminin") {
    return "F";
  }
  return "";
}

function familyPairFallback(link, src, tgt, t) {
  const a = nodePairSex(src);
  const b = nodePairSex(tgt);
  if (link.relation === "Sibling") {
    if (src && tgt && Kinship.isHalf(familyIndex().tree, src.id, tgt.id)) {
      if (a === "M" && b === "M") return t("pairHalfBrothers");
      if (a === "F" && b === "F") return t("pairHalfSisters");
      return t("pairHalfSiblings");
    }
    if (a === "M" && b === "M") return t("pairBrothers");
    if (a === "F" && b === "F") return t("pairSisters");
    return t("pairSiblings");
  }
  if (link.relation === "Spouse") {
    if (a && b && a !== b) return t("pairHusbandWife");
    if (a === "F" && b === "F") return t("pairWives");
    return t("pairSpouses");
  }
  if (link.relation === "Parent") {
    const parentSex = nodePairSex(src);
    const childSex = nodePairSex(tgt);
    if (parentSex === "M" && childSex === "M") return t("pairFatherSon");
    if (parentSex === "M" && childSex === "F") return t("pairFatherDaughter");
    if (parentSex === "F" && childSex === "M") return t("pairMotherSon");
    if (parentSex === "F" && childSex === "F") return t("pairMotherDaughter");
    return t("pairParentChild");
  }
  return "";
}

/** A long text in two lines, cut at the space nearest to its middle. */
function inLines(text) {
  if (!text) return [];
  if (text.length <= 26) return [text];
  const spaces = [...text.matchAll(/\s+/g)].map((space) => space.index);
  if (!spaces.length) return [text];
  const at = spaces.reduce((best, i) => (Math.abs(i - text.length / 2) < Math.abs(best - text.length / 2) ? i : best));
  return [text.slice(0, at), text.slice(at).trim()];
}

function chapterPairLabel(pairLinks) {
  const t = window.t || ((key) => key);
  const kin = (pairLinks || []).find((link) => link.type === "kin");
  if (kin) {
    // What the tree proves is said once: "Rival / Uncle" of an uncle is only "Rival"
    const terms = kinTermsOf(kin);
    const rest = pairLinks.filter((link) => link.type !== "kin").map((link) => withoutProvenKin(link, terms)).filter(Boolean);
    return joinPairAspects([kinPairLabel(kin), rest.length ? chapterPairLabel(rest) : ""]);
  }
  const stored = [];
  (pairLinks || []).forEach((link) => {
    if (link.pairLabel) stored.push(link.pairLabel);
    if (link.label) stored.push(link.label);
    if (link.between) stored.push(link.between);
  });
  const storedLabel = joinPairAspects(stored);
  if (storedLabel) return storedLabel;
  const fallback = [];
  (pairLinks || []).forEach((link) => {
    const ends = linkEnds(link);
    const lookup = (id, end) =>
      (typeof end === "object" && end?.name ? end : null) || nodeById(id);
    const src = lookup(ends.sourceId, link.source);
    const tgt = lookup(ends.targetId, link.target);
    if (link.type === "family") {
      fallback.push(familyPairFallback(link, src, tgt, t));
    } else if (link.relation) {
      fallback.push(String(link.relation).trim());
    }
  });
  return joinPairAspects(collapseGenderedPairWords(fallback));
}

function collapseGenderedPairWords(parts) {
  const words = [];
  (parts || []).forEach((part) => {
    splitPairAspects(part).forEach((aspect) => words.push(aspect));
  });
  const fold = (value) =>
    String(value || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
  const used = new Set();
  const out = [];
  words.forEach((word, index) => {
    if (used.has(index)) return;
    const folded = fold(word);
    const mate = words.findIndex((other, otherIndex) => {
      if (otherIndex === index || used.has(otherIndex)) return false;
      const otherFolded = fold(other);
      return otherFolded === folded + "e" || folded === otherFolded + "e";
    });
    if (mate >= 0) {
      used.add(index);
      used.add(mate);
      const shorter = fold(words[mate]).length < folded.length ? words[mate] : word;
      out.push(/s$/i.test(shorter) ? shorter : shorter + "s");
      return;
    }
    used.add(index);
    out.push(word);
  });
  return out;
}

function chapterVisibleEdges(nodes, links) {
  const ids = new Set((nodes || []).map((node) => barePersonId(node.id)));
  const seen = new Set();
  const edges = [];
  (links || []).forEach((link) => {
    const ends = linkEnds(link);
    const a = barePersonId(ends.sourceId);
    const b = barePersonId(ends.targetId);
    if (!ids.has(a) || !ids.has(b) || a === b) return;
    if (link.type === "kin" && !isLinkInDepth(link)) return;
    const key = [a, b].sort().join("|");
    if (seen.has(key)) return;
    seen.add(key);
    edges.push([a, b]);
  });
  return edges;
}

function chapterSegmentsCross(a, b, c, d) {
  const orient = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);
  return o1 * o2 < 0 && o3 * o4 < 0;
}

function countChapterCrossings(nodes, edges) {
  const byId = new Map((nodes || []).map((node) => [barePersonId(node.id), node]));
  let crossings = 0;
  for (let i = 0; i < edges.length; i += 1) {
    const a = byId.get(edges[i][0]);
    const b = byId.get(edges[i][1]);
    if (!a || !b) continue;
    for (let j = i + 1; j < edges.length; j += 1) {
      if (edges[i][0] === edges[j][0] || edges[i][0] === edges[j][1] || edges[i][1] === edges[j][0] || edges[i][1] === edges[j][1]) {
        continue;
      }
      const c = byId.get(edges[j][0]);
      const d = byId.get(edges[j][1]);
      if (c && d && chapterSegmentsCross(a, b, c, d)) crossings += 1;
    }
  }
  return crossings;
}

function chapterEdgeLength(nodes, edges) {
  const byId = new Map((nodes || []).map((node) => [barePersonId(node.id), node]));
  return edges.reduce((sum, edge) => {
    const a = byId.get(edge[0]);
    const b = byId.get(edge[1]);
    if (!a || !b) return sum;
    return sum + Math.hypot((a.x ?? 0) - (b.x ?? 0), (a.y ?? 0) - (b.y ?? 0));
  }, 0);
}

function placeChapterSlots(list, cols, rows, left, right, top, bottom) {
  list.forEach((node, index) => {
    const col = index % cols;
    const row = Math.floor(index / cols);
    const x = left + ((col + 0.5) / cols) * (right - left);
    const y = top + ((row + 0.5) / rows) * (bottom - top);
    node.x = x;
    node.y = y;
    node.targetX = x;
    node.fx = null;
    node.fy = null;
  });
}

function orderChapterCast(list, edges, cols, rows, left, right, top, bottom) {
  const neighbors = new Map();
  list.forEach((node) => neighbors.set(barePersonId(node.id), []));
  edges.forEach(([a, b]) => {
    neighbors.get(a)?.push(b);
    neighbors.get(b)?.push(a);
  });
  const scoreOf = () => ({
    crossings: countChapterCrossings(list, edges),
    length: chapterEdgeLength(list, edges),
  });
  const better = (next, prev) =>
    next.crossings < prev.crossings || (next.crossings === prev.crossings && next.length < prev.length - 0.5);

  // Sugiyama barycenter sweeps: each row follows the average position of its neighbors.
  for (let sweep = 0; sweep < 8; sweep += 1) {
    const downward = sweep % 2 === 0;
    for (let step = 0; step < rows; step += 1) {
      const row = downward ? step : rows - 1 - step;
      const start = row * cols;
      const slice = list.slice(start, start + cols);
      if (slice.length < 2) continue;
      const ranked = slice
        .map((node, index) => {
          const linked = neighbors.get(barePersonId(node.id)) || [];
          const xs = linked
            .map((id) => list.find((other) => barePersonId(other.id) === id))
            .filter(Boolean)
            .map((other) => other.x ?? 0);
          const bary = xs.length ? xs.reduce((sum, x) => sum + x, 0) / xs.length : node.x ?? 0;
          return { node, bary, index };
        })
        .sort((a, b) => a.bary - b.bary || a.index - b.index);
      ranked.forEach((entry, index) => {
        list[start + index] = entry.node;
      });
    }
    placeChapterSlots(list, cols, rows, left, right, top, bottom);
  }

  // Small chapter casts can swap any two seats. Larger sets stay on adjacent swaps.
  let best = scoreOf();
  const trySwap = (i, j) => {
    const swap = list[i];
    list[i] = list[j];
    list[j] = swap;
    placeChapterSlots(list, cols, rows, left, right, top, bottom);
    const next = scoreOf();
    if (better(next, best)) {
      best = next;
      return true;
    }
    list[j] = list[i];
    list[i] = swap;
    placeChapterSlots(list, cols, rows, left, right, top, bottom);
    return false;
  };
  const passes = list.length <= 18 ? 3 : 2;
  for (let pass = 0; pass < passes; pass += 1) {
    let improved = false;
    if (list.length <= 18) {
      for (let i = 0; i < list.length; i += 1) {
        for (let j = i + 1; j < list.length; j += 1) {
          if (trySwap(i, j)) improved = true;
        }
      }
    } else {
      for (let row = 0; row < rows; row += 1) {
        const start = row * cols;
        const end = Math.min(list.length - 1, start + cols - 1);
        for (let index = start; index < end; index += 1) {
          if (trySwap(index, index + 1)) improved = true;
        }
      }
    }
    if (!improved) break;
  }
}

/** Stretch chrono years so successive occupied birth years keep label clearance. */
function buildChronoYearScale(nodes, minYear, maxYear, marginTop, innerH) {
  const years = [
    ...new Set(
      (nodes || [])
        .map((n) => n.birthYear)
        .filter((y) => y != null && Number.isFinite(y))
    ),
  ].sort((a, b) => a - b);
  const yearSpan = Math.max(maxYear - minYear, 1);
  const yearToY = new Map();
  if (!years.length) {
    const mid = marginTop + innerH / 2;
    return {
      height: innerH,
      yForYear: () => mid,
      yForNode: () => mid,
    };
  }
  const stretched = Math.max(innerH, Math.max(0, years.length - 1) * MIN_LAYER_ROW_GAP);
  let y = marginTop;
  yearToY.set(years[0], y);
  for (let i = 1; i < years.length; i += 1) {
    const proportional = ((years[i] - years[i - 1]) / yearSpan) * stretched;
    y += Math.max(MIN_LAYER_ROW_GAP, proportional);
    yearToY.set(years[i], y);
  }
  const yForYear = (year) => {
    if (year == null || !Number.isFinite(year)) {
      return marginTop + Math.max(0, y - marginTop) / 2;
    }
    if (yearToY.has(year)) return yearToY.get(year);
    if (year <= years[0]) return yearToY.get(years[0]);
    if (year >= years[years.length - 1]) return yearToY.get(years[years.length - 1]);
    for (let i = 1; i < years.length; i += 1) {
      if (year <= years[i]) {
        const y0 = yearToY.get(years[i - 1]);
        const y1 = yearToY.get(years[i]);
        const span = years[i] - years[i - 1] || 1;
        return y0 + ((year - years[i - 1]) / span) * (y1 - y0);
      }
    }
    return yearToY.get(years[years.length - 1]);
  };
  return {
    height: Math.max(innerH, y - marginTop),
    yForYear,
    yForNode: (node) => yForYear(node?.birthYear),
  };
}

/**
 * Reorder nodes that share a layered row so relationship lines cross less.
 * Keeps the row's existing X slots, then re-separates label pills.
 */
function reduceLayeredCrossings(nodes, links, bandKeyFn) {
  if (!nodes?.length) return;
  const edges = chapterVisibleEdges(nodes, links);
  if (edges.length < 2) return;
  const bands = new Map();
  nodes.forEach((node) => {
    const key = bandKeyFn(node);
    if (!bands.has(key)) bands.set(key, []);
    bands.get(key).push(node);
  });
  const neighbors = new Map();
  nodes.forEach((node) => neighbors.set(barePersonId(node.id), []));
  edges.forEach(([a, b]) => {
    neighbors.get(a)?.push(b);
    neighbors.get(b)?.push(a);
  });
  const byBare = new Map(nodes.map((n) => [barePersonId(n.id), n]));
  const score = () => countChapterCrossings(nodes, edges);
  const rowX = (n) => n.targetX ?? n.x ?? 0;
  const applyOrder = (row, ordered) => {
    const slots = row
      .slice()
      .sort((a, b) => rowX(a) - rowX(b))
      .map((n) => rowX(n));
    ordered.forEach((node, i) => {
      node.targetX = slots[i];
      node.x = slots[i];
    });
  };
  let best = score();
  for (let pass = 0; pass < 8; pass += 1) {
    let improved = false;
    [...bands.values()].forEach((row) => {
      if (row.length < 2) return;
      row.sort((a, b) => rowX(a) - rowX(b));
      const snapshot = row.map((n) => ({ n, x: rowX(n) }));
      const ranked = row
        .map((node, index) => {
          const linked = neighbors.get(barePersonId(node.id)) || [];
          const xs = linked
            .map((id) => byBare.get(id))
            .filter(Boolean)
            .map((other) => rowX(other));
          const bary = xs.length
            ? xs.reduce((sum, x) => sum + x, 0) / xs.length
            : rowX(node);
          return { node, bary, index };
        })
        .sort((a, b) => a.bary - b.bary || a.index - b.index)
        .map((entry) => entry.node);
      applyOrder(row, ranked);
      resolveLabelPillOverlaps(row, (n) => n.y ?? 0, LAYER_LABEL_BAND_H);
      let next = score();
      if (next > best) {
        snapshot.forEach(({ n, x }) => {
          n.targetX = x;
          n.x = x;
        });
      } else if (next < best) {
        best = next;
        improved = true;
      }
      row.sort((a, b) => rowX(a) - rowX(b));
      for (let i = 0; i < row.length - 1; i += 1) {
        const left = row[i];
        const right = row[i + 1];
        const leftX = rowX(left);
        const rightX = rowX(right);
        left.targetX = rightX;
        left.x = rightX;
        right.targetX = leftX;
        right.x = leftX;
        resolveLabelPillOverlaps(row, (n) => n.y ?? 0, LAYER_LABEL_BAND_H);
        next = score();
        if (next < best) {
          best = next;
          improved = true;
          row.sort((a, b) => rowX(a) - rowX(b));
        } else {
          left.targetX = leftX;
          left.x = leftX;
          right.targetX = rightX;
          right.x = rightX;
        }
      }
    });
    if (!improved) break;
  }
}

/**
 * Untangle layered graphs whose rows are often single nodes (chrono years).
 * Nodes keep their Y; X follows neighbor barycenters, then pairwise swaps
 * if that reduces crossings.
 */
function untangleLayeredPositions(nodes, links, getY) {
  if (!nodes?.length) return;
  const edges = chapterVisibleEdges(nodes, links);
  if (edges.length < 2) return;
  const neighbors = new Map();
  nodes.forEach((node) => neighbors.set(barePersonId(node.id), []));
  edges.forEach(([a, b]) => {
    neighbors.get(a)?.push(b);
    neighbors.get(b)?.push(a);
  });
  const byBare = new Map(nodes.map((n) => [barePersonId(n.id), n]));
  const rowX = (n) => n.targetX ?? n.x ?? 0;
  const snapshot = () => nodes.map((n) => ({ n, x: rowX(n) }));
  const restore = (snap) => {
    snap.forEach(({ n, x }) => {
      n.targetX = x;
      n.x = x;
    });
  };
  const score = () => countChapterCrossings(nodes, edges);
  let bestSnap = snapshot();
  let best = score();

  for (let sweep = 0; sweep < 10; sweep += 1) {
    const before = snapshot();
    nodes.forEach((node) => {
      const linked = neighbors.get(barePersonId(node.id)) || [];
      const xs = linked
        .map((id) => byBare.get(id))
        .filter(Boolean)
        .map((other) => rowX(other));
      if (!xs.length) return;
      const bary = xs.reduce((sum, x) => sum + x, 0) / xs.length;
      node.targetX = bary;
      node.x = bary;
    });
    resolveLabelPillOverlaps(nodes, getY, LAYER_LABEL_BAND_H);
    const next = score();
    if (next < best) {
      best = next;
      bestSnap = snapshot();
    } else {
      restore(before);
    }
  }

  if (nodes.length <= 28) {
    for (let pass = 0; pass < 3; pass += 1) {
      let improved = false;
      for (let i = 0; i < nodes.length; i += 1) {
        for (let j = i + 1; j < nodes.length; j += 1) {
          const a = nodes[i];
          const b = nodes[j];
          const ax = rowX(a);
          const bx = rowX(b);
          a.targetX = bx;
          a.x = bx;
          b.targetX = ax;
          b.x = ax;
          resolveLabelPillOverlaps(nodes, getY, LAYER_LABEL_BAND_H);
          const next = score();
          if (next < best) {
            best = next;
            bestSnap = snapshot();
            improved = true;
          } else {
            a.targetX = ax;
            a.x = ax;
            b.targetX = bx;
            b.x = bx;
          }
        }
      }
      if (!improved) break;
    }
  }

  restore(bestSnap);
  resolveLabelPillOverlaps(nodes, getY, LAYER_LABEL_BAND_H);
}

function layoutChapterCast(nodes, width, height, links) {
  const list = [...(nodes || [])].sort((a, b) => {
    const gen = (a.generation ?? 0) - (b.generation ?? 0);
    if (gen) return gen;
    return String(a.name || "").localeCompare(String(b.name || ""), "fr");
  });
  const count = list.length;
  if (!count) return;
  const panel = document.getElementById("narrativePanel");
  const host = document.getElementById("graphContainer");
  const hostBox = host?.getBoundingClientRect();
  const panelBox = panel && !panel.classList.contains("is-hidden")
    ? panel.getBoundingClientRect()
    : null;
  const bottomInset =
    panelBox && hostBox ? Math.max(72, hostBox.bottom - panelBox.top + 28) : 72;
  const top = 78;
  const left = 36;
  let right = Math.max(left + 240, width - 36);
  let bottom = Math.max(top + 180, height - bottomInset);
  let cols = Math.max(
    1,
    Math.min(count, Math.ceil(Math.sqrt(count * ((right - left) / (bottom - top)))))
  );
  // Too many people for the space, as when the timeline is open: names would cover each other.
  // Take the room they need, in the shape that shows them largest; the view then zooms out.
  const cellW = 200;
  const cellH = 92;
  const scaleWith = (n) => Math.min((right - left) / (n * cellW), (bottom - top) / (Math.ceil(count / n) * cellH));
  if (scaleWith(cols) < 1) {
    for (let n = 1; n <= count; n++) if (scaleWith(n) > scaleWith(cols)) cols = n;
    right = Math.max(right, left + cols * cellW);
    bottom = Math.max(bottom, top + Math.ceil(count / cols) * cellH);
  }
  const rows = Math.ceil(count / cols);
  placeChapterSlots(list, cols, rows, left, right, top, bottom);
  orderChapterCast(list, chapterVisibleEdges(list, links), cols, rows, left, right, top, bottom);
}

/**
 * Puts what the page is about in the room that is left: the selected person, else the people of the
 * event. To be called whenever that room changes, as when the timeline opens or closes.
 * @returns {boolean} false when there is neither
 */
function frameStage() {
  if (!graphSvg || getLayoutMode() === "map") return false;
  if (lastFocusedNode && !lastFocusedLink) {
    if (!(allNodes || []).some((n) => n.id === lastFocusedNode.id)) return false;
    applyFocusNeighborSpread(lastFocusedNode.id);
    return true;
  }
  if (isSelectionPinned() || !activeNarrativeCast?.size) return false;
  frameNarrativeCast();
  return true;
}

/** The timeline is as high as the text of its event: the view follows, once the height has settled. */
function watchNarrativeHeight() {
  const body = document.getElementById("narrativeBody");
  if (!body || typeof ResizeObserver !== "function") return;
  let height = 0;
  let timer = null;
  new ResizeObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const now = body.getBoundingClientRect().height;
      const isMoved = Math.abs(now - height) > 12;
      const isSliding = Boolean(document.querySelector("#narrativePanel input[type=range]:active"));
      if (isSliding) return; // letting go of the slider frames the event
      height = now;
      if (isMoved && isNarrativeFriseOpen()) frameStage();
    }, 150);
  }).observe(body);
}

/** After a redraw: the current event when it is shown, otherwise the whole chapter. */
function showChapterInView(nodes, width, height) {
  if (!isSelectionPinned() && isNarrativeCastShown()) {
    syncNarrativeCastFromTime({ force: true });
    if ((nodes || []).some((n) => activeNarrativeCast?.has(n.id))) {
      frameNarrativeCast();
      return;
    }
  }
  // With a whole volume or series, the view stays where the reader left it
  if (isChapterScope()) fitGraphNodesInView(nodes, width, height);
}

function fitGraphNodesInView(nodes, width, height) {
  if (!nodes?.length || !graphSvg || !graphZoom) return;
  const panel = document.getElementById("narrativePanel");
  const host = document.getElementById("graphContainer");
  const hostBox = host?.getBoundingClientRect();
  const panelBox =
    panel && !panel.classList.contains("is-hidden")
      ? panel.getBoundingClientRect()
      : null;
  const bottomInset =
    panelBox && hostBox ? Math.max(48, hostBox.bottom - panelBox.top + 20) : 40;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const widen = (box) => {
    minX = Math.min(minX, box.left);
    maxX = Math.max(maxX, box.right);
    minY = Math.min(minY, box.top);
    maxY = Math.max(maxY, box.bottom);
  };
  // In the free view names stand on the right of their circle, not under it
  const isFree = !isLayeredLayout();
  if (isFree) homeTextBoxes.forEach(widen);
  nodes.forEach((node) => {
    if (isFree) return widen(focusNameBox(node, node.x ?? 0, node.y ?? 0));
    const half = estimateNodeLabelHalfWidth(node);
    minX = Math.min(minX, (node.x ?? 0) - half);
    maxX = Math.max(maxX, (node.x ?? 0) + half);
    minY = Math.min(minY, (node.y ?? 0) - 28);
    maxY = Math.max(maxY, (node.y ?? 0) + 54);
  });
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return;
  const padX = 24;
  const padTop = 52;
  const boxW = Math.max(maxX - minX + padX * 2, 1);
  const boxH = Math.max(maxY - minY + padTop + bottomInset, 1);
  const scale = Math.max(
    0.08,
    Math.min(width / boxW, height / boxH, 1.9)
  );
  const tx = width / 2 - (scale * (minX + maxX)) / 2;
  const ty =
    padTop +
    (height - bottomInset - padTop) / 2 -
    (scale * (minY + maxY)) / 2;
  graphSvg
    .transition()
    .duration(240)
    .call(
      graphZoom.transform,
      d3.zoomIdentity.translate(tx, ty).scale(scale)
    );
}

function createGraph(data) {
  labelWidthCache = null;
  const svg = d3.select("#graphContainer > svg");
  const { width, height } = getGraphSize();
  const layoutMode = getLayoutMode();

  if (simulation) simulation.stop();
  svg.selectAll("*").remove();
  d3.selectAll("body > .tooltip").remove();

  // Remove invalid links
  const nodeIds = new Set(data.nodes.map((n) => n.id));
  data.links = data.links.filter((l) => {
    const sid = typeof l.source === "object" ? l.source.id : l.source;
    const tid = typeof l.target === "object" ? l.target.id : l.target;
    return nodeIds.has(sid) && nodeIds.has(tid);
  });

  // Deduplicate symmetric family edges for cleaner layered drawing
  if (isLayeredLayout(layoutMode)) {
    const seen = new Set();
    data.links = data.links.filter((l) => {
      const sid = typeof l.source === "object" ? l.source.id : l.source;
      const tid = typeof l.target === "object" ? l.target.id : l.target;
      if (l.type !== "family") return true;
      const key = [sid, tid].sort().join("|") + "|" + (l.relation || "");
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  allNodes = data.nodes;
  allLinks = data.links;
  // Keep full-snapshot generations/years when the visible set was already stamped.
  if (!layoutAnchorsReady(data.nodes)) {
    inferBirthYears(data.nodes, data.links);
    // Generations drive horizontal family packing in both layered modes
    if (isLayeredLayout(layoutMode)) {
      assignGenerations(data.nodes, data.links);
    }
  }

  const years = data.nodes.map((n) => n.birthYear).filter((y) => y != null);
  const minYear = years.length ? Math.min(...years) : 1200;
  const maxYear = years.length ? Math.max(...years) : 1400;
  const yearSpan = Math.max(maxYear - minYear, 1);
  const gens = data.nodes.map((n) => n.generation).filter((g) => g != null);
  const minGen = gens.length ? Math.min(...gens) : 0;
  const maxGen = gens.length ? Math.max(...gens) : 0;

  const chapterView = readingScopeValue(graphFilters.scope) === "chapter";
  const genCount = Math.max(1, maxGen - minGen + 1);
  const margin = {
    top: 72,
    right: 120,
    // Room for labels under nodes + narrative/legend chrome
    bottom: isLayeredLayout(layoutMode) ? 160 : 56,
    left: isLayeredLayout(layoutMode) ? 78 : 40,
  };
  const innerH = Math.max(height - margin.top - margin.bottom, 220);
  // Keep generation rows far enough apart for under-node labels, without
  // stretching two generations to opposite edges of the viewport.
  const genBandH =
    layoutMode === "genealogy"
      ? Math.max(chapterView ? 176 : 212, MIN_LAYER_ROW_GAP)
      : null;
  const genealogyInnerH =
    layoutMode === "genealogy"
      ? Math.max(genBandH * Math.max(genCount - 1, 1), MIN_LAYER_ROW_GAP)
      : innerH;
  const chronoScale =
    layoutMode === "chrono"
      ? buildChronoYearScale(data.nodes, minYear, maxYear, margin.top, innerH)
      : null;
  const chronoInnerH = chronoScale ? chronoScale.height : innerH;

  const layeredInnerH =
    layoutMode === "genealogy" ? genealogyInnerH : chronoInnerH;
  const layeredY = (d) => {
    if (layoutMode === "genealogy") {
      if (maxGen !== minGen) {
        const t = ((d.generation ?? 0) - minGen) / (maxGen - minGen);
        return margin.top + t * genealogyInnerH;
      }
      return margin.top + genealogyInnerH / 2;
    }
    if (chronoScale) return chronoScale.yForNode(d);
    if (d.birthYear != null && Number.isFinite(d.birthYear)) {
      const t = (d.birthYear - minYear) / yearSpan;
      return margin.top + t * layeredInnerH;
    }
    if (maxGen !== minGen) {
      const t = ((d.generation ?? 0) - minGen) / (maxGen - minGen);
      return margin.top + t * layeredInnerH;
    }
    return margin.top + layeredInnerH / 2;
  };
  // Virtual canvas — layered layouts grow with label sizes (pan/zoom to explore)
  let layoutWidth = Math.max(
    (width - margin.left - margin.right) *
      (isLayeredLayout(layoutMode) ? (chapterView ? 1.05 : 2.4) : 1),
    isLayeredLayout(layoutMode) ? (chapterView ? Math.max(width * 0.72, 480) : 1100) : 320
  );
  let worldCenterX = margin.left + layoutWidth / 2;

  // Initial positions
  const sorted =
    layoutMode === "genealogy"
      ? [...data.nodes].sort(
          (a, b) => (a.generation ?? 0) - (b.generation ?? 0)
        )
      : [...data.nodes].sort((a, b) => a.birthYear - b.birthYear);
  sorted.forEach((n) => {
    if (isLayeredLayout(layoutMode)) {
      n.fy = layeredY(n);
      n.y = n.fy;
      n.fx = null;
    } else {
      n.fy = null;
      n.fx = null;
      n.targetX = null;
      n.x = n.startX ?? worldCenterX + (Math.random() - 0.5) * layoutWidth * 0.55;
      n.y = n.startY ?? height / 2 + (Math.random() - 0.5) * height * 0.45;
    }
  });
  if (isLayeredLayout(layoutMode)) {
    // Same untangled family packing for genealogy + chrono (Y differs)
    layoutGenealogyPositions(sorted, data.links, margin.left, layoutWidth);
    sorted.forEach((n) => {
      const y = layeredY(n);
      n.y = y;
      n.fy = y;
      n.homeY = y;
    });
    // Separate pills that share a vertical band (critical for chrono)
    resolveLabelPillOverlaps(sorted, layeredY, LAYER_LABEL_BAND_H);
    reduceLayeredCrossings(
      sorted,
      data.links,
      layoutMode === "genealogy"
        ? (n) => n.generation ?? 0
        : (n) => n.birthYear ?? 0
    );
    untangleLayeredPositions(sorted, data.links, layeredY);
    resolveLabelPillOverlaps(sorted, layeredY, LAYER_LABEL_BAND_H);
    const contentRight = Math.max(
      ...sorted.map(
        (n) => (n.targetX ?? n.x ?? margin.left) + estimateNodeLabelHalfWidth(n)
      ),
      margin.left + 400
    );
    layoutWidth = Math.max(layoutWidth, contentRight - margin.left + 100);
    worldCenterX = margin.left + layoutWidth / 2;
  } else if (chapterView) {
    layoutChapterCast(data.nodes, width, height, data.links);
  }
  focusFanActive = false;
  focusFanEgoId = null;
  focusFanProgress = 0;
  focusAxis = { a: 1, b: 0 };
  chapterLinkShown = null;
  if (chapterView) {
    // This layout is final: remember it as home for the focus fan
    data.nodes.forEach((n) => {
      n.homeX = n.x;
      n.homeY = n.y;
      n.homeTargetX = n.targetX ?? n.x;
      n.focusYOffset = 0;
    });
  }

  const zoomRoot = svg.append("g").attr("class", "zoom-root");
  // Invisible hit surface so empty-space clicks clear selection
  zoomRoot
    .append("rect")
    .attr("class", "graph-backdrop")
    .attr("x", -4000)
    .attr("y", -4000)
    .attr("width", 12000)
    .attr("height", 12000)
    .attr("fill", "transparent")
    .style("cursor", "default")
    .on("click", (event) => {
      if (event.defaultPrevented) return;
      event.stopPropagation();
      leaveSelection();
    });
  const container = zoomRoot.append("g").attr("class", "graph-root");
  let zoomPanMoved = false;
  const zoom = d3
    .zoom()
    .scaleExtent([0.08, 4])
    .filter((event) => {
      // Accidental double-tap zoom is jarring on phones
      if (event.type === "dblclick") return false;
      // Multi-touch pinch always allowed
      if (event.touches && event.touches.length >= 2) return true;
      return (!event.ctrlKey || event.type === "wheel") && !event.button;
    })
    .on("start", () => {
      zoomPanMoved = false;
    })
    .on("zoom", (e) => {
      zoomRoot.attr("transform", e.transform);
      const src = e.sourceEvent;
      if (
        src &&
        (src.type === "mousemove" ||
          src.type === "touchmove" ||
          src.type === "pointermove" ||
          src.type === "wheel")
      ) {
        zoomPanMoved = true;
      }
    })
    .on("end", () => {
      // Keep pan flag until after the trailing click, then release
      setTimeout(() => {
        zoomPanMoved = false;
      }, 50);
    });
  svg.call(zoom)
    .on("dblclick.zoom", null);
  // The new drawing starts where the view was with a person selected, else from the origin:
  // the zoom remembers its last position, which has to match what is on screen
  dropUnfinishedZoomGesture();
  if (!lastFocusedNode) svg.node().__zoom = d3.zoomIdentity;
  zoomRoot.attr("transform", d3.zoomTransform(svg.node()));
  graphZoom = zoom;
  graphSvg = svg;
  svg.on("click.clearFocus", (event) => {
    if (event.defaultPrevented || zoomPanMoved) return;
    // Node / link handlers stopPropagation; anything else is empty canvas
    leaveSelection();
  });

  // Side axis for layered layouts (years or generations)
  if (isLayeredLayout(layoutMode)) {
    const axis = container.append("g").attr("class", "timeline-axis");
    const captionY = graphCaptionY();
    if (layoutMode === "genealogy") {
      const tickCount = maxGen - minGen;
      for (let g = minGen; g <= maxGen; g++) {
        const y =
          tickCount === 0
            ? margin.top + genealogyInnerH / 2
            : margin.top + ((g - minGen) / tickCount) * genealogyInnerH;
        axis
          .append("line")
          .attr("class", "timeline-guide")
          .attr("x1", margin.left - 12)
          .attr("x2", margin.left + layoutWidth)
          .attr("y1", y)
          .attr("y2", y);
        axis
          .append("text")
          .attr("class", "timeline-label")
          .attr("x", 12)
          .attr("y", y + 4)
          .text(
            window.t
              ? window.t("generationLabel", { n: g })
              : `Gen. ${g}`
          );
      }
      axis
        .append("text")
        .attr("class", "timeline-caption")
        .attr("x", 12)
        .attr("y", captionY)
        .text(window.t ? window.t("generationAncestors") : "Ancestors ↑");
      axis
        .append("text")
        .attr("class", "timeline-caption")
        .attr("x", 12)
        .attr("y", height - 18)
        .text(window.t ? window.t("generationDescendants") : "↓ Descendants");
    } else {
      const tickCount = Math.min(8, Math.round(yearSpan / 10) + 1);
      for (let i = 0; i <= tickCount; i++) {
        const year = Math.round(minYear + (yearSpan * i) / tickCount);
        const y = chronoScale
          ? chronoScale.yForYear(year)
          : margin.top + (chronoInnerH * i) / tickCount;
        axis
          .append("line")
          .attr("class", "timeline-guide")
          .attr("x1", margin.left - 12)
          .attr("x2", margin.left + layoutWidth)
          .attr("y1", y)
          .attr("y2", y);
        axis
          .append("text")
          .attr("class", "timeline-label")
          .attr("x", 12)
          .attr("y", y + 4)
          .text(String(year));
      }
      axis
        .append("text")
        .attr("class", "timeline-caption")
        .attr("x", 12)
        .attr("y", captionY)
        .text(window.t ? window.t("timelineEarlier") : "Earlier →");
      axis
        .append("text")
        .attr("class", "timeline-caption")
        .attr("x", 12)
        .attr("y", height - 18)
        .text(window.t ? window.t("timelineLater") : "→ Later");
    }
  }

  const familyLinks = data.links.filter((l) => l.type === "family");
  // Keep ASSO + siblings in the DOM (visibility via isLinkInDepth / focus)
  let drawableLinks = data.links.filter((l) => {
    if (graphFilters.linkKind === "other") return l.type !== "family";
    return true;
  });
  if (chapterView) {
    const byPair = new Map();
    drawableLinks.forEach((link) => {
      const key = chapterPairKey(link);
      if (!key || key === "|") return;
      const group = byPair.get(key) || [];
      group.push(link);
      byPair.set(key, group);
    });
    const chosenLinks = [];
    byPair.forEach((group) => {
      const directed = directedChapterRoles(group, data.nodes);
      if (directed) {
        const forward =
          group.find((link) => barePersonId(linkEnds(link).sourceId) === directed.fromId) || group[0];
        forward._chapterLane = 0;
        forward._chapterDirected = directed;
        forward._chapterPairLinks = group;
        chosenLinks.push(forward);
        return;
      }
      const score = (item) =>
        ({ family: 3, kin: 2 }[item.type] || 0) + (item.pairLabel || item.label || item.relation ? 1 : 0);
      const picked = group.reduce((best, link) => (score(link) > score(best) ? link : best), group[0]);
      picked._chapterLane = 0;
      picked._chapterPairLinks = group;
      chosenLinks.push(picked);
    });
    drawableLinks = chosenLinks;
  }

  let homeAlong = null; // where the texts stand on their lines, once the whole chapter is arranged
  homeTextBoxes = [];
  const nodeById = new Map(data.nodes.map((n) => [n.id, n]));
  // co-parent lookup for MyHeritage parent elbows: parentId|childId → co-parent id
  const coParentId = new Map();
  if (isLayeredLayout(layoutMode)) {
    const parentsByChild = new Map();
    familyLinks.forEach((l) => {
      if (l.relation !== "Parent") return;
      const sid = typeof l.source === "object" ? l.source.id : l.source;
      const tid = typeof l.target === "object" ? l.target.id : l.target;
      if (!parentsByChild.has(tid)) parentsByChild.set(tid, []);
      const arr = parentsByChild.get(tid);
      if (!arr.includes(sid)) arr.push(sid);
    });
    parentsByChild.forEach((parents, childId) => {
      if (parents.length < 2) return;
      parents.forEach((p) => {
        const other = parents.find((x) => x !== p);
        if (other) coParentId.set(`${p}|${childId}`, other);
      });
    });
  }

  if (isLayeredLayout(layoutMode)) {
    // Deterministic family packing + light polish (ASSO never pull the tree)
    simulation = d3
      .forceSimulation(data.nodes)
      .force(
        "linkSpouse",
        d3
          .forceLink(familyLinks.filter((l) => l.relation === "Spouse"))
          .id((d) => d.id)
          .distance((d) => {
            const s = typeof d.source === "object" ? d.source : null;
            const t = typeof d.target === "object" ? d.target : null;
            if (s && t) {
              return (
                estimateNodeLabelHalfWidth(s) +
                estimateNodeLabelHalfWidth(t) +
                LABEL_PILL_GAP
              );
            }
            return 120;
          })
          .strength(0.25)
      )
      .force(
        "collide",
        d3
          .forceCollide()
          .radius((d) => estimateNodeLabelHalfWidth(d) + LABEL_PILL_GAP / 2)
          .strength(0.85)
      )
      .force("y", d3.forceY(layeredY).strength(1))
      .force(
        "x",
        d3
          .forceX((d) => d.targetX ?? worldCenterX)
          .strength(0.92)
      )
      .alphaDecay(0.12)
      .alphaMin(0.001);
  } else {
    const forceLinks =
      graphFilters.linkKind === "all" || graphFilters.linkKind === "other"
        ? data.links
        : familyLinks;
    simulation = d3
      .forceSimulation(data.nodes)
      .force(
        "link",
        d3
          .forceLink(forceLinks)
          .id((d) => d.id)
          .distance(160)
          .strength(0.28)
      )
      .force("charge", d3.forceManyBody().strength(-320))
      .force(
        "collide",
        d3
          .forceCollide()
          .radius(
            (d) =>
              30 + Math.min(String(d.name || "").length, 20) * 1.15
          )
          .strength(0.85)
      )
      .force("center", d3.forceCenter(worldCenterX, height / 2).strength(0.35));
  }
  if (chapterView && simulation) simulation.stop();

  const linkEndNode = (end) =>
    typeof end === "object" && end ? end : nodeById.get(end);

  const linkPath = (d) => {
    const src = linkEndNode(d.source);
    const tgt = linkEndNode(d.target);
    if (!src || !tgt || src.x == null || tgt.x == null) return "";
    const sx = src.x;
    const sy = src.y;
    const tx = tgt.x;
    const ty = tgt.y;
    if (chapterView && !isLayeredLayout(layoutMode)) {
      // Edges of the focused character straighten as the ring opens
      const spoke =
        focusFanEgoId && (focusFanEgoId === EVERYBODY || src.id === focusFanEgoId || tgt.id === focusFanEgoId);
      return chapterLinkPath(
        src,
        tgt,
        data.nodes,
        d._chapterLane || 0,
        homeAlong ? 0 : spoke ? 1 - focusFanProgress : 1
      );
    }
    if (!isLayeredLayout(layoutMode)) {
      return `M${sx},${sy}L${tx},${ty}`;
    }
    // Layered: orthogonal pedigree routing (couple bar → drop → sibship bar → child)
    if (d.type === "family") {
      if (d.relation === "Spouse") {
        return layeredSpousePath(sx, sy, tx, ty);
      }
      if (d.relation === "Parent") {
        const pid = src.id;
        const cid = tgt.id;
        const coId = coParentId.get(`${pid}|${cid}`);
        const co = coId ? nodeById.get(coId) : null;
        const coupleMidX = co && co.x != null ? (sx + co.x) / 2 : sx;
        // Drop from the higher person so chrono rows still meet both nodes.
        const topY = Math.min(sy, ty);
        const botY = Math.max(sy, ty);
        const barY = topY + (botY - topY) * 0.55;
        if (sy <= ty) {
          return `M${sx},${sy}L${coupleMidX},${sy}L${coupleMidX},${barY}L${tx},${barY}L${tx},${ty}`;
        }
        return `M${sx},${sy}L${sx},${barY}L${coupleMidX},${barY}L${coupleMidX},${ty}L${tx},${ty}`;
      }
      return layeredSiblingPath(src, tgt, data.nodes, data.links);
    }
    // ASSO: fan lanes when focused so stacked chords stay separable / clickable
    const laneCount = d._focusLaneCount || 0;
    const lane = d._focusLane ?? 0;
    if (laneCount > 1) {
      const t = lane / (laneCount - 1); // 0…1
      const side = lane % 2 === 0 ? -1 : 1;
      const rank = Math.floor(lane / 2);
      const bulge = side * (55 + rank * 38);
      // Stagger the apex along the chord so long parallel arcs don't overlap
      const along = 0.22 + t * 0.56;
      const cx = sx + (tx - sx) * along;
      const cy = sy + (ty - sy) * along + bulge;
      return `M${sx},${sy}Q${cx},${cy} ${tx},${ty}`;
    }
    const midY = (sy + ty) / 2;
    const bow = Math.max(40, Math.min(90, Math.abs(ty - sy) * 0.28));
    const bend = (sx + tx) / 2 - Math.sign(tx - sx || 1) * bow;
    return `M${sx},${sy}C${sx},${midY} ${bend},${midY} ${tx},${ty}`;
  };

  // Paint order: links (back) → circles → labels (front).
  // Names stay readable over red/grey curves on desktop and mobile.
  const linksLayer = container.append("g").attr("class", "links");
  const nodesLayer = container.append("g").attr("class", "nodes");
  const labelsLayer = container.append("g").attr("class", "node-labels");
  const chapterLabelsLayer = container
    .append("g")
    .attr("class", "chapter-link-labels");

  // Wide invisible hit targets (esp. for thin dashed association lines / fat fingers)
  const coarseHits = isCoarsePointer();
  const linkHit = linksLayer
    .selectAll("path.link-hit")
    .data(drawableLinks)
    .enter()
    .append("path")
    .attr("class", (d) => `link-hit link-hit-${d.type || "association"}`)
    .attr("fill", "none")
    .attr("stroke", "transparent")
    .attr("stroke-width", (d) => {
      if (d.type === "family") return coarseHits ? 22 : 14;
      return coarseHits ? 28 : 18;
    })
    .attr("stroke-linecap", "round")
    .classed("is-depth-hidden", (d) => !isLinkInDepth(d))
    .style("cursor", "pointer")
    .style("pointer-events", (d) => (isLinkInDepth(d) ? "stroke" : "none"));

  const link = linksLayer
    .selectAll("path.link")
    .data(drawableLinks)
    .enter()
    .append("path")
    .attr("class", (d) => `link link-${d.type || "association"}`)
    .attr("fill", "none")
    .attr("stroke", (d) => linkStrokeColor(d.type))
    .attr("stroke-width", (d) =>
      d.type === "family" ? (d.relation === "Spouse" ? 2.15 : 1.55) : d.type === "kin" ? 2 : 1.25
    )
    .attr("stroke-opacity", (d) => (d.type === "association" ? 0.45 : 0.82))
    .attr("stroke-dasharray", (d) => (d.type === "family" ? null : d.type === "kin" ? "1 6" : "4 5"))
    .attr("stroke-linecap", "round")
    .attr("stroke-linejoin", "round")
    .style("pointer-events", "none")
    .style("opacity", (d) => (isLinkInDepth(d) ? 1 : 0));

  let chapterLinkLabels = null;
  if (chapterView) {
    chapterLinkLabels = chapterLabelsLayer
      .selectAll("g.chapter-link-label")
      .data(
        (() => {
          const byPair = new Map();
          drawableLinks.forEach((link) => {
            // Also those hidden for now: selecting somebody shows them
            const pair = chapterPairKey(link);
            if (!pair || pair === "|") return;
            const group = byPair.get(pair) || { links: [], anchor: null };
            group.links.push(link);
            if (!group.anchor || (link.type === "family" && group.anchor.type !== "family")) {
              group.anchor = link;
            }
            byPair.set(pair, group);
          });
          const chosen = [];
          byPair.forEach((group) => {
            const pairLinks = group.anchor?._chapterPairLinks || group.links;
            const directed = group.anchor?._chapterDirected || directedChapterRoles(pairLinks, data.nodes);
            if (directed && group.anchor) {
              const near = (personId) =>
                barePersonId(linkEnds(group.anchor).sourceId) === barePersonId(personId) ? 0.18 : 0.82;
              [
                { personId: directed.fromId, role: directed.fromRole },
                { personId: directed.toId, role: directed.toRole },
              ].forEach((entry) => {
                if (!entry.role) return;
                chosen.push({
                  source: group.anchor.source,
                  target: group.anchor.target,
                  _chapterPathLink: group.anchor,
                  _chapterPairLinks: group.links,
                  _chapterLabelLines: [entry.role],
                  _chapterAlong: near(entry.personId),
                  _chapterPreferAbove: true,
                });
              });
              return;
            }
            const label = chapterPairLabel(pairLinks);
            if (!label || !group.anchor) return;
            group.anchor._chapterLabelLines = inLines(label);
            group.anchor._chapterPairLinks = group.links;
            chosen.push(group.anchor);
          });
          return chosen;
        })()
      )
      .enter()
      .append("g")
      .attr("class", "chapter-link-label")
      .style("pointer-events", "none");
    chapterLinkLabels.each(function (link) {
      const lines = link._chapterLabelLines || inLines(chapterPairLabel(link._chapterPairLinks || [link]));
      const group = d3.select(this);
      const text = group
        .append("text")
        .attr("class", "chapter-link-label-text")
        .attr("text-anchor", "middle");
      lines.forEach((line, index) => {
        text
          .append("tspan")
          .attr("x", 0)
          .attr("dy", index === 0 ? 0 : "1.15em")
          .text(line);
      });
      const box = text.node()?.getBBox?.();
      if (box) {
        // Center the pill on the placement point. SVG text otherwise sits
        // on its baseline, which pulls every label above its line.
        const cx = box.x + box.width / 2;
        const cy = box.y + box.height / 2;
        text.attr("transform", `translate(${-cx},${-cy})`);
        group
          .insert("rect", "text")
          .attr("class", "chapter-link-label-bg")
          .attr("x", box.x - cx - 4)
          .attr("y", box.y - cy - 2)
          .attr("width", box.width + 8)
          .attr("height", box.height + 4)
          .attr("rx", 4);
      }
    });
  }

  const frame = chapterView && !isLayeredLayout(layoutMode) && data.nodes.length <= ARRANGED_MAX ? visibleStageFrame() : null;
  if (frame) {
    const room = { width: frame.box.width - 48, height: frame.bottom - frame.top - 24 };
    const placed = arrangeCast(data.nodes, room, chapterArrangement, isLinkInDepth);
    data.nodes.forEach((n) => {
      const spot = placed.spots.get(n.id);
      Object.assign(n, { x: spot.x, y: spot.y, targetX: spot.x, homeX: spot.x, homeY: spot.y, homeTargetX: spot.x });
    });
    homeAlong = placed.along;
    homeTextBoxes = placed.boxes;
  }

  const node = nodesLayer
    .selectAll("g")
    .data(data.nodes)
    .enter()
    .append("g")
    .attr("class", "node")
    .call(drag(simulation));

  const labelRoot = labelsLayer
    .selectAll("g.node-label-root")
    .data(data.nodes)
    .enter()
    .append("g")
    .attr("class", "node-label-root");

  const labelGroup = labelRoot.append("g").attr("class", "node-label-group");
  const labelBelow = isLayeredLayout(layoutMode);

  labelGroup
    .append("rect")
    .attr("class", "node-label-bg")
    .attr("rx", labelBelow ? 6 : 5)
    .attr("ry", labelBelow ? 6 : 5);

  labelGroup
    .append("text")
    .attr("class", "node-label")
    .attr("text-anchor", labelBelow ? "middle" : "start")
    .attr("x", labelBelow ? 0 : 14)
    .attr("y", labelBelow ? 26 : 4)
    .text((d) => d.name);

  labelGroup
    .append("text")
    .attr("class", "node-year")
    .attr("text-anchor", labelBelow ? "middle" : "start")
    .attr("x", labelBelow ? 0 : 14)
    .attr("y", labelBelow ? 40 : 18)
    .text((d) => nodeSecondaryLabel(d));

  resizeNodeLabelBackground(labelGroup);

  // Invisible fat hit target under the visible circle (≈44px on phone)
  node
    .append("circle")
    .attr("class", "node-hit")
    .attr("r", coarseHits ? 22 : 16);

  node
    .append("circle")
    .attr("r", isLayeredLayout(layoutMode) ? 11 : 9)
    .attr("fill", (d) => nodeSexFill(d.sex))
    .attr("stroke", "var(--node-stroke)")
    .attr("stroke-width", isLayeredLayout(layoutMode) ? 2.4 : 2);

  node
    .append("text")
    .attr("x", -6)
    .attr("y", 4)
    .attr("class", "cross")
    .text((d) => (deathKnownOnGraph(d) ? "✝" : ""));

  if (currentNarrativeTime) {
    const markDead = (d) => {
      const info = ageAtNarrative(d, currentNarrativeTime);
      return info?.kind === "dead";
    };
    node.classed("is-dead-at-time", markDead);
    labelRoot.classed("is-dead-at-time", markDead);
  }

  const tooltip = d3
    .select("body")
    .append("div")
    .attr("class", "tooltip")
    .style("position", "absolute")
    .style("padding", "10px")
    .style("display", "none");

  node
    .on("mouseenter.hover", (event, d) => {
      applyNodeHoverPreview(d, tooltip, event);
    })
    .on("mousemove.hover", (event, d) => {
      if (
        !isPinnedNode(d.id) &&
        !(lastFocusedNode && d.id !== lastFocusedNode.id)
      ) {
        return;
      }
      placeTooltipAtPointer(tooltip, event);
    })
    .on("mouseleave.hover", () => {
      endFocusedPairHover(tooltip);
    });

  // Pointer left the neighbor onto link-hit / backdrop / chrome — mouseleave on
  // the node alone is unreliable because fat link-hits sit under the cursor path.
  svg.on("mousemove.pairGuard", (event) => {
    guardFocusedPairHover(tooltip, event);
  });
  svg.on("mouseleave.hoverClear", () => {
    endFocusedPairHover(tooltip);
  });
  // Backdrop is under nodes/links; moving onto empty graph must clear the flyout
  d3.select(zoomRoot.node())
    .select(".graph-backdrop")
    .on("mousemove.pairGuard", (event) => {
      guardFocusedPairHover(tooltip, event);
    })
    .on("mouseenter.pairGuard", (event) => {
      guardFocusedPairHover(tooltip, event);
    });

  // Touch: short tap = focus; one-finger hold = mouse hover preview; move = pan/zoom
  const LONG_PRESS_MS = 420;
  const TOUCH_MOVE_PX = 14;
  let touchTimer = null;
  let touchStart = null;
  let touchLongPressed = false;
  let touchMoved = false;
  let touchSuppressClick = false;

  const clearTouchTimer = () => {
    if (touchTimer) clearTimeout(touchTimer);
    touchTimer = null;
  };

  node
    .on("touchstart.interact", (event, d) => {
      if (event.touches && event.touches.length > 1) {
        if (touchLongPressed) clearHoverPreview(tooltip);
        clearTouchTimer();
        touchStart = null;
        touchLongPressed = false;
        touchMoved = false;
        return;
      }
      const t = event.touches[0];
      touchStart = { x: t.clientX, y: t.clientY, id: d.id, pageX: t.pageX, pageY: t.pageY };
      touchLongPressed = false;
      touchMoved = false;
      touchSuppressClick = false;
      clearTouchTimer();
      touchTimer = setTimeout(() => {
        if (!touchStart || touchStart.id !== d.id) return;
        touchLongPressed = true;
        touchSuppressClick = true;
        applyNodeHoverPreview(d, tooltip, {
          pageX: touchStart.pageX,
          pageY: touchStart.pageY,
          clientX: touchStart.x,
          clientY: touchStart.y,
          touches: event.touches,
          type: "touchstart",
        });
      }, LONG_PRESS_MS);
    })
    .on("touchmove.interact", (event) => {
      if (!touchStart) return;
      if (event.touches && event.touches.length > 1) {
        if (touchLongPressed) clearHoverPreview(tooltip);
        clearTouchTimer();
        touchStart = null;
        touchLongPressed = false;
        touchMoved = true;
        return;
      }
      const t = event.touches[0];
      if (
        Math.hypot(t.clientX - touchStart.x, t.clientY - touchStart.y) >
        TOUCH_MOVE_PX
      ) {
        touchMoved = true;
        clearTouchTimer();
        if (touchLongPressed) {
          clearHoverPreview(tooltip);
          touchLongPressed = false;
        }
        touchStart = null;
      }
    })
    .on("touchend.interact", (event, d) => {
      clearTouchTimer();
      const wasLong = touchLongPressed;
      const wasTap = Boolean(touchStart) && !touchMoved && !wasLong;
      touchStart = null;
      touchLongPressed = false;
      touchMoved = false;

      if (wasLong) {
        // Hold = hover while pressed; release brings in the person's family core
        event.preventDefault();
        clearHoverPreview(tooltip);
        cancelHoverRestore();
        focusNode(d, { arrange: false });
        showFamilyCore(d.id);
        touchSuppressClick = true;
        setTimeout(() => {
          touchSuppressClick = false;
        }, 400);
        return;
      }

      if (wasTap && !nodeDragMoved) {
        if (isSelectionPinned() && !isPinnedNode(d.id)) {
          event.preventDefault();
          return;
        }
        // Prevent iOS ghost click; handle tap directly
        event.preventDefault();
        event.stopPropagation();
        touchSuppressClick = true;
        setTimeout(() => {
          touchSuppressClick = false;
        }, 400);
        cancelHoverRestore();
        focusNode(d);
      }
    })
    .on("touchcancel.interact", () => {
      clearTouchTimer();
      if (touchLongPressed) clearHoverPreview(tooltip);
      touchStart = null;
      touchLongPressed = false;
      touchMoved = false;
    });

  node.on("click", (event, d) => {
    if (touchSuppressClick) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    // d3-drag marks defaultPrevented when a real drag happened
    if (event.defaultPrevented || nodeDragMoved) return;
    // Second click of a double-click — let dblclick.nucleus handle it
    if (event.detail > 1) {
      event.stopPropagation();
      return;
    }
    event.stopPropagation();

    const runFocus = (options) => {
      nodeClickTimer = null;
      cancelHoverRestore();
      focusNode(d, options);
    };

    // Already on this node: defer so a quick second click can become nucleus
    // without focusNode() resetting focusScope to "depth" first.
    if (lastFocusedNode?.id === d.id) {
      clearTimeout(nodeClickTimer);
      nodeClickTimer = setTimeout(() => {
        runFocus({ arrange: false });
        showFamilyCore(d.id);
      }, NODE_CLICK_DELAY_MS);
      return;
    }

    clearTimeout(nodeClickTimer);
    runFocus({ redraw: false, arrange: false });
    // The view and the people move then: wait, or the second click of a double-click would miss
    nodeClickTimer = setTimeout(() => {
      nodeClickTimer = null;
      showFamilyCore(d.id);
    }, NODE_CLICK_DELAY_MS);
  });

  // Double-click → family nucleus (parents / children / siblings) on the graph
  node.on("dblclick.nucleus", (event, d) => {
    event.preventDefault();
    event.stopPropagation();
    clearTimeout(nodeClickTimer);
    nodeClickTimer = null;
    if (nodeDragMoved) return;
    cancelHoverRestore();
    activeHover = null;
    d3.selectAll("body > .tooltip, .tooltip").style("display", "none");
    // Same toggle as the sheet button: 2nd double-click returns to neighborhood
    if (focusScope === "nucleus" && lastFocusedNode?.id === d.id) {
      focusScope = "depth";
      nucleusKind = "all";
      lastFocusedNode =
        allNodes.find((n) => n.id === d.id) ||
        (window.allNodes || []).find((n) => n.id === d.id) ||
        d;
      hideCharacterSheet({ refit: false });
      syncDrawnPeople();
      emphasizeFocusedNode(d.id, {
        raiseId: d.id,
        duration: 200,
        raise: true,
      });
      applyFocusNeighborSpread(d.id, { animate: false });
      syncFocusChip();
      return;
    }
    activateFamilyNucleus(d.id, "all");
  });

  const pathByLink = new Map();
  link.each(function (datum) {
    pathByLink.set(datum, this);
  });
  const labelPath = (label) => pathByLink.get(label._chapterPathLink || label);

  // Runs on every animation frame: keep it to one cheap update per element.
  redrawGraphGeometry = ({ hiddenLabels = true } = {}) => {
    link.attr("d", linkPath);
    linkHit.attr("d", linkPath);
    node.attr("transform", (d) => `translate(${d.x},${d.y})`);
    labelRoot.attr("transform", (d) => `translate(${d.x},${d.y})`);
    chapterLinkLabels?.each(function (d) {
      if (!hiddenLabels && !chapterLinkLabelVisible(d)) return;
      const transform = chapterLinkLabelTransform(d, labelPath(d));
      if (transform) this.setAttribute("transform", transform);
    });
  };
  redrawGraphGeometry();
  relabelGraphLinks = () => {};
  if (chapterLinkLabels) {
    const samplePath = (path, along) => {
      try {
        const len = path?.getTotalLength() || 0;
        if (!(len > 0)) return null;
        const at = Math.max(0, Math.min(len, len * along));
        const point = path.getPointAtLength(at);
        const ahead = path.getPointAtLength(Math.min(len, at + 2));
        return {
          x: point.x,
          y: point.y,
          tx: ahead.x - point.x,
          ty: ahead.y - point.y,
          len,
        };
      } catch (_) {
        return null;
      }
    };
    relabelGraphLinks = () => {
      link.attr("d", linkPath);
      labelsForEvent = isEventView();
      if (homeAlong && !labelsForEvent) {
        homeAlong.forEach((along, label) => (label._chapterLabelPlace = { along, dx: 0, dy: 0, scale: 1 }));
        return;
      }
      // Hidden people and links are not in the way
      const there = (id) => !labelsForEvent || activeNarrativeCast?.has(id);
      const drawn = (l) => there(linkEnds(l).sourceId) && there(linkEnds(l).targetId) && (labelsForEvent || isLinkInDepth(l));
      placeChapterLinkLabels(
        chapterLinkLabels && chapterLinkLabels.filter((label) => drawn(label._chapterPathLink || label)),
        data.nodes.filter((n) => there(n.id)),
        linkEndNode,
        (label, along) => samplePath(labelPath(label), along),
        [...pathByLink].filter(([datum]) => drawn(datum)).map(([datum, path]) => ({
          link: datum,
          sample: (along) => samplePath(path, along),
        }))
      );
    };
    relabelGraphLinks();
    redrawGraphGeometry();
    syncChapterLinkLabelVisibility();
  }

  simulation.on("tick", () => {
    if (focusFanActive) {
      // Fan layout owns positions; don't fight the tween / freeze
      redrawGraphGeometry();
      return;
    }
    if (chapterView && !isLayeredLayout(layoutMode)) {
      data.nodes.forEach((d) => {
        d.x = Math.max(28, Math.min(width - 28, d.x));
        d.y = Math.max(48, Math.min(height - 48, d.y));
      });
    } else if (isLayeredLayout(layoutMode)) {
      data.nodes.forEach((d) => {
        const targetY = layeredY(d) + (d.focusYOffset || 0);
        d.y += (targetY - d.y) * 0.35;
        d.x = Math.max(
          margin.left + 24,
          Math.min(margin.left + layoutWidth - 24, d.x)
        );
      });
    } else {
      data.nodes.forEach((d) => {
        d.x = Math.max(24, Math.min(margin.left + layoutWidth + margin.right, d.x));
        d.y = Math.max(24, Math.min(height - 24, d.y));
      });
    }

    redrawGraphGeometry();
  });

  // No auto-zoom — user pans / pinches / uses +/- controls. Snapshot homes only.
  let didSnapshotHomes = false;
  simulation.on("end", () => {
    try {
      data.nodes.forEach((n) => {
        if (n.homeX == null || !didSnapshotHomes) {
          n.homeX = n.x;
          n.homeY = n.y;
          n.homeTargetX = n.targetX != null ? n.targetX : n.x;
        }
        n.focusYOffset = 0;
      });
      didSnapshotHomes = true;
      focusFanActive = false;
      clearFocusLinkLanes();
      if (lastFocusedNode?.id) {
        applyFocusNeighborSpread(lastFocusedNode.id, { animate: false });
        emphasizeFocusedNode(lastFocusedNode.id, {
          raiseId: lastFocusedNode.id,
          duration: 0,
          raise: true,
        });
      } else {
        showChapterInView(data.nodes, width, height);
      }
    } catch (_) {
      /* ignore */
    }
  });

  // The view goes to the selected person when there is one, otherwise to the event or the chapter
  focusToFrame = data.nodes.some((n) => n.id === lastFocusedNode?.id) ? lastFocusedNode.id : null;
  if (focusToFrame) {
    requestAnimationFrame(() => {
      // Whoever asked for the new graph usually arranges it at once
      if (focusToFrame && focusToFrame === lastFocusedNode?.id) applyFocusNeighborSpread(focusToFrame, { animate: false });
    });
  } else {
    requestAnimationFrame(() => showChapterInView(data.nodes, width, height));
  }

  enrichLinkTooltips();
  node.classed("is-kin-bridge", (d) => Boolean(d.kinBridge));
  labelRoot.classed("is-kin-bridge", (d) => Boolean(d.kinBridge));
  syncKinControl();
  if (isSelectionPinned()) restorePersistentEmphasis();
}

function linkEnds(link) {
  return {
    sourceId: typeof link.source === "object" ? link.source.id : link.source,
    targetId: typeof link.target === "object" ? link.target.id : link.target,
  };
}

/**
 * Immediate family nucleus: ego + spouse / parents / children / siblings
 * (Parent / Spouse / Sibling edges only — no ASSO).
 * @param {"all"|"parents"|"children"|"siblings"} kind
 */
function familyNucleusIds(nodeId, kind = nucleusKind, links = allLinks) {
  const ids = new Set([nodeId]);
  const wantParents = kind === "all" || kind === "parents";
  const wantChildren = kind === "all" || kind === "children";
  const wantSiblings = kind === "all" || kind === "siblings";
  const wantSpouse = kind === "all";

  links.forEach((link) => {
    if (link.type !== "family") return;
    const { sourceId, targetId } = linkEnds(link);
    if (link.relation === "Spouse" && wantSpouse) {
      if (sourceId === nodeId) ids.add(targetId);
      if (targetId === nodeId) ids.add(sourceId);
      return;
    }
    if (link.relation === "Parent") {
      // source = parent, target = child
      if (wantParents && targetId === nodeId) ids.add(sourceId);
      if (wantChildren && sourceId === nodeId) ids.add(targetId);
      return;
    }
    if (link.relation === "Sibling" && wantSiblings) {
      if (sourceId === nodeId) ids.add(targetId);
      if (targetId === nodeId) ids.add(sourceId);
    }
  });
  return ids;
}

function makeNucleusLinkKeep(ids, kind = nucleusKind) {
  return (link) => {
    if (link.type !== "family") return false;
    const { sourceId, targetId } = linkEnds(link);
    if (!ids.has(sourceId) || !ids.has(targetId)) return false;
    if (kind === "parents" || kind === "children") {
      return link.relation === "Parent";
    }
    if (kind === "siblings") return link.relation === "Sibling";
    return link.relation === "Parent" || link.relation === "Sibling" || link.relation === "Spouse";
  };
}

function neighborIdsFor(nodeId) {
  if (focusScope === "nucleus") return familyNucleusIds(nodeId);
  const kin = kinSelection();
  return kin ? kinNodeIds(nodeId, kin) : hoverStarNodeIds(nodeId);
}

function focusedLinkKeep(nodeId) {
  if (focusScope === "nucleus") {
    const ids = familyNucleusIds(nodeId);
    return makeNucleusLinkKeep(ids);
  }
  const kin = kinSelection();
  return kin ? makeKinLinkKeep(nodeId, kin) : makeHoverStarLinkKeep(nodeId);
}

function isSelectionPinned() {
  return Boolean(lastFocusedNode || lastFocusedLink);
}

function isPinnedNode(id) {
  if (!isSelectionPinned()) return true;
  if (lastFocusedNode) return neighborIdsFor(lastFocusedNode.id).has(id);
  if (lastFocusedLink) {
    const { sourceId, targetId } = linkEnds(lastFocusedLink);
    return id === sourceId || id === targetId;
  }
  return true;
}

function isPinnedLink(link) {
  if (!isSelectionPinned()) return true;
  if (lastFocusedNode) {
    return focusedLinkKeep(lastFocusedNode.id)(link);
  }
  if (lastFocusedLink) {
    const a = linkEnds(lastFocusedLink);
    const e = linkEnds(link);
    return (
      (e.sourceId === a.sourceId && e.targetId === a.targetId) ||
      (e.sourceId === a.targetId && e.targetId === a.sourceId)
    );
  }
  return true;
}

function linkKeepBetween(aId, bId) {
  return (l) => {
    const e = linkEnds(l);
    return (
      (e.sourceId === aId && e.targetId === bId) ||
      (e.sourceId === bId && e.targetId === aId)
    );
  };
}

/** Any graph edge (family or ASSO) between two characters. */
function findAnyLinkBetween(aId, bId, links = allLinks) {
  return (
    links.find((l) => {
      const { sourceId, targetId } = linkEnds(l);
      return (
        (sourceId === aId && targetId === bId) ||
        (sourceId === bId && targetId === aId)
      );
    }) || null
  );
}

function emphasizeNodePair(aId, bId, { duration = 80, raise = false } = {}) {
  const keep = linkKeepBetween(aId, bId);
  emphasizeGraph({
    nodeIds: new Set([aId, bId]),
    linkKeep: keep,
    egoId: bId,
    raiseId: bId,
    duration,
    raise,
    // Pair hover should show the connecting edge even if depth-filtered
    revealKeptLinks: true,
    pairHighlight: true,
    faintOthers: !isSelectionPinned(),
  });
}

/** Coarse pointer (phones) — larger hit targets, touch-first gestures. */
function isCoarsePointer() {
  try {
    return (
      (window.matchMedia && window.matchMedia("(pointer: coarse)").matches) ||
      (window.matchMedia && window.matchMedia("(hover: none)").matches) ||
      ("ontouchstart" in window && window.innerWidth <= 900)
    );
  } catch (_) {
    return false;
  }
}

function pointerPageXY(event) {
  const src = event?.sourceEvent || event;
  const touch = src?.touches?.[0] || src?.changedTouches?.[0];
  if (touch) {
    return { pageX: touch.pageX, pageY: touch.pageY, clientX: touch.clientX, clientY: touch.clientY };
  }
  return {
    pageX: src?.pageX ?? 0,
    pageY: src?.pageY ?? 0,
    clientX: src?.clientX ?? 0,
    clientY: src?.clientY ?? 0,
  };
}

/** Place tooltip near pointer; on touch, prefer above the finger. */
function placeTooltipAtPointer(tooltip, event, { above = false } = {}) {
  if (!tooltip || !event) return;
  const p = pointerPageXY(event);
  const el = typeof tooltip.node === "function" ? tooltip.node() : null;
  const tipW = el?.offsetWidth || 280;
  const tipH = el?.offsetHeight || 80;
  let left = p.pageX + 10;
  let top = p.pageY + 10;
  if (above) {
    left = Math.max(8, Math.min(window.innerWidth - tipW - 8, p.pageX - tipW / 2));
    top = Math.max(8, p.pageY - tipH - 18);
  } else {
    left = Math.max(8, Math.min(window.innerWidth - tipW - 8, left));
    top = Math.max(8, Math.min(window.innerHeight - tipH - 8, top));
  }
  tooltip.style("top", `${top}px`).style("left", `${left}px`);
}

/**
 * Free hover: only the edges that touch this node (star), not the whole depth ball.
 * Avoids lighting up “other people’s” family links among relatives.
 */
function makeHoverStarLinkKeep(nodeId) {
  return (link) => {
    const { sourceId, targetId } = linkEnds(link);
    if (sourceId !== nodeId && targetId !== nodeId) return false;
    if (link.type === "family") {
      if (graphFilters.linkKind === "other") return false;
    } else if (
      graphFilters.linkKind !== "all" &&
      graphFilters.linkKind !== "other"
    ) {
      // blood default: still show ego ASSO on hover preview
    }
    return true;
  };
}

function hoverStarNodeIds(nodeId) {
  const ids = new Set([nodeId]);
  (allLinks || []).forEach((link) => {
    const { sourceId, targetId } = linkEnds(link);
    if (sourceId !== nodeId && targetId !== nodeId) return;
    // Respect kind filter for family vs ASSO; ASSO of ego always allowed on hover
    if (link.type === "family") {
      if (graphFilters.linkKind === "other") return;
    } else if (
      graphFilters.linkKind !== "all" &&
      graphFilters.linkKind !== "other"
    ) {
      // blood default: still show ego ASSO on hover preview
    }
    ids.add(sourceId === nodeId ? targetId : sourceId);
  });
  return ids;
}

function emphasizeHoverStar(
  nodeId,
  { raiseId = null, duration = 80, raise = false } = {}
) {
  const keep = makeHoverStarLinkKeep(nodeId);
  emphasizeGraph({
    nodeIds: hoverStarNodeIds(nodeId),
    linkKeep: keep,
    egoId: nodeId,
    raiseId,
    duration,
    raise,
    revealKeptLinks: true,
    snapLinks: true,
  });
}

/**
 * Same visual as mouseenter on a node (neighborhood / pair + tooltip).
 * Used by desktop hover and one-finger long-press on touch.
 */
function applyNodeHoverPreview(d, tooltip, event) {
  if (!d) return false;
  cancelHoverRestore();
  // Focused character: hovering anyone shows the relation (direct or kinship path)
  if (lastFocusedNode && d.id !== lastFocusedNode.id && !lastFocusedLink) {
    applyPinnedNodePairHover(lastFocusedNode.id, d, tooltip, event);
    return true;
  }
  pairHoverNeighborId = null;
  if (!isPinnedNode(d.id)) return false;
  activeHover = { kind: "node", id: d.id };
  showPersonHoverTooltip(d, tooltip, event);
  if (!isSelectionPinned()) {
    // Star of this node only — not the full kinship ball
    emphasizeHoverStar(d.id, {
      raiseId: null,
      duration: 80,
      raise: false,
    });
  } else if (lastFocusedNode && d.id === lastFocusedNode.id) {
    // Hovering ego itself: keep focus neighborhood, just show its card
    restorePersistentEmphasis();
  }
  return true;
}

function applyLinkHoverPreview(d, tooltip, event) {
  if (!d || !isPinnedLink(d)) return false;
  const key = `${linkEnds(d).sourceId}→${linkEnds(d).targetId}`;
  const now = Date.now();
  if (linkHoverThrottle.key === key && now - linkHoverThrottle.at < 60) return false;
  linkHoverThrottle.key = key;
  linkHoverThrottle.at = now;
  cancelHoverRestore();
  const { sourceId, targetId } = linkEnds(d);
  const source = allNodes.find((n) => n.id === sourceId);
  const target = allNodes.find((n) => n.id === targetId);
  if (!source || !target) return false;
  activeHover = { kind: "link", key: `${sourceId}→${targetId}` };
  showLinkHoverTooltip(d, tooltip, event);
  emphasizeNodePair(sourceId, targetId, { duration: 100, raise: false });
  return true;
}

/** The line behind what was touched: itself, or that of a text. */
const drawnLink = (d) => d._chapterPathLink || d;

/** Keep a link highlighted, with what it means. The same one again lets it go. */
function holdLink(d, tooltip, event) {
  const ends = linkEnds(d);
  if (heldLink && linkKeepBetween(...heldLink)(d)) return letGoLink();
  cancelHoverRestore();
  activeHover = null;
  lastFocusedLink = null;
  heldLink = [ends.sourceId, ends.targetId];
  showLinkHoverTooltip(d, tooltip);
  placeTooltipBeside(tooltip, heldLink, event);
  emphasizeNodePair(...heldLink, { duration: 120, raise: false });
}

/** A click on an empty spot: one step back at a time. */
function leaveSelection() {
  if (heldLink) letGoLink();
  else clearGraphSelection();
}

/** Beside what it explains: the two people and the text of their link stay in sight. */
function placeTooltipBeside(tooltip, [a, b], event) {
  const el = tooltip.node();
  const isOf = (d) => d.id === a || d.id === b;
  const boxes = [
    ...d3.selectAll(".node-label-root, .node").filter(isOf).nodes(),
    ...d3.selectAll("g.chapter-link-label").filter((d) => linkKeepBetween(a, b)(d)).nodes(),
  ].map((node) => node.getBoundingClientRect());
  const { offsetWidth: width, offsetHeight: height } = el;
  const from = pointerPageXY(event);
  const across = Math.max(8, window.innerWidth - width - 8);
  const down = Math.max(8, window.innerHeight - height - 8);
  let best = null;
  for (let i = 0; i <= 12; i += 1) {
    for (const left of [8, (8 + across) / 2, across]) {
      const top = 8 + ((down - 8) * i) / 12;
      const covered = boxes.reduce((sum, box) => {
        const wide = Math.min(left + width, box.right + 8) - Math.max(left, box.left - 8);
        const high = Math.min(top + height, box.bottom + 8) - Math.max(top, box.top - 8);
        return sum + (wide > 0 && high > 0 ? wide * high : 0);
      }, 0);
      const cost = covered + Math.hypot(left + width / 2 - from.pageX, top + height / 2 - from.pageY) / 10;
      if (!best || cost < best.cost) best = { left, top, cost };
    }
  }
  tooltip.style("left", `${best.left}px`).style("top", `${best.top}px`);
}

function letGoLink() {
  heldLink = null;
  activeHover = null;
  cancelHoverRestore();
  d3.selectAll(".tooltip").style("display", "none");
  restorePersistentEmphasis();
}

function clearHoverPreview(tooltip) {
  if (
    activeHover?.kind === "node" ||
    activeHover?.kind === "pair" ||
    activeHover?.kind === "link"
  ) {
    activeHover = null;
  }
  if (tooltip) tooltip.style("display", "none");
  scheduleHoverRestore();
}

/** Leave a hovered neighbor while focused → hide flyout + restore ego view. */
function endFocusedPairHover(tooltip) {
  const hadPair = Boolean(pairHoverNeighborId);
  pairHoverNeighborId = null;
  clearHoverPreview(tooltip);
  if (!lastFocusedNode || lastFocusedLink) return;
  cancelHoverRestore();
  activeHover = null;
  if (hadPair || lastFocusedNode) restorePersistentEmphasis();
}

/**
 * Reliable clear: mouseleave on nodes is often stolen by fat link-hits.
 * While a character is focused and a flyout is open, any pointer position not over
 * its neighbor or its link (nor over another node, which replaces the hover) closes it.
 */
function guardFocusedPairHover(tooltip, event) {
  const onLink = activeHover?.kind === "link";
  if ((!pairHoverNeighborId && !onLink) || !lastFocusedNode || lastFocusedLink) return;
  const src = event?.sourceEvent || event;
  const x = src?.clientX;
  const y = src?.clientY;
  if (x == null || y == null) return;
  const el = document.elementFromPoint(x, y);
  const nodeEl = el?.closest?.("g.node");
  if (nodeEl) {
    const id = d3.select(nodeEl).datum()?.id;
    if (id === pairHoverNeighborId) return;
    // Different node (including ego): mouseenter handler switches the preview
    return;
  }
  const linkEl = onLink && el?.closest?.("path.link-hit, g.chapter-link-label");
  if (linkEl) {
    const { sourceId, targetId } = linkEnds(drawnLink(d3.select(linkEl).datum()));
    if (activeHover.key === `${sourceId}→${targetId}`) return;
  }
  endFocusedPairHover(tooltip);
}

function personNicknamesList(person) {
  const raw = [];
  if (Array.isArray(person?.nicknames) && person.nicknames.length) {
    raw.push(...person.nicknames);
  } else if (person?.nickname) {
    raw.push(
      ...String(person.nickname)
        .split(/\s*·\s*/)
        .filter(Boolean)
    );
  }
  const seen = new Set();
  const out = [];
  for (const n of raw) {
    const label = String(n || "")
      .replace(/\s+/g, " ")
      .trim();
    if (!label) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(label);
  }
  return out;
}

function showPersonHoverTooltip(person, tooltip, event) {
  if (!person || !tooltip) return;
  const t = window.t || ((k) => k);
  const yearLabel = shownBirthYear(person) || "?";
  const nicks = personNicknamesList(person);
  const nickHtml = nicks.length
    ? `<div class="tooltip-aka"><span class="tooltip-aka-label">${escapeHtmlGlobal(
        nicks.length === 1 ? t("nickname") : t("nicknames")
      )}</span> ${escapeHtmlGlobal(nicks.join(" · "))}</div>`
    : "";
  const occ = person.occupation
    ? `<div class="tooltip-occ">${escapeHtmlGlobal(person.occupation)}</div>`
    : "";
  tooltip.style("display", "block");
  tooltip.html(
    `<strong>${escapeHtmlGlobal(person.name || "")}</strong>${nickHtml}${occ}<div>${escapeHtmlGlobal(
      t("birth")
    )}: ${escapeHtmlGlobal(yearLabel)}</div>`
  );
  if (event) placeTooltipAtPointer(tooltip, event, { above: isTouchLikeEvent(event) });
}

function showLinkHoverTooltip(link, tooltip, event) {
  if (!link || !tooltip) return;
  const { sourceId, targetId } = linkEnds(link);
  const source = allNodes.find((n) => n.id === sourceId);
  const target = allNodes.find((n) => n.id === targetId);
  if (!source || !target) return;
  const t = window.t || ((k) => k);
  const reverseLink = allLinks.find((l) => {
    const e = linkEnds(l);
    return e.sourceId === targetId && e.targetId === sourceId;
  });
  const phrasesHtml = formatLinkRelationHeaderHtml(
    link,
    reverseLink,
    source,
    target,
    t
  );
  const evidenceHtml = formatRelationEvidenceHtml(link, reverseLink);
  tooltip.style("display", "block").html(`${phrasesHtml}${evidenceHtml}`);
  if (event) placeTooltipAtPointer(tooltip, event, { above: isTouchLikeEvent(event) });
}

function isTouchLikeEvent(event) {
  const src = event?.sourceEvent || event;
  return Boolean(
    src?.touches?.length ||
      src?.changedTouches?.length ||
      src?.pointerType === "touch" ||
      src?.type?.startsWith?.("touch")
  );
}

/**
 * While a character is focused, hovering another node highlights the pair and
 * their direct edge. A multi-hop kinship is spelled out in the tooltip only:
 * edges between other people never light up.
 */
function applyPinnedNodePairHover(focusedId, hoveredNode, tooltip, event) {
  const hoveredId = hoveredNode.id;
  pairHoverNeighborId = hoveredId;
  const t = window.t || ((k) => k);
  const link = findAnyLinkBetween(focusedId, hoveredId);
  if (link && link.type !== "kin") {
    const { sourceId, targetId } = linkEnds(link);
    activeHover = {
      kind: "pair",
      ids: [focusedId, hoveredId],
      key: `${sourceId}→${targetId}`,
    };
    emphasizeNodePair(focusedId, hoveredId, { duration: 100, raise: true });
    showLinkHoverTooltip(link, tooltip, event);
    return;
  }

  const blood = describeBloodRelation(
    focusedId,
    hoveredId,
    t
  );
  if (blood) {
    activeHover = { kind: "pair", ids: [focusedId, hoveredId] };
    emphasizeNodePair(focusedId, hoveredId, { duration: 100, raise: true });
    const phrases = [
      blood.forwardPhraseHtml,
      blood.reversePhraseHtml,
      blood.also?.forwardPhraseHtml,
      blood.also?.reversePhraseHtml,
    ].filter(Boolean);
    let html = renderRelationPhraseListHtml(phrases);
    html += kinWayHtml(blood, t);
    tooltip.style("display", "block").html(html);
    if (event) {
      placeTooltipAtPointer(tooltip, event, { above: isTouchLikeEvent(event) });
    }
    return;
  }

  activeHover = { kind: "pair", ids: [focusedId, hoveredId] };
  emphasizeGraph({
    nodeIds: new Set([focusedId, hoveredId]),
    linkKeep: () => false,
    raiseId: hoveredId,
    duration: 100,
    raise: true,
  });
  const focused =
    allNodes.find((n) => n.id === focusedId) ||
    (window.allNodes || []).find((n) => n.id === focusedId);
  tooltip.style("display", "block").html(
    `<strong>${escapeHtml(focused?.name || "")}</strong> · <strong>${escapeHtml(
      hoveredNode.name || ""
    )}</strong><br><span class="muted">${escapeHtml(t("pairNoRelation"))}</span>`
  );
  if (event) {
    placeTooltipAtPointer(tooltip, event, { above: isTouchLikeEvent(event) });
  }
}

function syncHitPointerEvents(keepLink, locked, revealKeptLinks = false) {
  // Match emphasizeGraph: when a selection/hover set is active, only kept links
  const linkVisible = (l) => {
    if (revealKeptLinks || locked) return keepLink(l);
    return isLinkInDepth(l);
  };
  d3.selectAll(".link-hit")
    .classed("is-emphasized", (l) => keepLink(l) && linkVisible(l))
    .classed("is-dimmed", (l) => locked && !keepLink(l))
    .classed("is-depth-hidden", (l) => !linkVisible(l))
    .style("pointer-events", (l) => {
      if (!linkVisible(l)) return "none";
      return !locked || keepLink(l) ? "stroke" : "none";
    });
}

/** The other links in view while one is highlighted: they stay in sight, faintly, and can be touched. */
function othersInView(keepLink) {
  const isCast = (id) => activeNarrativeCast?.has(id);
  const isShown = isEventView() ? (l) => isCast(linkEnds(l).sourceId) && isCast(linkEnds(l).targetId) : isLinkInDepth;
  return (l) => !keepLink(l) && isShown(l);
}

function emphasizeGraph({
  nodeIds = null,
  linkKeep = null,
  egoId = null,
  raiseId = null,
  duration = 140,
  raise = true,
  revealKeptLinks = false,
  pairHighlight = false,
  snapLinks = false,
  faintOthers = false,
} = {}) {
  const isFaint = faintOthers && othersInView(linkKeep);
  // Passing over somebody of the event keeps the others hidden; selecting somebody does not
  if (!activeNarrativeCast?.size || isSelectionPinned()) graphSvg?.classed("is-event-view", false);
  const keepNode = nodeIds ? (id) => nodeIds.has(id) : () => true;
  const keepLink =
    linkKeep ||
    ((l) => {
      if (!nodeIds) return true;
      const { sourceId, targetId } = linkEnds(l);
      return keepNode(sourceId) && keepNode(targetId);
    });
  const locked = Boolean(nodeIds);
  // When isolating a hover/focus set, do NOT fall back to global isLinkInDepth
  // (that would keep every blood edge lit in "upto" with no ego / mode all).
  const linkVisible = (l) => {
    if (revealKeptLinks || locked) return keepLink(l);
    return isLinkInDepth(l);
  };
  const linkHot = (l) => keepLink(l) && linkVisible(l);
  const instantLinks = pairHighlight || snapLinks || locked;
  const selectedId = egoId || null;
  // Three levels while a character is hovered or focused:
  // the selected person, people linked to them, and everyone else.
  const nodeOpacity = (d) => {
    if (!locked) return 1;
    // Dimmed names and ages stay readable while the hovered pair stays in front.
    if (!keepNode(d.id)) return 0.48;
    if (selectedId && d.id !== selectedId) return 0.78;
    return 1;
  };

  d3.selectAll(".node, .node-label-root")
    .classed("is-emphasized", (d) => keepNode(d.id))
    .classed("is-ego", (d) => Boolean(selectedId) && d.id === selectedId)
    .classed("is-related", (d) => locked && keepNode(d.id) && d.id !== selectedId)
    .classed("is-dimmed", (d) => locked && !keepNode(d.id))
    .classed("is-locked-out", (d) => isSelectionPinned() && !keepNode(d.id))
    .interrupt()
    .transition()
    .duration(duration)
    .style("opacity", nodeOpacity);

  const linkSel = d3
    .selectAll(".link")
    .classed("is-emphasized", (l) => linkHot(l))
    .classed("is-pair-highlight", (l) => pairHighlight && linkHot(l))
    .classed("is-dimmed", (l) => locked && !keepLink(l))
    .classed("is-depth-hidden", (l) => !linkVisible(l))
    .interrupt();

  const applyLinkOpacity = (sel) =>
    sel
      .style("opacity", (l) => (linkHot(l) ? 1 : 0))
      .attr("opacity", (l) => (linkHot(l) ? 1 : 0))
      .attr("stroke-opacity", (l) => (linkHot(l) ? 1 : 0));

  if (instantLinks) {
    applyLinkOpacity(linkSel);
    if (!pairHighlight) {
      linkSel.classed("is-pair-highlight", false);
    }
  } else {
    linkSel.classed("is-pair-highlight", false);
    applyLinkOpacity(
      linkSel.transition().duration(duration)
    );
  }

  chapterLinkShown = linkHot;
  chapterLinkFaint = isFaint || null;
  syncChapterLinkLabelVisibility();

  d3.selectAll(".link-hit")
    .classed("is-pair-highlight", (l) => pairHighlight && linkHot(l))
    .classed("is-depth-hidden", (l) => !linkVisible(l))
    .attr("opacity", (l) => (linkVisible(l) ? 1 : 0));

  // dimmed hits must not capture hover/click while a selection is active
  syncHitPointerEvents(
    keepLink,
    locked || isSelectionPinned(),
    revealKeptLinks
  );
  d3.selectAll(".link, .link-hit").classed("is-faint", (l) => Boolean(isFaint) && isFaint(l));
  if (isFaint) {
    d3.selectAll(".link, .link-hit").filter(isFaint).classed("is-depth-hidden", false).classed("is-dimmed", false).attr("stroke-opacity", 1);
    d3.selectAll(".link-hit").filter(isFaint).style("pointer-events", "stroke");
  }

  if (raise) {
    // Raise inside each layer only: the layers themselves never change order
    // (links → circles → names → relation labels).
    d3.selectAll(".link")
      .filter((l) => linkHot(l))
      .raise();
    if (nodeIds) {
      const raiseKept = (selector) => {
        const kept = d3.selectAll(selector).filter(function (d) {
          // Re-inserting the node under the pointer fires mouseenter again
          return keepNode(d.id) && !this.matches(":hover");
        });
        kept.filter((d) => d.id !== raiseId).raise();
        kept.filter((d) => d.id === raiseId).raise();
      };
      raiseKept(".node");
      raiseKept(".node-label-root");
    }
  }
}

function cancelHoverRestore() {
  clearTimeout(hoverRestoreTimer);
  hoverRestoreTimer = null;
}

function scheduleHoverRestore() {
  cancelHoverRestore();
  hoverRestoreTimer = setTimeout(() => {
    hoverRestoreTimer = null;
    // Pointer moved to another node/link — keep that hover
    if (activeHover) return;
    restorePersistentEmphasis();
  }, 40);
}

function emphasizeFamilyNucleus(
  nodeId,
  { raiseId = nodeId, duration = 140, raise = true, kind = nucleusKind } = {}
) {
  const ids = familyNucleusIds(nodeId, kind);
  emphasizeGraph({
    nodeIds: ids,
    linkKeep: makeNucleusLinkKeep(ids, kind),
    egoId: nodeId,
    raiseId,
    duration,
    raise,
    // Nucleus edges must show even if the depth filter would hide them
    revealKeptLinks: true,
  });
}

/** Respect current focusScope (direct star vs family nucleus). */
function emphasizeFocusedNode(
  nodeId,
  { raiseId = nodeId, duration = 140, raise = true } = {}
) {
  if (focusScope === "nucleus") {
    emphasizeFamilyNucleus(nodeId, { raiseId, duration, raise });
    return;
  }
  const kin = lastFocusedNode?.id === nodeId ? kinSelection() : null;
  if (!kin) {
    // Only this person's own links
    emphasizeHoverStar(nodeId, { raiseId, duration, raise });
    return;
  }
  emphasizeGraph({
    nodeIds: kinNodeIds(nodeId, kin),
    linkKeep: makeKinLinkKeep(nodeId, kin),
    egoId: nodeId,
    raiseId,
    duration,
    raise,
    revealKeptLinks: true,
    snapLinks: true,
  });
}

function clearGraphEmphasis(duration = 160) {
  activeHover = null;
  graphSvg?.classed("is-event-view", false);
  d3.selectAll(".node, .node-label-root")
    .classed("is-dimmed", false)
    .classed("is-emphasized", false)
    .classed("is-ego", false)
    .classed("is-related", false)
    .classed("is-locked-out", false)
    .classed("is-event-cast", false)
    .interrupt()
    .transition()
    .duration(duration)
    .style("opacity", 1);
  d3.selectAll(".link, .link-hit")
    .classed("is-dimmed", false)
    .classed("is-emphasized", false)
    .classed("is-pair-highlight", false)
    .classed("is-locked-out", false)
    .classed("is-depth-hidden", (l) => !isLinkInDepth(l))
    .interrupt()
    .style("opacity", (l) => (isLinkInDepth(l) ? 1 : 0))
    .attr("opacity", (l) => (isLinkInDepth(l) ? 1 : 0))
    .attr("stroke-opacity", null);
  d3.selectAll(".link-hit").style("pointer-events", (l) =>
    isLinkInDepth(l) ? "stroke" : "none"
  );
  chapterLinkShown = null;
  chapterLinkFaint = null;
  d3.selectAll(".link, .link-hit").classed("is-faint", false);
  syncChapterLinkLabelVisibility();
  d3.selectAll(".node circle, .node text")
    .interrupt()
    .transition()
    .duration(duration)
    .style("opacity", null);
}

function restorePersistentEmphasis() {
  // Active hover preview wins — including pair/link preview while pinned
  if (activeHover?.kind === "link" && activeHover.key) {
    const [sourceId, targetId] = activeHover.key.split("→");
    emphasizeNodePair(sourceId, targetId, { duration: 80, raise: false });
    return;
  }
  if (activeHover?.kind === "pair" && activeHover.ids?.length === 2) {
    const [aId, bId] = activeHover.ids;
    if (activeHover.key || findAnyLinkBetween(aId, bId)) {
      emphasizeNodePair(aId, bId, { duration: 80, raise: false });
      return;
    }
    emphasizeGraph({
      nodeIds: new Set([aId, bId]),
      linkKeep: () => false,
      egoId: bId,
      raiseId: bId,
      duration: 80,
      raise: false,
    });
    return;
  }
  if (activeHover?.kind === "node" && !lastFocusedLink) {
    // Hovering the focused node itself (or free exploration): its direct star
    if (!isSelectionPinned()) {
      emphasizeHoverStar(activeHover.id, { duration: 80 });
      return;
    }
    if (activeHover.id === lastFocusedNode?.id) {
      emphasizeFocusedNode(activeHover.id, { duration: 80 });
      return;
    }
  }

  if (heldLink) {
    emphasizeNodePair(...heldLink, { duration: 120, raise: false });
    return;
  }

  if (lastFocusedNode) {
    const id = lastFocusedNode.id;
    lastFocusedNode = allNodes.find((n) => n.id === id) || lastFocusedNode;
    d3.selectAll(".node, .node-label-root").classed("is-event-cast", false);
    emphasizeFocusedNode(id, {
      raiseId: id,
      duration: 120,
      raise: true,
    });
    return;
  }
  if (lastFocusedLink) {
    const { sourceId, targetId } = linkEnds(lastFocusedLink);
    lastFocusedLink =
      allLinks.find((l) => {
        const e = linkEnds(l);
        return (
          (e.sourceId === sourceId && e.targetId === targetId) ||
          (e.sourceId === targetId && e.targetId === sourceId)
        );
      }) || lastFocusedLink;
    d3.selectAll(".node, .node-label-root").classed("is-event-cast", false);
    emphasizeNodePair(sourceId, targetId, { duration: 120, raise: true });
    return;
  }
  if (activeNarrativeCast?.size && isNarrativeCastShown()) {
    emphasizeNarrativeCast(activeNarrativeCast, { duration: 120 });
    return;
  }
  d3.selectAll(".node, .node-label-root").classed("is-event-cast", false);
  clearGraphEmphasis();
}

function enrichLinkTooltips() {
  const tooltip = d3.select(".tooltip");
  const LONG_PRESS_MS = 420;
  const TOUCH_MOVE_PX = 14;
  let touchTimer = null;
  let touchStart = null;
  let touchLongPressed = false;
  let touchMoved = false;
  let touchSuppressClick = false;

  const clearTouchTimer = () => {
    if (touchTimer) clearTimeout(touchTimer);
    touchTimer = null;
  };

  const openLinkFocus = (event, d) => {
    if (isSelectionPinned() && !isPinnedLink(d)) {
      event.stopPropagation();
      return;
    }
    cancelHoverRestore();
    activeHover = null;
    heldLink = null;
    tooltip.style("display", "none");
    const ends = linkEnds(d);
    lastFocusedLink = d;
    lastFocusedNode = null;

    if (prioritizeClickOverFilters()) {
      rebuildCurrentGraph();
    }
    const resolvedLink = d.type !== "kin" && masterLinks().find((l) => {
      const e = linkEnds(l);
      return (
        (e.sourceId === ends.sourceId && e.targetId === ends.targetId) ||
        (e.sourceId === ends.targetId && e.targetId === ends.sourceId)
      );
    });
    if (resolvedLink) lastFocusedLink = resolvedLink;

    const { sourceId, targetId } = linkEnds(lastFocusedLink);
    const source =
      allNodes.find((n) => n.id === sourceId) ||
      (window.allNodes || []).find((n) => n.id === sourceId);
    const target =
      allNodes.find((n) => n.id === targetId) ||
      (window.allNodes || []).find((n) => n.id === targetId);
    const reverseLink = allLinks.find((l) => {
      const e = linkEnds(l);
      return e.sourceId === targetId && e.targetId === sourceId;
    });

    const t = window.t || ((k) => k);
    const evidenceHtml = formatRelationEvidenceHtml(lastFocusedLink, reverseLink);
    const phrasesHtml = formatLinkRelationHeaderHtml(
      lastFocusedLink,
      reverseLink,
      source,
      target,
      t
    );

    showModalContent(source, target, `${phrasesHtml}${evidenceHtml}`);

    emphasizeGraph({
      nodeIds: new Set([sourceId, targetId]),
      linkKeep: (l) => {
        const e = linkEnds(l);
        return (
          (e.sourceId === sourceId && e.targetId === targetId) ||
          (e.sourceId === targetId && e.targetId === sourceId)
        );
      },
      raiseId: sourceId,
      duration: 220,
      raise: true,
    });

    event.stopPropagation();
  };

  // A click or a tap highlights the link and says what it means; a right click or a long press
  // opens its sheet. The text of a link is easier to touch than its line: it does the same.
  d3.selectAll(".link-hit, g.chapter-link-label")
    .on("mouseenter.hover", function (event, datum) {
      applyLinkHoverPreview(drawnLink(datum), tooltip, event);
    })
    .on("mousemove.hover", function (event, datum) {
      if (!isPinnedLink(drawnLink(datum))) return;
      placeTooltipAtPointer(tooltip, event);
    })
    .on("mouseleave.hover", function (event, datum) {
      if (!isPinnedLink(drawnLink(datum)) && isSelectionPinned()) return;
      // While a character is focused: close it and show their relations again
      if (lastFocusedNode && !lastFocusedLink) return endFocusedPairHover(tooltip);
      clearHoverPreview(tooltip);
    })
    .on("touchstart.interact", function (event, datum) {
      const d = drawnLink(datum);
      if (event.touches && event.touches.length > 1) {
        clearTouchTimer();
        touchStart = null;
        touchLongPressed = false;
        touchMoved = false;
        return;
      }
      if (!isPinnedLink(d) && !lastFocusedLink) return;
      const t = event.touches[0];
      touchStart = {
        x: t.clientX,
        y: t.clientY,
      };
      touchLongPressed = false;
      touchMoved = false;
      touchSuppressClick = false;
      clearTouchTimer();
      touchTimer = setTimeout(() => {
        if (!touchStart) return;
        touchLongPressed = true;
        touchSuppressClick = true;
        openLinkFocus(event, d);
      }, LONG_PRESS_MS);
    })
    .on("touchmove.interact", function (event) {
      if (!touchStart) return;
      if (event.touches && event.touches.length > 1) {
        clearTouchTimer();
        touchStart = null;
        touchLongPressed = false;
        touchMoved = true;
        return;
      }
      const t = event.touches[0];
      if (
        Math.hypot(t.clientX - touchStart.x, t.clientY - touchStart.y) >
        TOUCH_MOVE_PX
      ) {
        touchMoved = true;
        clearTouchTimer();
        touchStart = null;
      }
    })
    .on("touchend.interact", function (event, datum) {
      clearTouchTimer();
      const wasLong = touchLongPressed;
      const wasTap = Boolean(touchStart) && !touchMoved && !wasLong;
      touchStart = null;
      touchLongPressed = false;
      touchMoved = false;

      if (wasLong) {
        event.preventDefault(); // the sheet is open
        touchSuppressClick = true;
        setTimeout(() => {
          touchSuppressClick = false;
        }, 400);
        return;
      }

      if (wasTap) {
        event.preventDefault();
        touchSuppressClick = true;
        setTimeout(() => {
          touchSuppressClick = false;
        }, 400);
        holdLink(drawnLink(datum), tooltip, event);
      }
    })
    .on("touchcancel.interact", function () {
      clearTouchTimer();
      touchStart = null;
      touchLongPressed = false;
      touchMoved = false;
    })
    .on("click", function (event, datum) {
      event.stopPropagation();
      if (touchSuppressClick) return event.preventDefault();
      const d = drawnLink(datum);
      if (isPinnedLink(d) || lastFocusedLink) holdLink(d, tooltip, event);
    })
    .on("contextmenu", function (event, datum) {
      event.preventDefault();
      // Touch screens send this too during a long press, which is counted above
      if (!touchStart && !touchLongPressed && !touchSuppressClick) openLinkFocus(event, drawnLink(datum));
    });
}

function formatDateForUi(dateStr) {
  if (window.formatGedDate) return window.formatGedDate(dateStr);
  return dateStr || "?";
}

function collectRelationEvidence(link, reverseLink) {
  const notes = [];
  const citations = [];
  const pushUnique = (arr, value) => {
    const v = String(value || "").trim();
    if (!v) return;
    if (!arr.includes(v)) arr.push(v);
  };
  [link, reverseLink].forEach((l) => {
    (l?.notes || []).forEach((n) => pushUnique(notes, n));
    (l?.citations || []).forEach((c) => pushUnique(citations, c));
  });
  // Backward-compatible: notes that look like quotations
  notes
    .filter((n) => /^[«"]/.test(n) || /\u201c/.test(n))
    .forEach((n) => {
      pushUnique(citations, n.replace(/^Citation\s*:\s*/i, ""));
    });
  return { notes, citations };
}

/** Through whom two people are related. */
function kinWayHtml(kin, t) {
  if (!kin?.forwardDetailHtml) return "";
  return `<div class="evidence-block"><div class="evidence-label">${escapeHtml(t("kinPathShowDetail"))}</div><p class="muted" style="margin:4px 0 0;font-style:normal">${kin.forwardDetailHtml}</p></div>`;
}

function formatRelationEvidenceHtml(link, reverseLink) {
  if (link?.type === "kin") {
    const { sourceId, targetId } = linkEnds(link);
    const { forward, reverse } = findAssocLinksBetween(sourceId, targetId);
    const way = kinWayHtml(describeBloodRelation(sourceId, targetId, window.t || ((k) => k)), window.t || ((k) => k));
    return way + (forward || reverse ? formatRelationEvidenceHtml(forward || reverse, forward && reverse) : "");
  }
  const t = window.t || ((k) => k);
  const { notes, citations } = collectRelationEvidence(link, reverseLink);
  let html = "";
  if (notes.length) {
    html += `<div class="evidence-block"><div class="evidence-label">${t(
      "relationContext"
    )}</div><ul>${notes.map((n) => `<li>${n}</li>`).join("")}</ul></div>`;
  }
  if (citations.length) {
    html += `<div class="evidence-block evidence-quote"><div class="evidence-label">${t(
      "bookEvidence"
    )}</div><ul>${citations
      .map((c) => `<li><em>« ${c.replace(/^[«»"']+|["'«»]+$/g, "")} »</em></li>`)
      .join("")}</ul></div>`;
  } else {
    html += `<div class="evidence-block evidence-missing"><div class="evidence-label">${t(
      "bookEvidence"
    )}</div><p>${t("missingBookEvidence")}</p></div>`;
  }
  return html;
}

function formatPlaceAfterDate(place) {
  if (!place) return "?";
  const lang = window.getLang ? window.getLang() : "en";
  // FR/ES: comma avoids à/en/aux ambiguity between city and country
  if (lang === "fr" || lang === "es") return `, ${place}`;
  const at = window.t ? window.t("at") : "at";
  return ` ${at} ${place}`;
}

function linkifySheetPlace(place, personId) {
  if (!place) return "?";
  const linked = linkifyNarrativeText(place, personId);
  const lang = window.getLang ? window.getLang() : "en";
  if (lang === "fr" || lang === "es") return `, ${linked}`;
  const at = window.t ? window.t("at") : "at";
  return ` ${escapeHtmlGlobal(at)} ${linked}`;
}

function localizeNoteLine(note) {
  if (!note) return note;
  // Older notes have English labels: renderNotesBody() reads the French ones and shows its own
  return String(note)
    .replace(/\bPhysical traits:/gi, "Traits physiques :")
    .replace(/\bMental traits:/gi, "Traits mentaux :")
    .replace(/\bPolitical views:/gi, "Opinions :")
    .replace(/\bPolitical opinions:/gi, "Opinions :")
    .replace(/\bOpinions politiques\s*:/gi, "Opinions :")
    .replace(/\bMain decisive actions:/gi, "Actions décisives principales :")
    .replace(/\bRole:/gi, "Rôle :")
    .replace(/\bN\/A\b/g, window.t("notSpecified"));
}

function sheetIcon(name) {
  const icons = {
    user: `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 12a4.5 4.5 0 1 0-4.5-4.5A4.5 4.5 0 0 0 12 12Zm0 2.25c-3.6 0-6.75 1.8-6.75 4.125V20h13.5v-1.625C18.75 16.05 15.6 14.25 12 14.25Z"/></svg>`,
    birth: `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 3.2 4.8 8.4V20h5.4v-5.4h3.6V20h5.4V8.4L12 3.2Z"/></svg>`,
    death: `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M11 2h2v5.2l3.4-3.4 1.4 1.4-3.4 3.4H20v2h-5.6l3.4 3.4-1.4 1.4-3.4-3.4V20h-2v-5.6l-3.4 3.4-1.4-1.4 3.4-3.4H4v-2h5.6L6.2 8.6l1.4-1.4 3.4 3.4V2Z"/></svg>`,
    notes: `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M6 3.5h9.2L19 7.3V20.5H6Zm8.2 1.2V8H17.8ZM8 11h8v1.5H8Zm0 3h8v1.5H8Zm0 3h5.5V18.5H8Z"/></svg>`,
    events: `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M7 3v2H5.5A1.5 1.5 0 0 0 4 6.5v13A1.5 1.5 0 0 0 5.5 21h13a1.5 1.5 0 0 0 1.5-1.5v-13A1.5 1.5 0 0 0 18.5 5H17V3h-2v2H9V3Zm-1.5 7h13v9.5h-13Zm3 2.2v5.3l4.6-2.65Z"/></svg>`,
    bookmark: `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M7 3.5h10A1.5 1.5 0 0 1 18.5 5v15.2l-6.5-3.5-6.5 3.5V5A1.5 1.5 0 0 1 7 3.5Z"/></svg>`,
    quote: `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M8.8 17.5H5.2l2.1-5.2H5.5V7h5.3v5.3Zm9.5 0h-3.6l2.1-5.2h-2.3V7H19.5v5.3Z"/></svg>`,
    brief: `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M9 4.5h6a1 1 0 0 1 1 1V7h2.5A1.5 1.5 0 0 1 20 8.5v10A1.5 1.5 0 0 1 18.5 20h-13A1.5 1.5 0 0 1 4 18.5v-10A1.5 1.5 0 0 1 5.5 7H8V5.5a1 1 0 0 1 1-1ZM9.5 7h5V6h-5Z"/></svg>`,
    blood: `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2.8c2.8 3.6 6.5 7.6 6.5 11.2A6.5 6.5 0 0 1 12 20.5 6.5 6.5 0 0 1 5.5 14C5.5 10.4 9.2 6.4 12 2.8Z"/></svg>`,
    link: `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M10.5 13.5a3.5 3.5 0 0 1 0-5l2.2-2.2a3.5 3.5 0 0 1 5 5l-1 1-1.4-1.4 1-1a1.5 1.5 0 0 0-2.1-2.1l-2.2 2.2a1.5 1.5 0 0 0 0 2.1Zm3 3a3.5 3.5 0 0 1 0 5l-2.2 2.2a3.5 3.5 0 1 1-5-5l1-1 1.4 1.4-1 1a1.5 1.5 0 1 0 2.1 2.1l2.2-2.2a1.5 1.5 0 0 0 0-2.1ZM9.4 16l6.6-6.6L17.4 11l-6.6 6.6Z"/></svg>`,
  };
  return icons[name] || icons.notes;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function stripQuoteMarks(value) {
  return String(value || "")
    .trim()
    .replace(/^[«»"']+|["'«»]+$/g, "")
    .trim();
}

function isFirstMentionEvent(event) {
  return /premi[eè]re\s+mention|first\s+mention|primera\s+menci[oó]n/i.test(
    String(event?.type || "")
  );
}

function renderSheetSection(icon, title, bodyHtml, extraClass = "") {
  if (!bodyHtml) return "";
  return `
    <section class="sheet-section ${extraClass}">
      <header class="sheet-section-head">
        <span class="sheet-icon">${sheetIcon(icon)}</span>
        <h3>${escapeHtml(title)}</h3>
      </header>
      <div class="sheet-section-body">${bodyHtml}</div>
    </section>
  `;
}

function renderCollapsibleSheetSection(
  icon,
  title,
  bodyHtml,
  { open = false, count = null, extraClass = "" } = {}
) {
  if (!bodyHtml) return "";
  const countHtml =
    count != null
      ? `<span class="sheet-count">${escapeHtml(String(count))}</span>`
      : "";
  return `
    <details class="sheet-section sheet-section--fold ${extraClass}" ${
      open ? "open" : ""
    }>
      <summary class="sheet-section-head">
        <span class="sheet-icon">${sheetIcon(icon)}</span>
        <h3>${escapeHtml(title)}</h3>
        ${countHtml}
        <span class="sheet-fold-chevron" aria-hidden="true"></span>
      </summary>
      <div class="sheet-section-body">${bodyHtml}</div>
    </details>
  `;
}

function masterNodes() {
  return window.allNodes?.length ? window.allNodes : allNodes;
}

function masterLinks() {
  return window.allLinks?.length ? window.allLinks : allLinks;
}

function findAssocLinksBetween(aId, bId, links = masterLinks()) {
  const forward =
    links.find((l) => {
      if (l.type === "family") return false;
      const { sourceId, targetId } = linkEnds(l);
      return sourceId === aId && targetId === bId;
    }) || null;
  const reverse =
    links.find((l) => {
      if (l.type === "family") return false;
      const { sourceId, targetId } = linkEnds(l);
      return sourceId === bId && targetId === aId;
    }) || null;
  return { forward, reverse };
}

/** Direction of one family hop from `fromId` toward `toId`. */
function familyStepKind(fromId, toId, link) {
  if (!link) return "family";
  const { sourceId, targetId } = linkEnds(link);
  if (link.relation === "Spouse") return "spouse";
  if (link.relation === "Sibling") return Kinship.isHalf(familyIndex().tree, fromId, toId) ? "half" : "sibling";
  if (link.relation === "Parent") {
    if (sourceId === fromId && targetId === toId) return "child";
    if (sourceId === toId && targetId === fromId) return "parent";
  }
  return "family";
}

function invertKinSteps(steps) {
  const inv = { parent: "child", child: "parent", spouse: "spouse", sibling: "sibling", half: "half", family: "family" };
  return steps.map((s) => inv[s] || "family").reverse();
}

/** "de Isabelle" / "d'Édouard" / "of Edward" / "de Eduardo" */
function formatOfObject(name) {
  const n = String(name || "").trim();
  const lang = window.getLang ? window.getLang() : "en";
  if (lang === "fr") {
    return /^[aeiouàâäéèêëïîôöùûüœy]/i.test(n) ? `d’${n}` : `de ${n}`;
  }
  if (lang === "es") return `de ${n}`;
  return `of ${n}`;
}

/** The words of KinTerms, for the tree and the language of the page. */
function kinAbout() {
  const { tree } = familyIndex();
  return {
    lang: window.getLang ? window.getLang() : "en",
    sexOf: resolvePersonSex,
    parentCount: (id) => Kinship.parentCount(tree, id),
  };
}

/** Resolve M/F from a person object or id (master + live graph). */
function resolvePersonSex(subjectRef) {
  if (subjectRef && typeof subjectRef === "object") {
    if (subjectRef.sex === "M" || subjectRef.sex === "F") return subjectRef.sex;
    subjectRef = subjectRef.id;
  }
  if (!subjectRef) return null;
  const n =
    nodeById(subjectRef) ||
    allNodes.find((x) => x.id === subjectRef) ||
    (window.allNodes || []).find((x) => x.id === subjectRef);
  return n?.sex === "M" || n?.sex === "F" ? n.sex : null;
}

function personRefId(subjectRef) {
  return subjectRef && typeof subjectRef === "object"
    ? subjectRef.id
    : subjectRef;
}

function personRefName(subjectRef) {
  if (subjectRef && typeof subjectRef === "object" && subjectRef.name) {
    return subjectRef.name;
  }
  return nodeNameById(personRefId(subjectRef));
}

/** Sex-aware label for a kinshipRoleKeyFromSteps key. */
/** One sentence for a direct link (`steps` holds one step), or for a whole way with its `path`. */
function kinRoleText(subjectRef, steps, path) {
  return path ? KinTerms.describe({ path, steps }, kinAbout()).text : atomicStepRoleLabel(subjectRef, steps[0]);
}

function formatCompactKinshipPhrase(subjectRef, objectName, steps, t, path) {
  return formatRelationSentencePlain(
    formatRelationSentenceParts(
      personRefName(subjectRef),
      kinRoleText(subjectRef, steps, path),
      objectName,
      t
    )
  );
}

function formatCompactKinshipPhraseHtml(subjectRef, objectName, steps, t, path) {
  return formatRelationSentenceHtml(
    formatRelationSentenceParts(
      personRefName(subjectRef),
      kinRoleText(subjectRef, steps, path),
      objectName,
      t
    )
  );
}

/**
 * Atomic hop label from subject → object (sex-aware when possible).
 * step "child"  = subject is parent of object
 * step "parent" = subject is child of object
 */
function atomicStepRoleLabel(subjectRef, step) {
  return KinTerms.step(step, resolvePersonSex(subjectRef), window.getLang ? window.getLang() : "en");
}

/**
 * Explain a multi-hop blood path as a readable chain, e.g.
 * "A is father of B, who is mother of C, who is sister of D".
 */
function formatKinshipPathChainPlain(pathIds, steps, t) {
  if (!pathIds || pathIds.length < 2 || !steps?.length) return "";
  const names = pathIds.map((id) => nodeNameById(id));
  const role0 = atomicStepRoleLabel(pathIds[0], steps[0], t);
  let text = `${names[0]} ${t("kinIs")} ${role0} ${formatOfObject(names[1])}`;
  for (let i = 1; i < steps.length; i++) {
    const role = atomicStepRoleLabel(pathIds[i], steps[i], t);
    text += `, ${t("kinPathWhoIs")} ${role} ${formatOfObject(names[i + 1])}`;
  }
  return text;
}

function formatKinshipPathChainHtml(pathIds, steps, t) {
  if (!pathIds || pathIds.length < 2 || !steps?.length) return "";
  const names = pathIds.map((id) => nodeNameById(id));
  const role0 = atomicStepRoleLabel(pathIds[0], steps[0], t);
  let html = `${escapeHtml(names[0])} ${escapeHtml(t("kinIs"))} <strong class="rel-role">${escapeHtml(
    role0
  )}</strong> ${escapeHtml(formatOfObject(names[1]))}`;
  for (let i = 1; i < steps.length; i++) {
    const role = atomicStepRoleLabel(pathIds[i], steps[i], t);
    html += `, ${escapeHtml(t("kinPathWhoIs"))} <strong class="rel-role">${escapeHtml(
      role
    )}</strong> ${escapeHtml(formatOfObject(names[i + 1]))}`;
  }
  return html;
}

function formatRelationSentenceParts(subject, relation, object, t) {
  return {
    subject: String(subject || "").trim(),
    is: t("kinIs"),
    relation: String(relation || "").trim(),
    ofObject: formatOfObject(object),
  };
}

function formatRelationSentencePlain(parts) {
  if (!parts?.subject || !parts?.relation) return "";
  return `${parts.subject} ${parts.is} ${parts.relation} ${parts.ofObject}`;
}

function formatRelationSentenceHtml(parts) {
  if (!parts?.subject || !parts?.relation) return "";
  return `${escapeHtml(parts.subject)} ${escapeHtml(
    parts.is
  )} <strong class="rel-role">${escapeHtml(parts.relation)}</strong> ${escapeHtml(
    parts.ofObject
  )}`;
}

function formatAssocPhrase(subject, object, relationLabel, t) {
  if (!relationLabel || relationLabel === t("unknown")) {
    return null;
  }
  return formatRelationSentencePlain(
    formatRelationSentenceParts(subject, relationLabel, object, t)
  );
}

function formatAssocPhraseHtml(subject, object, relationLabel, t) {
  if (!relationLabel || relationLabel === t("unknown")) {
    return null;
  }
  return formatRelationSentenceHtml(
    formatRelationSentenceParts(subject, relationLabel, object, t)
  );
}

function associationPairIsDirected(link, reverseLink) {
  return Boolean(
    link?.relation &&
      reverseLink?.relation &&
      chapterRolesDiffer(link.relation, reverseLink.relation)
  );
}

function pluralizePairAspect(aspect, lang) {
  const text = String(aspect || "").trim();
  if (!text || /\b(et|and|y)\b/i.test(text)) return text;
  const words = text.split(/\s+/);
  const head = words[0];
  if (/[sxz]$/i.test(head)) return text;
  if (lang === "fr" && /al$/i.test(head)) words[0] = `${head.slice(0, -2)}aux`;
  else if (lang === "fr" && /(eau|eu)$/i.test(head)) words[0] = `${head}x`;
  else words[0] = `${head}s`;
  if (lang === "fr") {
    for (let index = 1; index < words.length; index += 1) {
      if (!/[sxz]$/i.test(words[index]) && !/^(de|du|des|d’|d')$/i.test(words[index])) {
        words[index] = `${words[index]}s`;
      }
    }
  }
  return words.join(" ");
}

function pluralizePairLabel(label, lang) {
  return String(label || "")
    .split(/\s*\/\s*/)
    .map((part) => pluralizePairAspect(part, lang))
    .filter(Boolean)
    .join(" / ");
}

function sharedPairLabel(link, reverseLink) {
  const links = [link, reverseLink].filter(Boolean);
  const stored = chapterPairLabel(links);
  const raw = stored || link?.relation || reverseLink?.relation || "";
  const lang = typeof window.getLang === "function" ? window.getLang() : "fr";
  return pluralizePairLabel(raw, lang);
}

function formatPairRelationPlain(nameA, nameB, label, t) {
  if (!nameA || !nameB || !label) return "";
  return `${nameA} ${t("pairAnd")} ${nameB} ${t("pairAre")} ${label}`;
}

function formatPairRelationHtml(nameA, nameB, label, t) {
  if (!nameA || !nameB || !label) return "";
  return `${escapeHtml(nameA)} ${escapeHtml(t("pairAnd"))} ${escapeHtml(nameB)} ${escapeHtml(
    t("pairAre")
  )} <strong class="rel-role">${escapeHtml(label)}</strong>`;
}

function renderRelationPhraseListHtml(phraseHtmls) {
  const items = (phraseHtmls || []).filter(Boolean);
  if (!items.length) return "";
  return `<ul class="relation-phrase-list">${items
    .map((html) => `<li class="relation-phrase">${html}</li>`)
    .join("")}</ul>`;
}

/**
 * Blood phrases: compact label first; optional hop-by-hop detail revealed on click.
 * @param {{ compactHtml: string, detailHtml?: string|null }[]} items
 */
function renderBloodPhraseListHtml(items, t) {
  const rows = (items || []).filter((it) => it?.compactHtml);
  if (!rows.length) return "";
  return `<ul class="relation-phrase-list">${rows
    .map((it) => {
      const detail = it.detailHtml
        ? `<button type="button" class="rel-path-toggle" data-rel-path-toggle aria-expanded="false">
            ${escapeHtml(t("kinPathShowDetail"))}
          </button>
          <div class="rel-path-detail" hidden>${it.detailHtml}</div>`
        : "";
      return `<li class="relation-phrase">
          <div class="relation-phrase-main">${it.compactHtml}</div>
          ${detail}
        </li>`;
    })
    .join("")}</ul>`;
}

function formatLinkRelationPhrasesHtml(link, reverseLink, source, target, t) {
  const htmls = [];
  if (!source || !target) return htmls;

  if (link.type === "kin") {
    const kin = describeBloodRelation(source.id, target.id, t);
    if (kin) htmls.push(kin.forwardPhraseHtml, kin.reversePhraseHtml, kin.also?.forwardPhraseHtml, kin.also?.reversePhraseHtml);
    const { forward, reverse } = findAssocLinksBetween(source.id, target.id);
    const [own, back] = [forward, reverse].map((one) => withoutProvenKin(one, kin?.terms));
    if (own) htmls.push(...formatLinkRelationPhrasesHtml(own, back, source, target, t));
    else if (back) htmls.push(...formatLinkRelationPhrasesHtml(back, null, target, source, t));
    return htmls.filter(Boolean);
  }

  if (link.type === "family") {
    const rel = link.relation;
    if (rel === "Parent") {
      htmls.push(
        formatCompactKinshipPhraseHtml(source, target.name, ["child"], t)
      );
      htmls.push(
        formatCompactKinshipPhraseHtml(target, source.name, ["parent"], t)
      );
    } else if (rel === "Spouse") {
      htmls.push(
        formatCompactKinshipPhraseHtml(source, target.name, ["spouse"], t)
      );
      htmls.push(
        formatCompactKinshipPhraseHtml(target, source.name, ["spouse"], t)
      );
    } else {
      const step = familyStepKind(source.id, target.id, link);
      htmls.push(
        formatCompactKinshipPhraseHtml(source, target.name, [step], t)
      );
      htmls.push(
        formatCompactKinshipPhraseHtml(
          target,
          source.name,
          invertKinSteps([step]),
          t
        )
      );
    }
    return htmls;
  }

  const tr = window.translateRelation || ((r) => r);

  const hasBetween = Boolean(link.between);
  const hasFrom = Boolean(link.from);
  const hasTo = Boolean(link.to);

  // New explicit model: between / from / to
  if (hasBetween || hasFrom || hasTo) {
    if (link.between) {
      const pair = formatPairRelationHtml(
        source.name,
        target.name,
        link.between,
        t
      );
      if (pair) htmls.push(pair);
    }
    const fromLabel = link.from || link.relation;
    if (fromLabel) {
      const fwd = formatAssocPhraseHtml(
        source.name,
        target.name,
        tr(fromLabel),
        t
      );
      if (fwd) htmls.push(fwd);
    }
    const toLabel = link.to || (reverseLink?.relation);
    if (toLabel) {
      const rev = formatAssocPhraseHtml(
        target.name,
        source.name,
        tr(toLabel),
        t
      );
      if (rev) htmls.push(rev);
    }
    return htmls;
  }

  // Legacy fallback (no explicit between/from/to on the data)
  if (!associationPairIsDirected(link, reverseLink)) {
    const pair = formatPairRelationHtml(
      source.name,
      target.name,
      sharedPairLabel(link, reverseLink),
      t
    );
    if (pair) htmls.push(pair);
    return htmls;
  }
  if (link.relation) {
    const fwd = formatAssocPhraseHtml(
      source.name,
      target.name,
      tr(link.relation),
      t
    );
    if (fwd) htmls.push(fwd);
  }
  if (reverseLink?.relation) {
    const rev = formatAssocPhraseHtml(
      target.name,
      source.name,
      tr(reverseLink.relation),
      t
    );
    if (rev) htmls.push(rev);
  }
  return htmls;
}

function formatLinkRelationHeaderHtml(link, reverseLink, source, target, t) {
  return renderRelationPhraseListHtml(
    formatLinkRelationPhrasesHtml(link, reverseLink, source, target, t)
  );
}

/**
 * How two people are related, by blood first. Uses the tree, not only the people on screen.
 * `found` is the way between them, when Kinship.relatives() already gave it.
 */
function describeBloodRelation(fromId, toId, t, found = Kinship.between(familyIndex().tree, fromId, toId)) {
  const { tree } = familyIndex();
  if (!found) return null;
  const { path, steps } = found;
  const edgeLinks = path.slice(1).flatMap((id, i) => tree.pairs.get(Kinship.edgeKey(path[i], id)) || []);
  const toName = nodeNameById(toId);
  const fromName = nodeNameById(fromId);
  const revPath = [...path].reverse();
  const revSteps = invertKinSteps(steps);

  // Compact label (e.g. arrière-arrière-grand-père); detail chain on demand.
  const fromPerson = nodeById(fromId) || { id: fromId, name: fromName };
  const toPerson = nodeById(toId) || { id: toId, name: toName };
  const forwardPhrase = formatCompactKinshipPhrase(fromPerson, toName, steps, t, path);
  const reversePhrase = formatCompactKinshipPhrase(
    toPerson,
    fromName,
    revSteps,
    t,
    revPath
  );
  const forwardPhraseHtml = formatCompactKinshipPhraseHtml(
    fromPerson,
    toName,
    steps,
    t,
    path
  );
  const reversePhraseHtml = formatCompactKinshipPhraseHtml(
    toPerson,
    fromName,
    revSteps,
    t,
    revPath
  );
  // A blood relative can also be nearer through a marriage: a cousin who married one's sister
  const near = found.also && KinTerms.describe(found.also, kinAbout());
  const also = near && near.kind !== "compound" && near.kind !== "distant" ? found.also : null;
  const forwardDetailPlain =
    steps.length >= 2 ? formatKinshipPathChainPlain(path, steps, t) : null;
  const reverseDetailPlain =
    steps.length >= 2
      ? formatKinshipPathChainPlain(revPath, revSteps, t)
      : null;
  const forwardDetailHtml =
    steps.length >= 2 ? formatKinshipPathChainHtml(path, steps, t) : null;
  const reverseDetailHtml =
    steps.length >= 2
      ? formatKinshipPathChainHtml(revPath, revSteps, t)
      : null;

  const notes = [];
  const citations = [];
  const pushUnique = (arr, value) => {
    const v = String(value || "").trim();
    if (v && !arr.includes(v)) arr.push(v);
  };
  edgeLinks.forEach((l) => {
    (l?.notes || []).forEach((n) => pushUnique(notes, n));
    (l?.citations || []).forEach((c) => pushUnique(citations, c));
  });
  return {
    otherId: toId,
    degree: steps.length,
    blood: found.blood,
    also: also && describeBloodRelation(fromId, toId, t, { ...also, blood: false }),
    terms: [KinTerms.describe(found, kinAbout()), KinTerms.describe({ path: revPath, steps: revSteps }, kinAbout())],
    path,
    forwardPhrase,
    reversePhrase,
    forwardPhraseHtml,
    reversePhraseHtml,
    forwardDetailPlain,
    reverseDetailPlain,
    forwardDetailHtml,
    reverseDetailHtml,
    notes,
    citations,
  };
}

function collectBloodRelationsFor(personId, t) {
  const rows = [];
  const relatives = Kinship.relatives(familyIndex().tree, personId);
  // Everyone met so far, in this chapter or not
  (familyTree.nodes.length ? familyTree.nodes : masterNodes()).forEach(({ id }) => {
    if (id === personId || !relatives.has(id)) return;
    rows.push(describeBloodRelation(personId, id, t, relatives.get(id)));
  });
  rows.sort(
    (a, b) =>
      a.degree - b.degree ||
      String(nodeNameById(a.otherId)).localeCompare(
        String(nodeNameById(b.otherId)),
        undefined,
        { sensitivity: "base" }
      )
  );
  return rows;
}

/**
 * An association without the words that the tree already proves: "Rival / Uncle" of an uncle is
 * only "Rival". Null when nothing is left. The recorded data does not change.
 */
function withoutProvenKin(link, terms) {
  if (!link || !terms?.length) return link;
  const proven = (word) => terms.some((term) => KinTerms.says(word, term) || KinTerms.says(word.replace(/s$/i, ""), term));
  const copy = { ...link };
  let left = 0;
  ["relation", "from", "to", "between", "pairLabel", "label"].forEach((field) => {
    if (!link[field]) return;
    copy[field] = splitPairAspects(link[field])
      .filter((aspect) => !aspect.split(/\s+(?:et|and|y)\s+/i).every(proven))
      .join(" / ");
    if (copy[field]) left += 1;
  });
  return left ? copy : null;
}

/**
 * The family of a person and their other ties, each relation said once.
 * @returns {{blood: object[], marriage: object[], assoc: object[]}}
 */
function collectPersonRelations(personId, t) {
  const family = collectBloodRelationsFor(personId, t);
  const byId = new Map(family.map((row) => [row.otherId, row]));
  const assoc = [];
  collectAssocRelationsFor(personId).forEach((row) => {
    const kin = byId.get(row.otherId);
    const terms = kin && [...kin.terms, ...(kin.also?.terms || [])];
    const forward = withoutProvenKin(row.forward, terms);
    const reverse = withoutProvenKin(row.reverse, terms);
    if (forward || reverse) {
      assoc.push({ ...row, forward, reverse });
      return;
    }
    // Its reason and its quotation still explain the deduced relation
    const { notes, citations } = collectRelationEvidence(row.forward, row.reverse);
    kin.notes.push(...notes);
    kin.citations.push(...citations);
  });
  const near = (row) => row.blood || row.path.length === 2;
  return { blood: family.filter(near), marriage: family.filter((row) => !near(row)), assoc };
}

function collectAssocRelationsFor(personId) {
  const links = masterLinks();
  const otherIds = new Set();
  links.forEach((link) => {
    if (link.type === "family") return;
    const { sourceId, targetId } = linkEnds(link);
    if (sourceId === personId) otherIds.add(targetId);
    if (targetId === personId) otherIds.add(sourceId);
  });
  const rows = [...otherIds].map((otherId) => {
    const both = findAssocLinksBetween(personId, otherId, links);
    return { otherId, forward: both.forward, reverse: both.reverse };
  });
  rows.sort((a, b) =>
    String(nodeNameById(a.otherId)).localeCompare(
      String(nodeNameById(b.otherId)),
      undefined,
      { sensitivity: "base" }
    )
  );
  return rows;
}

function nodeNameById(id) {
  return nodeById(id)?.name || id;
}

function nodeById(id) {
  const same = (x) => x.id === id;
  return masterNodes().find(same) || familyTree.nodes.find(same) || null;
}

function formatRelationEvidenceLists(notes, citations, t) {
  let html = "";
  if (notes?.length) {
    html += `<div class="evidence-block"><div class="evidence-label">${escapeHtml(
      t("relationContext")
    )}</div><ul>${notes
      .map((n) => `<li>${escapeHtml(n)}</li>`)
      .join("")}</ul></div>`;
  }
  if (citations?.length) {
    html += `<div class="evidence-block evidence-quote"><div class="evidence-label">${escapeHtml(
      t("bookEvidence")
    )}</div><ul>${citations
      .map(
        (c) =>
          `<li><em>« ${escapeHtml(stripQuoteMarks(c))} »</em></li>`
      )
      .join("")}</ul></div>`;
  }
  return html;
}

function relationSearchHaystack(name, phrases = []) {
  return [name, ...phrases]
    .filter(Boolean)
    .join(" ")
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "");
}

function renderBloodRelationsBody(rows, t) {
  if (!rows.length) {
    return `<p class="sheet-empty">${escapeHtml(t("noBloodLinks"))}</p>`;
  }
  // FAM QUOT/NOTE are copied onto every edge of that family — show each
  // evidence string once on the sheet instead of under every relative.
  const seenNotes = new Set();
  const seenCitations = new Set();
  const takeFresh = (values, seen) =>
    (values || []).filter((v) => {
      const key = String(v || "")
        .trim()
        .replace(/^["«»']+|["«»']+$/g, "")
        .trim()
        .toLowerCase();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });

  return `<ul class="sheet-rel-list" data-rel-list="blood">${rows
    .map((row) => {
      const otherName = nodeNameById(row.otherId);
      const evidence = formatRelationEvidenceLists(
        takeFresh(row.notes, seenNotes),
        takeFresh(row.citations, seenCitations),
        t
      );
      const haystack = relationSearchHaystack(otherName, [
        row.forwardPhrase,
        row.reversePhrase,
        row.forwardDetailPlain,
        row.reverseDetailPlain,
        row.also?.forwardPhrase,
        row.also?.reversePhrase,
      ].filter(Boolean));
      return `
        <li class="sheet-rel sheet-rel--blood" data-rel-item data-search="${escapeHtml(
          haystack
        )}">
          <header class="sheet-rel-head">
            <button type="button" class="sheet-rel-name" data-jump-person="${escapeHtml(
              row.otherId
            )}">${escapeHtml(otherName)}</button>
          </header>
          ${renderBloodPhraseListHtml(
            [
              {
                compactHtml: row.forwardPhraseHtml,
                detailHtml: row.forwardDetailHtml,
              },
              {
                compactHtml: row.reversePhraseHtml,
                detailHtml: row.reverseDetailHtml,
              },
              row.also && { compactHtml: row.also.forwardPhraseHtml, detailHtml: row.also.forwardDetailHtml },
              row.also && { compactHtml: row.also.reversePhraseHtml, detailHtml: row.also.reverseDetailHtml },
            ],
            t
          )}
          ${evidence}
        </li>`;
    })
    .join("")}</ul>`;
}

function renderAssocRelationsBody(person, rows, t) {
  const tr = window.translateRelation || ((r) => r || t("unknown"));
  if (!rows.length) {
    return `<p class="sheet-empty">${escapeHtml(t("noOtherLinks"))}</p>`;
  }
  return `<ul class="sheet-rel-list" data-rel-list="assoc">${rows
    .map((row) => {
      const otherName = nodeNameById(row.otherId);
      const fwd = row.forward?.relation
        ? tr(row.forward.relation)
        : null;
      const rev = row.reverse?.relation
        ? tr(row.reverse.relation)
        : null;
      const directed = Boolean(fwd && rev && chapterRolesDiffer(fwd, rev));
      const pairLabel = directed
        ? ""
        : sharedPairLabel(row.forward || row.reverse, row.reverse || row.forward);
      const phrases = directed
        ? [
            formatAssocPhrase(person.name, otherName, fwd, t),
            formatAssocPhrase(otherName, person.name, rev, t),
          ].filter(Boolean)
        : [formatPairRelationPlain(person.name, otherName, pairLabel, t)].filter(Boolean);
      const phraseHtmls = directed
        ? [
            formatAssocPhraseHtml(person.name, otherName, fwd, t),
            formatAssocPhraseHtml(otherName, person.name, rev, t),
          ].filter(Boolean)
        : [formatPairRelationHtml(person.name, otherName, pairLabel, t)].filter(Boolean);
      const { notes, citations } = collectRelationEvidence(
        row.forward,
        row.reverse
      );
      const evidence = formatRelationEvidenceLists(notes, citations, t);
      const haystack = relationSearchHaystack(otherName, phrases);
      return `
        <li class="sheet-rel sheet-rel--assoc" data-rel-item data-search="${escapeHtml(
          haystack
        )}">
          <header class="sheet-rel-head">
            <button type="button" class="sheet-rel-name" data-jump-person="${escapeHtml(
              row.otherId
            )}">${escapeHtml(otherName)}</button>
          </header>
          ${renderRelationPhraseListHtml(phraseHtmls)}
          ${evidence}
        </li>`;
    })
    .join("")}</ul>`;
}

function renderPersonLinksSection(person, t) {
  const { blood: bloodRows, marriage: marriageRows, assoc: assocRows } = collectPersonRelations(person.id, t);
  const total = bloodRows.length + marriageRows.length + assocRows.length;
  const bloodInner = renderCollapsibleSheetSection(
    "blood",
    t("bloodLinks"),
    renderBloodRelationsBody(bloodRows, t),
    {
      open: false,
      count: bloodRows.length,
      extraClass: "sheet-section--blood sheet-section--nested",
    }
  );
  const marriageInner = marriageRows.length
    ? renderCollapsibleSheetSection("blood", t("marriageLinks"), renderBloodRelationsBody(marriageRows, t), {
        open: false,
        count: marriageRows.length,
        extraClass: "sheet-section--blood sheet-section--nested",
      })
    : "";
  const assocInner = renderCollapsibleSheetSection(
    "link",
    t("otherLinks"),
    renderAssocRelationsBody(person, assocRows, t),
    {
      open: false,
      count: assocRows.length,
      extraClass: "sheet-section--assoc sheet-section--nested",
    }
  );
  const body = `
    <button type="button" class="sheet-edit-btn sheet-rel-manage" data-edit-person="${escapeHtml(person.id)}" data-edit-tab="relations">
      <i class="fa-solid fa-pen" aria-hidden="true"></i>
      <span>${escapeHtml(t("editor.manageRelations"))}</span>
    </button>
    <label class="sheet-rel-search-wrap">
      <span class="sheet-rel-search-label" data-i18n="sheetRelSearch">
        ${escapeHtml(t("sheetRelSearch"))}
      </span>
      <input
        type="search"
        class="sheet-rel-search"
        data-sheet-rel-search
        data-i18n-placeholder="sheetRelSearchPlaceholder"
        placeholder="${escapeHtml(t("sheetRelSearchPlaceholder"))}"
        autocomplete="off"
      />
    </label>
    <p class="sheet-rel-search-status" data-sheet-rel-status hidden></p>
    <div class="sheet-rel-groups">
      ${bloodInner}
      ${marriageInner}
      ${assocInner}
    </div>
  `;
  return renderCollapsibleSheetSection("link", t("personLinks"), body, {
    open: true,
    count: total,
    extraClass: "sheet-section--links",
  });
}

function bindSheetRelationSearch(root) {
  const input = root?.querySelector("[data-sheet-rel-search]");
  const status = root?.querySelector("[data-sheet-rel-status]");
  const linksSection = root?.querySelector(".sheet-section--links");
  if (!input || !linksSection) return;

  const apply = () => {
    const raw = input.value.trim();
    const q = raw
      .toLowerCase()
      .normalize("NFD")
      .replace(/\p{M}/gu, "");
    const items = linksSection.querySelectorAll("[data-rel-item]");
    let visible = 0;
    items.forEach((el) => {
      const hay = el.getAttribute("data-search") || "";
      const show = !q || hay.includes(q);
      el.classList.toggle("is-rel-filtered-out", !show);
      if (show) visible += 1;
    });

    linksSection.querySelectorAll(".sheet-section--nested").forEach((group) => {
      const groupItems = group.querySelectorAll("[data-rel-item]");
      const groupVisible = [...groupItems].some(
        (el) => !el.classList.contains("is-rel-filtered-out")
      );
      const hasItems = groupItems.length > 0;
      group.classList.toggle("is-rel-group-empty", hasItems && !groupVisible);
      if (q && groupVisible) group.open = true;
    });

    if (!status) return;
    if (!q) {
      status.hidden = true;
      status.textContent = "";
      return;
    }
    status.hidden = false;
    const t = window.t || ((k, p) => k);
    status.textContent =
      visible > 0
        ? t("sheetRelSearchHits", { n: visible, query: raw })
        : t("sheetRelSearchNone", { query: raw });
    status.classList.toggle("is-empty", visible === 0);
  };

  input.addEventListener("input", apply);
}

/** The labels written in the notes of a file, and the heading the page shows for each. */
const NOTE_HEADINGS = {
  "traits physiques": "traitsPhysical",
  "traits mentaux": "traitsMental",
  "rôle": "role",
  "opinions": "opinions",
  "opinions politiques": "opinions",
  "actions décisives principales": "decisiveActions",
};

/** "Man" / "Woman" in the language of the page: a bare "M" reads as "Mujer" in Spanish. */
function sexWord(sex) {
  return sex === "M" ? window.t("legendMale") : sex === "F" ? window.t("legendFemale") : sex || "?";
}

function renderNotesBody(notes, t, personId) {
  if (!notes?.length) {
    return `<p class="sheet-empty">${escapeHtml(t("noNotes"))}</p>`;
  }

  const labelRe =
    /^(Traits physiques|Traits mentaux|Rôle|Opinions politiques|Opinions|Actions décisives principales)\s*:\s*(.*)$/i;
  const blocks = [];

  notes.forEach((raw) => {
    const text = localizeNoteLine(raw);
    const lines = String(text)
      .split(/\n+/)
      .map((l) => l.trim())
      .filter(Boolean);
    let lead = [];
    const attrs = [];

    lines.forEach((line) => {
      // One CONT line can hold several "Label : value" segments
      const parts = line.split(/(?=(?:Traits physiques|Traits mentaux|Rôle|Opinions politiques|Opinions|Actions décisives principales)\s*:)/i);
      parts.forEach((part) => {
        const trimmed = part.trim();
        if (!trimmed) return;
        const m = trimmed.match(labelRe);
        if (m) {
          attrs.push({ label: t(NOTE_HEADINGS[m[1].toLowerCase()]), value: m[2].trim() });
        } else if (!attrs.length) {
          lead.push(trimmed);
        } else {
          attrs[attrs.length - 1].value += ` ${trimmed}`;
        }
      });
    });

    if (lead.length) {
      blocks.push(
        `<p class="sheet-note-lead">${linkifyNarrativeText(lead.join(" "), personId)}</p>`
      );
    }
    if (attrs.length) {
      blocks.push(`
        <dl class="sheet-attr-list">
          ${attrs
            .map(
              (a) => `
            <div class="sheet-attr">
              <dt>${escapeHtml(a.label)}</dt>
              <dd>${a.value ? linkifyNarrativeText(a.value, personId) : escapeHtml(t("unknown"))}</dd>
            </div>`
            )
            .join("")}
        </dl>
      `);
    }
  });

  return blocks.join("") || `<p class="sheet-empty">${escapeHtml(t("noNotes"))}</p>`;
}

let editingPersonId = null;

function renderPersonProfile(person) {
  const t = window.t || ((k) => k);
  const birthDate = person.birth?.date
    ? formatDateForUi(person.birth.date)
    : "?";
  const deathDate = person.death?.date
    ? formatDateForUi(person.death.date)
    : "?";
  const sexLabel = sexWord(person.sex);
  const sexClass =
    person.sex === "M" ? "is-m" : person.sex === "F" ? "is-f" : "is-u";

  const events = (person.events || []).filter((e) => !isFirstMentionEvent(e));
  const quotes = (person.quotes || []).map((q) =>
    typeof q === "string" ? q : q?.text || ""
  ).filter(Boolean);
  const ageFacts = renderPersonAgeFacts(person, t);

  const factsHtml = `
    <div class="sheet-facts">
      <div class="sheet-fact">
        <span class="sheet-fact-icon">${sheetIcon("user")}</span>
        <div>
          <span class="sheet-fact-label">${escapeHtml(t("sex"))}</span>
          <span class="sheet-fact-value">${escapeHtml(sexLabel)}</span>
        </div>
      </div>
      <div class="sheet-fact">
        <span class="sheet-fact-icon">${sheetIcon("brief")}</span>
        <div>
          <span class="sheet-fact-label">${escapeHtml(t("occupation"))}</span>
          <span class="sheet-fact-value">${escapeHtml(
            person.occupation || t("unknown")
          )}</span>
        </div>
      </div>
      ${ageFacts}
      <div class="sheet-fact">
        <span class="sheet-fact-icon">${sheetIcon("birth")}</span>
        <div>
          <span class="sheet-fact-label">${escapeHtml(t("birth"))}</span>
          <span class="sheet-fact-value">${escapeHtml(birthDate)}${linkifySheetPlace(
            person.birth?.place,
            person.id
          )}</span>
        </div>
      </div>
      ${
        deathKnownOnGraph(person)
          ? `<div class="sheet-fact">
        <span class="sheet-fact-icon">${sheetIcon("death")}</span>
        <div>
          <span class="sheet-fact-label">${escapeHtml(t("death"))}</span>
          <span class="sheet-fact-value">${escapeHtml(deathDate)}${linkifySheetPlace(
              person.death.place,
              person.id
            )}</span>
        </div>
      </div>`
          : ""
      }
    </div>
  `;

  const notesSection = renderSheetSection(
    "notes",
    t("notes"),
    renderNotesBody(person.notes, t, person.id)
  );

  const eventsBody = events.length
    ? `<ul class="sheet-timeline">${events
        .map((e) => {
          const when = e.date ? formatDateForUi(e.date) : "";
          const where = e.place
            ? formatPlaceAfterDate(e.place).replace(/^,\s*/, "")
            : "";
          const meta = [when, where].filter(Boolean).join(" · ");
          return `
          <li class="sheet-timeline-item">
            <span class="sheet-timeline-dot" aria-hidden="true"></span>
            <div>
              <div class="sheet-timeline-title">${escapeHtml(
                e.type || t("event")
              )}${e.value ? ` — ${escapeHtml(e.value)}` : ""}</div>
              ${
                meta
                  ? `<div class="sheet-timeline-meta">${escapeHtml(meta)}</div>`
                  : ""
              }
              ${
                e.notes?.length
                  ? `<p class="sheet-timeline-note">${linkifyNarrativeText(
                      e.notes.join(" "),
                      person.id
                    )}</p>`
                  : ""
              }
            </div>
          </li>`;
        })
        .join("")}</ul>`
    : "";

  const eventsSection = renderSheetSection("events", t("events"), eventsBody);

  const firstMentionsBody = person.firstMentions?.length
    ? `<ul class="sheet-quotes sheet-quotes--evidence">${person.firstMentions
        .map(
          (q) =>
            `<li><span class="sheet-quote-mark" aria-hidden="true">«</span><em>${linkifyNarrativeText(
              stripQuoteMarks(q),
              person.id
            )}</em></li>`
        )
        .join("")}</ul>`
    : `<p class="sheet-empty">${escapeHtml(t("missingFirstMention"))}</p>`;

  const firstMentionsSection = renderSheetSection(
    "bookmark",
    t("firstMentions"),
    firstMentionsBody,
    "sheet-section--accent"
  );

  const quotesBody = quotes.length
    ? `<ul class="sheet-quotes">${quotes
        .map(
          (q) =>
            `<li><span class="sheet-quote-mark" aria-hidden="true">«</span><em>${linkifyNarrativeText(
              stripQuoteMarks(q),
              person.id
            )}</em></li>`
        )
        .join("")}</ul>`
    : "";

  const quotesSection = renderSheetSection("quote", t("quotes"), quotesBody);

  const linksSection = renderPersonLinksSection(person, t);
  const nucleusActive =
    focusScope === "nucleus" && lastFocusedNode?.id === person.id;
  const nucleusKinds = [
    ["all", "sheetNucleusAll"],
    ["parents", "sheetNucleusParents"],
    ["children", "sheetNucleusChildren"],
    ["siblings", "sheetNucleusSiblings"],
  ];
  const nucleusChips = nucleusKinds
    .map(([kind, key]) => {
      const active = nucleusActive && nucleusKind === kind;
      return `<button
          type="button"
          class="sheet-nucleus-chip${active ? " is-active" : ""}"
          data-nucleus-kind="${kind}"
          data-nucleus-person="${escapeHtml(person.id)}"
          aria-pressed="${active ? "true" : "false"}"
        >${escapeHtml(t(key))}</button>`;
    })
    .join("");

  return `
    <article class="person-sheet">
      <header class="sheet-hero">
        <div class="sheet-avatar ${sexClass}" aria-hidden="true">${escapeHtml(
          sexLabel.charAt(0)
        )}</div>
        <div class="sheet-hero-text">
          <h2 class="sheet-name">${escapeHtml(person.name)}</h2>
          ${
            person.nickname
              ? `<p class="sheet-aka"><span class="sheet-aka-label">${escapeHtml(
                  t("nickname")
                )}</span> ${escapeHtml(person.nickname)}</p>`
              : ""
          }
          ${
            person.occupation
              ? `<p class="sheet-role">${escapeHtml(person.occupation)}</p>`
              : ""
          }
        </div>
      </header>
      <div class="sheet-actions">
        <button type="button" class="sheet-edit-btn" data-edit-person="${escapeHtml(person.id)}">
          <i class="fa-solid fa-pen" aria-hidden="true"></i>
          <span>${escapeHtml(t("edit"))}</span>
        </button>
        <button
          type="button"
          class="btn btn-ghost sheet-nucleus-btn${nucleusActive ? " is-active" : ""}"
          data-family-nucleus="${escapeHtml(person.id)}"
          aria-pressed="${nucleusActive ? "true" : "false"}"
          title="${escapeHtml(t("sheetFamilyNucleusHint"))}"
        >
          <i class="fa-solid fa-people-roof" aria-hidden="true"></i>
          <span>${escapeHtml(t("sheetFamilyNucleus"))}</span>
        </button>
        <div
          class="sheet-nucleus-chips${nucleusActive ? "" : " is-hidden"}"
          data-nucleus-chips="${escapeHtml(person.id)}"
          role="group"
          aria-label="${escapeHtml(t("sheetNucleusOptions"))}"
        >
          ${nucleusChips}
        </div>
      </div>
      ${factsHtml}
      ${linksSection}
      ${notesSection}
      ${eventsSection}
      ${firstMentionsSection}
      ${quotesSection}
    </article>
  `;
}

function drag(sim) {
  return d3
    .drag()
    .clickDistance(8)
    .filter((event) => {
      // Touch: pan/pinch + tap/long-press own the gesture (do not steal for node drag)
      if (
        event.type?.startsWith?.("touch") ||
        event.pointerType === "touch" ||
        (event.touches && event.touches.length)
      ) {
        return false;
      }
      return !event.button;
    })
    .on("start", (event, d) => {
      nodeDragMoved = false;
      d.__dragStartX = d.x;
      d.__dragStartY = d.y;
      d.__dragMoved = false;
    })
    .on("drag", (event, d) => {
      const dist = Math.hypot(
        event.x - (d.__dragStartX ?? d.x),
        event.y - (d.__dragStartY ?? d.y)
      );
      if (dist > 4) nodeDragMoved = true;
      // A plain click also starts a drag gesture: do nothing until it moves
      if (!d.__dragMoved && dist <= 4) return;
      if (isChapterScope()) {
        // Fixed layout: move this character only, its lines and labels follow
        d.__dragMoved = true;
        d.x = event.x;
        if (!isLayeredLayout()) d.y = event.y;
        redrawGraphGeometry();
        return;
      }
      if (!d.__dragMoved) {
        d.__dragMoved = true;
        sim.alphaTarget(0.3).restart();
      }
      d.fx = event.x;
      // Keep vertical band in layered layouts (chrono / genealogy)
      if (isLayeredLayout()) {
        d.fy = d.y;
      } else {
        d.fy = event.y;
      }
    })
    .on("end", (event, d) => {
      if (d.__dragMoved && isChapterScope()) {
        d.targetX = d.x;
        if (!focusFanActive) {
          d.homeX = d.x;
          d.homeY = d.y;
          d.homeTargetX = d.x;
        }
      } else if (d.__dragMoved) {
        if (!event.active) sim.alphaTarget(0);
        d.fx = null;
        if (isLayeredLayout()) {
          // Re-lock to year / generation band after drag
          d.fy = d.y;
          d.targetX = d.x;
        } else {
          d.fy = null;
        }
      }
      // Keep the flag until after the click event that follows mouseup
      setTimeout(() => {
        nodeDragMoved = false;
      }, 50);
    });
}

/**
 * @param {{redraw?: boolean}} options `redraw: false` leaves the graph in place under the
 *   pointer; call showFamilyCore afterwards to draw the people the selection needs
 */
function focusNode(clickedNode, { redraw = true, arrange = true, frame = true } = {}) {
  cancelHoverRestore();
  activeHover = null;
  pairHoverNeighborId = null;
  focusScope = "depth";
  nucleusKind = "all";
  heldLink = null;
  const id = clickedNode?.id;
  const member = (window.allNodes || []).find((n) => n.id === id);
  const master = member || { ...clickedNode, kinBridge: true };

  lastFocusedNode = master;
  lastFocusedLink = null;

  prioritizeClickOverFilters();
  if (redraw) syncDrawnPeople();

  lastFocusedNode = allNodes.find((n) => n.id === id) || master;
  if (!lastFocusedNode) return;

  // Keep any open sheet closed — click explores the graph neighborhood only
  hideCharacterSheet({ refit: false });

  emphasizeFocusedNode(lastFocusedNode.id, {
    raiseId: lastFocusedNode.id,
    duration: 220,
    raise: true,
  });
  if (arrange) applyFocusNeighborSpread(lastFocusedNode.id, { animate: true, frame });
  syncKinControl();
  syncFocusChip();
}

/** Bring in the selected person's family core, and keep it on the graph. */
function showFamilyCore(personId) {
  if (lastFocusedNode?.id !== personId || focusScope === "nucleus") return;
  inviteFamilyCore(personId);
  syncDrawnPeople();
  applyFocusNeighborSpread(personId, { animate: true });
  syncKinControl();
  syncFocusChip();
}

function bindSheetRelationPathToggles(root) {
  const t = window.t || ((k) => k);
  root?.querySelectorAll("[data-rel-path-toggle]").forEach((btn) => {
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const detail = btn.parentElement?.querySelector(".rel-path-detail");
      if (!detail) return;
      const open = detail.hasAttribute("hidden");
      if (open) detail.removeAttribute("hidden");
      else detail.setAttribute("hidden", "");
      btn.setAttribute("aria-expanded", open ? "true" : "false");
      btn.textContent = open ? t("kinPathHideDetail") : t("kinPathShowDetail");
    });
  });
}

function syncSheetNucleusButtons(root) {
  root?.querySelectorAll("[data-family-nucleus]").forEach((btn) => {
    const id = btn.getAttribute("data-family-nucleus");
    const active = focusScope === "nucleus" && lastFocusedNode?.id === id;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
    const chips = root.querySelector(`[data-nucleus-chips="${id}"]`);
    chips?.classList.toggle("is-hidden", !active);
  });
  root?.querySelectorAll("[data-nucleus-kind]").forEach((chip) => {
    const id = chip.getAttribute("data-nucleus-person");
    const kind = chip.getAttribute("data-nucleus-kind");
    const active =
      focusScope === "nucleus" &&
      lastFocusedNode?.id === id &&
      nucleusKind === kind;
    chip.classList.toggle("is-active", active);
    chip.setAttribute("aria-pressed", active ? "true" : "false");
  });
}

function activateFamilyNucleus(personId, kind = "all") {
  const person =
    allNodes.find((n) => n.id === personId) ||
    (window.allNodes || []).find((n) => n.id === personId);
  if (!person) return false;
  cancelHoverRestore();
  activeHover = null;
  lastFocusedNode = person;
  lastFocusedLink = null;
  focusScope = "nucleus";
  nucleusKind =
    kind === "parents" || kind === "children" || kind === "siblings"
      ? kind
      : "all";
  // Rebuild so nucleus members (spouse / parents / children / siblings) are
  // rendered even when the chapter filter would hide them.
  rebuildCurrentGraph();
  emphasizeFamilyNucleus(personId, {
    raiseId: personId,
    duration: 220,
    raise: true,
    kind: nucleusKind,
  });
  applyFocusNeighborSpread(personId, { animate: true });
  // Show nucleus on the graph (chip), not behind an open sheet
  hideCharacterSheet({ refit: false });
  syncFocusChip();
  return true;
}

function bindSheetFamilyNucleus(root) {
  root?.querySelectorAll("[data-family-nucleus]").forEach((btn) => {
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const id = btn.getAttribute("data-family-nucleus");
      const person =
        allNodes.find((n) => n.id === id) ||
        (window.allNodes || []).find((n) => n.id === id) ||
        lastFocusedNode;
      if (!person || person.id !== id) return;

      if (focusScope === "nucleus" && lastFocusedNode?.id === id) {
        focusScope = "depth";
        nucleusKind = "all";
        cancelHoverRestore();
        activeHover = null;
        syncDrawnPeople();
        emphasizeFocusedNode(id, {
          raiseId: id,
          duration: 200,
          raise: true,
        });
      } else {
        activateFamilyNucleus(id, "all");
      }
      syncSheetNucleusButtons(root);
    });
  });

  root?.querySelectorAll("[data-nucleus-kind]").forEach((chip) => {
    chip.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const id = chip.getAttribute("data-nucleus-person");
      const kind = chip.getAttribute("data-nucleus-kind") || "all";
      if (!id) return;
      activateFamilyNucleus(id, kind);
      syncSheetNucleusButtons(root);
    });
  });
}

function bindSheetRelationJumps(root) {
  root?.querySelectorAll("[data-jump-person]").forEach((btn) => {
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const id = btn.getAttribute("data-jump-person");
      const person = nodeById(id);
      if (person) focusNode(person);
    });
  });
  bindSheetRelationPathToggles(root);
  bindSheetRelationSearch(root);
  bindSheetFamilyNucleus(root);
}

let relationColResizeHandlers = null;

function bindRelationColumnResize(root) {
  const split = root?.querySelector(".relation-split");
  const handle = root?.querySelector("[data-relation-splitter]");
  const left = root?.querySelector(".profile-pane--left");
  const right = root?.querySelector(".profile-pane--right");
  if (!split || !handle || !left || !right) return;

  if (relationColResizeHandlers) {
    window.removeEventListener(
      "pointermove",
      relationColResizeHandlers.onMove
    );
    window.removeEventListener("pointerup", relationColResizeHandlers.onUp);
    relationColResizeHandlers = null;
  }

  const stored = Number(localStorage.getItem("cm_relation_split"));
  if (Number.isFinite(stored) && stored >= 28 && stored <= 72) {
    left.style.flex = `0 0 ${stored}%`;
    right.style.flex = `1 1 ${100 - stored}%`;
  }

  let dragging = false;
  const onMove = (event) => {
    if (!dragging) return;
    const rect = split.getBoundingClientRect();
    const vertical =
      window.getComputedStyle(split).flexDirection === "column";
    const size = vertical ? rect.height : rect.width;
    if (size < 80) return;
    const offset = vertical
      ? event.clientY - rect.top
      : event.clientX - rect.left;
    const clamped = Math.min(72, Math.max(28, (offset / size) * 100));
    left.style.flex = `0 0 ${clamped}%`;
    right.style.flex = `1 1 ${100 - clamped}%`;
    localStorage.setItem("cm_relation_split", String(Math.round(clamped)));
  };
  const onUp = () => {
    if (!dragging) return;
    dragging = false;
    document.body.classList.remove("is-resizing-cols");
    handle.classList.remove("is-active");
  };
  handle.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    dragging = true;
    document.body.classList.add("is-resizing-cols");
    handle.classList.add("is-active");
    handle.setPointerCapture?.(event.pointerId);
  });
  relationColResizeHandlers = { onMove, onUp };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
}

function bindModalWidthResize(modal) {
  if (!modal || modal.dataset.widthResizeBound) return;
  modal.dataset.widthResizeBound = "1";
  let handle = modal.querySelector(".modal-resize-handle");
  if (!handle) {
    handle = document.createElement("div");
    handle.className = "modal-resize-handle";
    handle.dataset.i18nTitle = "resizeWindow"; // applyStaticI18n() follows the language
    handle.title = window.t("resizeWindow");
    handle.setAttribute("role", "separator");
    handle.setAttribute("aria-orientation", "vertical");
    modal.prepend(handle);
  }

  const applyWidth = (px) => {
    const min = modal.classList.contains("is-dual") ? 520 : 320;
    const max = Math.min(window.innerWidth * 0.92, 1100);
    const w = Math.min(max, Math.max(min, px));
    modal.style.width = `${w}px`;
    localStorage.setItem(
      modal.classList.contains("is-dual") ? "cm_modal_w_dual" : "cm_modal_w",
      String(Math.round(w))
    );
  };

  const restore = () => {
    const key = modal.classList.contains("is-dual")
      ? "cm_modal_w_dual"
      : "cm_modal_w";
    const stored = Number(localStorage.getItem(key));
    if (stored > 0) applyWidth(stored);
    else modal.style.width = "";
  };

  let dragging = false;
  handle.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    dragging = true;
    document.body.classList.add("is-resizing-modal");
    handle.classList.add("is-active");
  });
  window.addEventListener("pointermove", (event) => {
    if (!dragging) return;
    applyWidth(window.innerWidth - event.clientX);
  });
  window.addEventListener("pointerup", () => {
    if (!dragging) return;
    dragging = false;
    document.body.classList.remove("is-resizing-modal");
    handle.classList.remove("is-active");
  });

  modal._restoreModalWidth = restore;
  restore();
}

function showModalContent(nodeA, nodeB = null, relationInfo = null) {
  if (editingPersonId) return;
  const modal = document.getElementById("modalContainer");
  const content = document.getElementById("modalContent");
  modal.classList.remove("hidden");
  document.body.style.overflow = "hidden";
  bindModalWidthResize(modal);

  if (nodeB) {
    modal.classList.add("is-dual");
    content.classList.add("modal-flex");
    content.innerHTML = `
      <div class="relation-view">
        <header class="relation-header">
          <div class="relation-header-kicker">${escapeHtml(
            (window.t || ((k) => k))("relation")
          )}</div>
          <button
            type="button"
            class="sheet-edit-btn"
            data-edit-link-source="${escapeHtml(linkEnds(lastFocusedLink).sourceId)}"
            data-edit-link-target="${escapeHtml(linkEnds(lastFocusedLink).targetId)}"
            title="${escapeHtml((window.t || ((k) => k))("edit"))}"
          >
            <i class="fa-solid fa-pen" aria-hidden="true"></i>
            <span>${escapeHtml((window.t || ((k) => k))("edit"))}</span>
          </button>
          <button
            type="button"
            class="sheet-edit-btn"
            data-add-link-source="${escapeHtml(nodeA.id)}"
            data-add-link-target="${escapeHtml(nodeB.id)}"
            title="${escapeHtml((window.t || ((k) => k))("addRelationship"))}"
          >
            <i class="fa-solid fa-plus" aria-hidden="true"></i>
            <span>${escapeHtml((window.t || ((k) => k))("addRelationship"))}</span>
          </button>
          ${relationInfo || ""}
        </header>
        <div class="relation-split">
          <div class="profile-pane profile-pane--left">
            ${renderPersonProfile(nodeA)}
          </div>
          <div
            class="relation-splitter"
            data-relation-splitter
            role="separator"
            aria-orientation="vertical"
            data-i18n-title="resizeColumns"
            title="${escapeHtml(window.t("resizeColumns"))}"
          ></div>
          <div class="profile-pane profile-pane--right">
            ${renderPersonProfile(nodeB)}
          </div>
        </div>
      </div>
    `;
    bindRelationColumnResize(content);
  } else {
    modal.classList.remove("is-dual");
    content.classList.remove("modal-flex");
    content.innerHTML = `
      <div class="profile-pane profile-pane--single">
        ${renderPersonProfile(nodeA)}
      </div>
    `;
  }
  modal._restoreModalWidth?.();
  bindSheetRelationJumps(content);
  bindSheetEntityLinks(content);
  bindSheetEditButton(content);
  bindSheetEditLink(content);
  syncSheetNucleusButtons(content);
  syncFocusChip();
}

function bindSheetEditLink(root) {
  root?.querySelectorAll("[data-edit-link-source], [data-add-link-source]").forEach((btn) => {
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const add = btn.hasAttribute("data-add-link-source");
      const prefix = add ? "data-add-link" : "data-edit-link";
      window.openPersonEditor(nodeById(btn.getAttribute(`${prefix}-source`)), {
        tab: "relations",
        otherId: btn.getAttribute(`${prefix}-target`),
        add,
      });
    });
  });
}

function bindSheetEditButton(root) {
  root?.querySelectorAll("[data-edit-person]").forEach((btn) => {
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const id = btn.getAttribute("data-edit-person");
      const person =
        allNodes.find((n) => n.id === id) ||
        (window.allNodes || []).find((n) => n.id === id) ||
        lastFocusedNode;
      if (!person || person.id !== id) return;
      window.openPersonEditor(person, { tab: btn.getAttribute("data-edit-tab") || "identity" });
    });
  });
}

function bindSheetEntityLinks(root) {
  if (!root || root.dataset.entityLinksBound) return;
  root.dataset.entityLinksBound = "1";
  root.addEventListener("click", (event) => {
    const entity = event.target?.closest?.(".narrative-entity");
    if (!entity || !root.contains(entity)) return;
    event.preventDefault();
    event.stopPropagation();
    if (entity.dataset.personId) {
      const person =
        (allNodes || []).find((item) => item.id === entity.dataset.personId) ||
        narrativeRoster().find((item) => item.id === entity.dataset.personId);
      if (!person) return;
      showGraphLayoutForPerson();
      focusNode(person);
      showModalContent(person);
      return;
    }
    if (entity.dataset.place) {
      hideCharacterSheet({ refit: false });
      showMapForPlace(entity.dataset.place);
    }
  });
}

/** Hide the character sheet without clearing graph focus / nucleus. */
function hideCharacterSheet({ refit = false } = {}) {
  if (editingPersonId) return;
  const modal = document.getElementById("modalContainer");
  if (!modal || modal.classList.contains("hidden")) {
    syncFocusChip();
    return;
  }
  modal.classList.add("hidden");
  modal.classList.remove("is-dual");
  document.body.style.overflow = "";
  syncFocusChip();

  // Never rebuild / auto-zoom on close — keep the user's pan/zoom
  if (lastFocusedNode || lastFocusedLink) {
    restorePersistentEmphasis();
  }
}

/** Everybody in view, at the places they are going back to. */
function fitWholeChapter() {
  const box = document.getElementById("graphContainer")?.getBoundingClientRect();
  if (!box) return;
  const at = (n) => ({ ...n, x: n.homeX ?? n.x, y: n.homeY ?? n.y });
  fitGraphNodesInView((allNodes || []).map(at), box.width, box.height);
}

function clearGraphSelection() {
  if (editingPersonId) return;
  cancelHoverRestore();
  clearTimeout(nodeClickTimer);
  nodeClickTimer = null;
  activeHover = null;
  heldLink = null;
  pairHoverNeighborId = null;
  d3.selectAll("body > .tooltip, .tooltip, .link-tooltip").style(
    "display",
    "none"
  );

  const modal = document.getElementById("modalContainer");
  const modalOpen = modal && !modal.classList.contains("hidden");
  const hadFocus = Boolean(lastFocusedNode || lastFocusedLink);

  lastFocusedNode = null;
  lastFocusedLink = null;
  focusScope = "depth";
  nucleusKind = "all";
  syncDrawnPeople();
  syncKinControl();

  if (modalOpen) {
    modal.classList.add("hidden");
    modal.classList.remove("is-dual");
    document.body.style.overflow = "";
  }

  syncFocusChip();

  if (modalOpen || hadFocus) {
    restoreFocusNeighborSpread({ animate: true });
    d3.selectAll(".node circle")
      .transition()
      .duration(220)
      .attr("fill", (d) => nodeSexFill(d.sex));
    if (activeNarrativeCast?.size && isNarrativeCastShown()) {
      emphasizeNarrativeCast(activeNarrativeCast, { duration: 220 });
      frameNarrativeCast(); // back to following the event
    } else {
      clearGraphEmphasis(220);
      if (isChapterScope() && !isLayeredLayout()) fitWholeChapter();
    }
  } else if (activeNarrativeCast?.size) {
    // Nobody was selected: show everybody, until the next event or the next click like this one
    pausedEventKey = currentEventKey();
    releaseNarrativeFriseHighlight();
    fitWholeChapter();
  } else if (isEventPaused()) {
    pausedEventKey = "";
    syncNarrativeCastFromTime({ force: true });
    frameNarrativeCast();
  } else {
    restoreFocusNeighborSpread({ animate: false });
    clearGraphEmphasis(120);
  }
}

/** Close sheet only — keep focus / nucleus on the graph. */
function closeModal() {
  hideCharacterSheet({ refit: false });
}

function syncFocusChip() {
  const chip = document.getElementById("focusChip");
  const label = document.getElementById("focusChipLabel");
  const meta = document.getElementById("focusChipMeta");
  if (!chip) return;

  const modal = document.getElementById("modalContainer");
  const sheetOpen = modal && !modal.classList.contains("hidden");
  const person = lastFocusedNode;
  // Always show when a person is focused and the sheet is closed (desktop + mobile)
  const show = Boolean(person) && !sheetOpen && !lastFocusedLink;

  chip.classList.toggle("is-hidden", !show);
  if (!show || !person) return;

  const t = window.t || ((k) => k);
  if (label) label.textContent = person.name || "";
  if (meta) {
    meta.textContent =
      focusScope === "nucleus"
        ? t(
            nucleusKind === "parents"
              ? "sheetNucleusParents"
              : nucleusKind === "children"
                ? "sheetNucleusChildren"
                : nucleusKind === "siblings"
                  ? "sheetNucleusSiblings"
                  : "sheetFamilyNucleus"
          )
        : kinSelection()
          ? t("focusChipFamily", { n: kinSelection().relatives.size })
          : t("focusChipNeighborhood");
  }
}

function bindFocusChip() {
  const chip = document.getElementById("focusChip");
  if (!chip || chip.dataset.bound) return;
  chip.dataset.bound = "1";
  chip.querySelector("[data-focus-reopen]")?.addEventListener("click", () => {
    if (!lastFocusedNode) return;
    showModalContent(lastFocusedNode);
    syncFocusChip();
  });
  chip.querySelector("[data-focus-clear]")?.addEventListener("click", () => {
    clearGraphSelection();
  });
}

function formatName(name) {
  const parts = name.split("/");
  if (parts.length === 3) {
    const firstName = parts[0].trim();
    const surname = parts[1].toUpperCase();
    const lastName = parts[2].trim();
    return `${firstName} ${surname} ${lastName}`.trim();
  }
  return name.trim();
}

function wantsKoreaderImport() {
  const params = new URLSearchParams(window.location.search);
  const source = String(params.get("source") || "").toLowerCase();
  return source === "koreader" || params.get("koreader") === "1";
}

/**
 * The token from the URL is remembered so the installed app, whose start URL
 * cannot carry the secret, still opens in live mode.
 */
function companionToken() {
  const fromUrl = String(new URLSearchParams(window.location.search).get("token") || "").trim();
  try {
    if (fromUrl) localStorage.setItem("cm_companion_token", fromUrl);
    return fromUrl || localStorage.getItem("cm_companion_token") || "";
  } catch (e) {
    return fromUrl;
  }
}

function wantsLiveCompanion() {
  const params = new URLSearchParams(window.location.search);
  return Boolean(companionToken()) && params.get("live") === "1";
}

function isKoreaderMode() {
  return wantsKoreaderImport() || wantsLiveCompanion();
}

function formatLiveSyncTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const lang = typeof window.getLang === "function" ? window.getLang() : "fr";
  const locale = lang === "fr" ? "fr-FR" : lang === "es" ? "es-ES" : "en-GB";
  return date.toLocaleString(locale, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function latestLiveSyncIso(state) {
  // Only the tablet moves the position; updated_at also changes when an edit is saved here
  const stamp = Date.parse(state?.position_updated_at || state?.updated_at || "");
  return Number.isFinite(stamp) ? new Date(stamp).toISOString() : "";
}

function isPublicStaticHost() {
  const host = window.location.hostname;
  return (
    window.location.protocol === "https:" &&
    host !== "localhost" &&
    host !== "127.0.0.1"
  );
}

function bareGedcomId(id) {
  return String(id || "")
    .replace(/@/g, "")
    .trim();
}

function noteHasLabel(notes, label) {
  const needle = String(label || "")
    .trim()
    .toLowerCase();
  if (!needle) return false;
  return (notes || []).some((n) =>
    String(n || "")
      .toLowerCase()
      .includes(needle)
  );
}

function appendNoteLine(node, line) {
  if (!line) return;
  if (!Array.isArray(node.notes)) node.notes = [];
  node.notes.push(line);
}

function sidecarList(value) {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== "object") return [];
  return Object.keys(value)
    .sort((a, b) => Number(a) - Number(b) || String(a).localeCompare(String(b)))
    .map((key) => value[key])
    .filter((item) => item != null && item !== "");
}

function normalizeSidecarPayload(sidecar) {
  if (!sidecar || typeof sidecar !== "object") return sidecar;
  sidecarList(sidecar.books).forEach((book) => {
    sidecarList(book.chapters).forEach((chapter) => {
      if (!chapter?.narrative) return;
      chapter.narrative.moments = sidecarList(chapter.narrative.moments).map((moment) => ({
        ...moment,
        characters: sidecarList(moment?.characters),
      }));
    });
    book.chapters = sidecarList(book.chapters);
  });
  sidecar.books = sidecarList(sidecar.books);
  // The tablet may write an empty list as {}
  sidecar.places = sidecarList(sidecar.places).map((place) => ({ ...place, aliases: sidecarList(place.aliases) }));
  Object.values(sidecar.people || {}).forEach((person) => {
    if (!person || typeof person !== "object") return;
    person.quotes = sidecarList(person.quotes);
    person.aliases = sidecarList(person.aliases);
    person.events = sidecarList(person.events);
  });
  return sidecar;
}

function sidecarPersonForNode(sidecar, node) {
  const people = sidecar?.people || {};
  const bare = bareGedcomId(node.id);
  if (people[bare]) return people[bare];
  if (people[node.id]) return people[node.id];
  const want = String(node.name || "")
    .trim()
    .toLowerCase();
  return (
    Object.values(people).find(
      (p) => String(p?.name || "").trim().toLowerCase() === want
    ) || null
  );
}

function applySidecarToParsed(parsed, sidecar) {
  if (!parsed?.nodes || !sidecar || sidecar.format !== "xray-character-map-sidecar") {
    return parsed;
  }
  parsed.nodes.forEach((node) => {
    const extra = sidecarPersonForNode(sidecar, node);
    if (!extra) return;
    if (!node.occupation && (extra.occupation || extra.role)) {
      node.occupation = extra.occupation || extra.role;
    }
    if ((!node.birth || (!node.birth.date && !node.birth.place)) && (extra.birth_date || extra.birth_place)) {
      node.birth = {
        date: extra.birth_date || node.birth?.date || null,
        place: extra.birth_place || node.birth?.place || null,
      };
    } else if (node.birth) {
      if (!node.birth.date && extra.birth_date) node.birth.date = extra.birth_date;
      if (!node.birth.place && extra.birth_place) node.birth.place = extra.birth_place;
    }
    if (extra.death_date || extra.death_place) {
      node.death = node.death || { date: null, place: null, status: true };
      node.death.status = true;
      if (!node.death.date && extra.death_date) node.death.date = extra.death_date;
      if (!node.death.place && extra.death_place) node.death.place = extra.death_place;
    }
    sidecarList(extra.aliases).forEach((alias) => {
      const name = String(alias || "").trim();
      if (!name) return;
      if (!Array.isArray(node.nicknames)) node.nicknames = [];
      if (node.nicknames.some((item) => String(item).toLowerCase() === name.toLowerCase())) {
        return;
      }
      if (String(node.name || "").toLowerCase() === name.toLowerCase()) return;
      node.nicknames.push(name);
    });
    if (node.nicknames?.length) node.nickname = node.nicknames.join(" · ");
    const opinions = extra.opinions || extra.political_opinions;
    if (extra.physical_traits && !noteHasLabel(node.notes, "Traits physiques")) {
      appendNoteLine(node, `Traits physiques : ${extra.physical_traits}`);
    }
    if (extra.mental_traits && !noteHasLabel(node.notes, "Traits mentaux")) {
      appendNoteLine(node, `Traits mentaux : ${extra.mental_traits}`);
    }
    if (extra.role && !noteHasLabel(node.notes, "Rôle")) {
      appendNoteLine(node, `Rôle : ${extra.role}`);
    }
    if (opinions && !noteHasLabel(node.notes, "Opinions")) {
      appendNoteLine(node, `Opinions : ${opinions}`);
    }
    if (extra.decisive_actions && !noteHasLabel(node.notes, "Actions décisives")) {
      appendNoteLine(node, `Actions décisives principales : ${extra.decisive_actions}`);
    }
    if (extra.first_mention) {
      if (!Array.isArray(node.firstMentions)) node.firstMentions = [];
      if (!node.firstMentions.includes(extra.first_mention)) {
        node.firstMentions.push(extra.first_mention);
      }
    }
    if (extra.visible_from && typeof extra.visible_from === "object") {
      node.visibleFrom = extra.visible_from;
    }
    sidecarList(extra.quotes).forEach((q) => {
      const text = typeof q === "string" ? q : q?.text;
      if (!text) return;
      if (!Array.isArray(node.quotes)) node.quotes = [];
      if (!node.quotes.includes(text)) node.quotes.push(text);
    });
    const extraEvents = sidecarList(extra.events);
    if ((!node.events || !node.events.length) && extraEvents.length) {
      node.events = extraEvents.map((ev) => ({
        value: ev.value || "",
        type: ev.type || null,
        date: ev.date || null,
        place: ev.place || null,
        notes: ev.note ? [ev.note] : ev.notes || [],
      }));
    }
    if (Array.isArray(node.notes)) {
      const seen = new Set();
      node.notes = node.notes.filter((line) => {
        const key = String(line || "").trim();
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    }
  });
  // Links removed on the reader's device that the family records would still imply
  const removed = new Set(sidecarList(sidecar.removed_links).map(String));
  if (removed.size && Array.isArray(parsed.links)) {
    parsed.links = parsed.links.filter((link) => {
      if (link.type !== "family") return true;
      const { sourceId, targetId } = linkEnds(link);
      const a = barePersonId(sourceId);
      const b = barePersonId(targetId);
      const pair = [a, b].sort().join("|");
      const kind = String(link.relation || "").toLowerCase();
      const own = kind === "parent" ? `${a}|${b}|parent` : `${pair}|${kind}`;
      // Older plugin versions stored the pair alone, in either order
      return !removed.has(own) && !removed.has(`${a}|${b}`) && !removed.has(`${b}|${a}`);
    });
  }
  sidecarList(sidecar.pair_labels).forEach((pair) => {
    if (!pair?.label || !pair.a || !pair.b || !Array.isArray(parsed.links)) return;
    const key = [barePersonId(pair.a), barePersonId(pair.b)].sort().join("|");
    parsed.links.forEach((link) => {
      if (chapterPairKey(link) === key) {
        link.pairLabel = pair.label;
        link.between = pair.between;
      }
    });
  });
  return parsed;
}

function parseLooseNarrativeDate(value) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (iso) {
    const hh = iso[4] || "12";
    const mm = iso[5] || "00";
    const ss = iso[6] || "00";
    const d = new Date(`${iso[1]}-${iso[2]}-${iso[3]}T${hh}:${mm}:${ss}`);
    return Number.isNaN(+d) ? null : d;
  }
  const yearMatch = raw.match(/\b(1[0-9]{3}|20[0-9]{2})\b/);
  if (!yearMatch) return null;
  const months = {
    janvier: 0, january: 0, jan: 0,
    fevrier: 1, février: 1, february: 1, feb: 1,
    mars: 2, march: 2, mar: 2,
    avril: 3, april: 3, apr: 3,
    mai: 4, may: 4,
    juin: 5, june: 5, jun: 5,
    juillet: 6, july: 6, jul: 6,
    aout: 7, août: 7, august: 7, aug: 7,
    septembre: 8, september: 8, sep: 8,
    octobre: 9, october: 9, oct: 9,
    novembre: 10, november: 10, nov: 10,
    decembre: 11, décembre: 11, december: 11, dec: 11,
  };
  const lower = raw.toLowerCase();
  let month = 0;
  let precision = "year";
  Object.keys(months).forEach((name) => {
    if (lower.includes(name)) {
      month = months[name];
      precision = "month";
    }
  });
  const dayMatch = raw.match(/\b([0-2]?\d|3[01])\b/);
  const day = precision === "month" && dayMatch ? Number(dayMatch[1]) : 15;
  if (dayMatch && precision === "month") precision = "day";
  const d = new Date(Number(yearMatch[1]), month, day, 12, 0, 0);
  d._precision = precision;
  return Number.isNaN(+d) ? null : d;
}

function toIsoLocal(date) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}:00`;
}

function foldPersonName(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[''`´’]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function resolveNarrativeCharacterId(raw, nodes) {
  const normalized = normalizeNarrativeCharacterId(raw);
  if (normalized.startsWith("@")) return normalized;
  const want = foldPersonName(raw);
  if (!want) return "";
  const hit = (nodes || []).find((n) => {
    if (foldPersonName(n.name) === want) return true;
    return (n.nicknames || []).some((nick) => foldPersonName(nick) === want);
  });
  return hit ? hit.id : raw;
}

function normalizeSidecarNarrative(narrative, nodes, chapterIndex) {
  if (!narrative) return null;
  const momentDates = sidecarList(narrative.moments)
    .map((moment) => parseLooseNarrativeDate(moment.at))
    .filter(Boolean);
  const startDate =
    parseLooseNarrativeDate(narrative.start) ||
    parseLooseNarrativeDate(narrative.date) ||
    parseLooseNarrativeDate(narrative.date_label) ||
    parseLooseNarrativeDate(narrative.spanLabel) ||
    momentDates[0] ||
    null;
  const endDate =
    parseLooseNarrativeDate(narrative.end) ||
    momentDates[momentDates.length - 1] ||
    startDate;
  const syntheticClock = !startDate;
  const base =
    startDate ||
    new Date(Date.UTC(2000, 0, Math.min(Math.max(Number(chapterIndex) || 1, 1), 28), 8, 0, 0));
  const finish = endDate && +endDate > +base ? endDate : new Date(+base + 8 * 3600 * 1000);
  let moments = sidecarList(narrative.moments).slice();
  if (!moments.length && (narrative.event || narrative.note || narrative.summary)) {
    moments = [
      {
        at: toIsoLocal(base),
        label: narrative.chapter_title || narrative.title || "",
        summary: narrative.event || narrative.note || narrative.summary,
        characters: [],
      },
    ];
  }
  const spanMs = Math.max(+finish - +base, moments.length * 30 * 60 * 1000, 1);
  const normalizedMoments = moments.map((moment, index) => {
    const parsedAt = parseLooseNarrativeDate(moment.at);
    const atDate =
      parsedAt || new Date(+base + Math.round((spanMs * index) / Math.max(moments.length, 1)));
    const pageHint = parseMomentPageHint(moment);
    return {
      ...moment,
      at: toIsoLocal(atDate),
      page: pageHint ? pageHint.start : moment.page,
      page_end: pageHint ? pageHint.end : moment.page_end,
      characters: sidecarList(moment.characters).map((c) => resolveNarrativeCharacterId(c, nodes)),
    };
  });
  const precision =
    startDate?._precision ||
    (String(narrative.start || narrative.date || "").length <= 7 ? "month" : "day");
  return {
    start: toIsoLocal(base),
    end: toIsoLocal(finish),
    spanLabel:
      narrative.spanLabel ||
      narrative.date_label ||
      narrative.date ||
      // The span of a chapter still being read is not known
      (narrative.reached_only ? "" : narrative.chapter_title || narrative.title) ||
      "",
    location: narrative.location || narrative.place || "",
    note: narrative.note || "",
    sourceQuote: narrative.sourceQuote || narrative.source_quote || "",
    precision: narrative.precision || precision,
    syntheticClock,
    moments: normalizedMoments,
    reachedOnly: Boolean(narrative.reached_only),
    travels: sidecarList(narrative.travels),
  };
}

function sidecarChapterEntries(sidecar) {
  const entries = [];
  (sidecar?.books || []).forEach((book) => {
    (book.chapters || []).forEach((ch) => {
      entries.push({
        bookIndex: book.index,
        chapterIndex: ch.chapter_index,
        title: ch.title || "",
        narrative: ch.narrative || null,
        // Everybody the chapter's text names, as the tablet found them; absent from older files
        named: sidecarList(ch.named),
        // The same for places, by name
        namedPlaces: sidecarList(ch.named_places),
      });
    });
  });
  entries.sort((a, b) => {
    if ((a.bookIndex || 0) !== (b.bookIndex || 0)) return (a.bookIndex || 0) - (b.bookIndex || 0);
    return (a.chapterIndex || 0) - (b.chapterIndex || 0);
  });
  return entries;
}

function pickSidecarChapter(sidecar, preferredChapter, preferredBook) {
  const entries = sidecarChapterEntries(sidecar);
  if (!entries.length) return null;
  const wantChapter = Number(preferredChapter || sidecar.chapter_index);
  const wantBook = Number(preferredBook || sidecar.book_index || 0);
  const exact = entries.find(
    (e) =>
      Number(e.chapterIndex) === wantChapter &&
      (!wantBook || Number(e.bookIndex || 0) === wantBook)
  );
  if (exact) return exact;
  if (wantBook) {
    const sameBook = entries.filter((e) => Number(e.bookIndex || 0) === wantBook);
    if (sameBook.length) {
      return (
        sameBook.find((e) => Number(e.chapterIndex) === wantChapter) ||
        sameBook[sameBook.length - 1]
      );
    }
    const previous = entries.filter((e) => Number(e.bookIndex || 0) < wantBook);
    if (previous.length) return previous[previous.length - 1];
  }
  return entries[entries.length - 1];
}

function catalogChapterNumber(file, label) {
  const upTo = String(file || "").match(/up-to-chapter-(\d+)/i);
  if (upTo) return Number(upTo[1]);
  if (/prologue|chapitre 1|chapter 1/i.test(String(label || ""))) return 1;
  return 0;
}

function catalogSeriesSequence(file) {
  const books = window.__catalogBooks || [];
  const normalized = String(file || "");
  const currentBook = books.find((book) =>
    (book.chapters || []).some(
      (ch) => String(ch.file || "").replace(/^.*\/ged\//, "/ged/") === normalized ||
        String(ch.file || "") === normalized
    )
  );
  if (!currentBook) return [];
  const series = currentBook.series || currentBook.title;
  const sequence = [];
  books
    .filter((book) => (book.series || book.title) === series)
    .forEach((book, bookIdx) => {
      (book.chapters || []).forEach((ch) => {
        sequence.push({
          kind: "catalog",
          file: ch.file,
          seriesTitle: series,
          bookTitle: book.title,
          bookIndex: bookIdx + 1,
          chapterIndex: catalogChapterNumber(ch.file, ch.label),
          title: ch.title || "",
          label: ch.label || "",
          narrative: ch.narrative || null,
        });
      });
    });
  return sequence;
}

function isSidecarGateVisible(gate, ctx) {
  if (!gate || typeof gate !== "object") return true;
  const gBook = Number(gate.book_index);
  const cBook = Number(ctx?.book_index);
  if (gBook && cBook) {
    if (cBook < gBook) return false;
    if (cBook > gBook) return true;
  }
  const gChap = Number(gate.chapter_index);
  const cChap = Number(ctx?.chapter_index);
  if (gChap && cChap) {
    if (cChap < gChap) return false;
    if (cChap > gChap) return true;
  }
  return true;
}

function readingScopeValue(value) {
  return value === "volume" || value === "series" ? value : "chapter";
}

function chapterEntryInReadingScope(entry, bookIndex, chapterIndex, scope) {
  const book = Number(entry?.bookIndex || 0);
  const chapter = Number(entry?.chapterIndex || 0);
  const wantBook = Number(bookIndex || 0);
  const wantChapter = Number(chapterIndex || 0);
  const mode = readingScopeValue(scope);
  if (!wantBook && !wantChapter) return true;
  if (mode === "chapter") {
    return book === wantBook && (!wantChapter || chapter === wantChapter);
  }
  if (mode === "volume") {
    return book === wantBook && (!wantChapter || chapter <= wantChapter);
  }
  if (wantBook && book > wantBook) return false;
  if (wantBook && book < wantBook) return true;
  return !wantChapter || chapter <= wantChapter;
}

function foldPlaceName(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function hayHasNeedle(hay, needle) {
  if (!hay || !needle || needle.length < 4) return false;
  return ` ${hay} `.includes(` ${needle} `);
}

function hayWithoutNeedles(hay, needles) {
  let out = ` ${hay} `;
  (needles || [])
    .slice()
    .sort((a, b) => b.length - a.length)
    .forEach((needle) => {
      if (!needle) return;
      out = out.split(` ${needle} `).join(" ");
    });
  return out.trim();
}

function needleCoveredByLonger(hay, needle, longerNeedles) {
  const longer = (longerNeedles || []).filter(
    (item) => item && item !== needle && item.length > needle.length
  );
  if (!longer.length) return false;
  return !hayHasNeedle(hayWithoutNeedles(hay, longer), needle);
}

function personScopeNeedles(node, sidecar) {
  const blocked = new Set(["le roi", "roi de france", "la reine"]);
  const extra = sidecar ? sidecarPersonForNode(sidecar, node) : null;
  return [
    node?.name,
    node?.nickname,
    ...(node?.nicknames || []),
    ...sidecarList(extra?.aliases),
  ]
    .map((name) => foldPlaceName(name))
    .filter((name) => name.length >= 4 && !blocked.has(name));
}

function narrativeScopeTexts(narrative) {
  if (!narrative) return [];
  const texts = [
    narrative.location,
    narrative.place,
    narrative.note,
    narrative.event,
    narrative.summary,
  ];
  sidecarList(narrative.moments).forEach((moment) => {
    texts.push(moment?.place, moment?.location, moment?.label, moment?.summary);
  });
  // A place can be only where a journey starts or ends
  sidecarList(narrative.travels).forEach((travel) => {
    texts.push(travel?.from, travel?.from_place, travel?.to, travel?.to_place, travel?.label, travel?.summary);
  });
  return texts.filter(Boolean);
}

function collectNarrativePersonIds(narrative, nodes) {
  const ids = new Set();
  if (!narrative) return ids;
  const hayParts = narrativeScopeTexts(narrative);
  sidecarList(narrative.moments).forEach((moment) => {
    sidecarList(moment?.characters).forEach((raw) => {
      const id = resolveNarrativeCharacterId(raw, nodes);
      if ((nodes || []).some((node) => node.id === id)) ids.add(id);
    });
    hayParts.push(moment?.label, moment?.summary, moment?.text, moment?.note);
    sidecarList(moment?.characters).forEach((raw) => hayParts.push(raw));
  });
  const hay = foldPlaceName(hayParts.filter(Boolean).join(" \n "));
  const hits = [];
  (nodes || []).forEach((node) => {
    personScopeNeedles(node).forEach((name) => {
      if (hayHasNeedle(hay, name)) hits.push({ id: node.id, needle: name });
    });
  });
  const longer = hits.map((hit) => hit.needle);
  hits.forEach((hit) => {
    if (!needleCoveredByLonger(hay, hit.needle, longer)) ids.add(hit.id);
  });
  return ids;
}

function collectScopePersonIds(sidecar, nodes, bookIndex, chapterIndex, scope) {
  const ids = new Set();
  const hayParts = [];
  sidecarChapterEntries(sidecar)
    .filter((entry) =>
      chapterEntryInReadingScope(entry, bookIndex, chapterIndex, scope)
    )
    .forEach((entry) => {
      sidecarList(entry.named).forEach((raw) => {
        const id = normalizeNarrativeCharacterId(raw);
        if ((nodes || []).some((node) => node.id === id)) ids.add(id);
      });
      sidecarList(entry.narrative?.moments).forEach((moment) => {
        sidecarList(moment?.characters).forEach((raw) => {
          const id = resolveNarrativeCharacterId(raw, nodes);
          const hit = (nodes || []).find((node) => node.id === id);
          if (hit) ids.add(hit.id);
        });
        hayParts.push(moment?.label, moment?.summary, moment?.text, moment?.note);
        sidecarList(moment?.characters).forEach((raw) => hayParts.push(raw));
      });
      hayParts.push(entry.title, ...narrativeScopeTexts(entry.narrative));
    });
  const hay = foldPlaceName(hayParts.filter(Boolean).join(" \n "));
  const hits = [];
  (nodes || []).forEach((node) => {
    personScopeNeedles(node, sidecar).forEach((name) => {
      if (hayHasNeedle(hay, name)) hits.push({ id: node.id, needle: name });
    });
  });
  const longer = hits.map((hit) => hit.needle);
  hits.forEach((hit) => {
    if (!needleCoveredByLonger(hay, hit.needle, longer)) ids.add(hit.id);
  });
  return ids;
}

function nodeVisibleForReadingScope(node, ctx) {
  if (!isSidecarGateVisible(node.visibleFrom, ctx)) return false;
  const scope = readingScopeValue(graphFilters.scope);
  if (scope === "series") return true;
  if (ctx?.personIds?.has(node.id)) return true;
  const gate = node.visibleFrom;
  if (!gate || typeof gate !== "object") return false;
  const book = Number(ctx?.book_index || 0);
  const chapter = Number(ctx?.chapter_index || 0);
  const gBook = Number(gate.book_index);
  const gChap = Number(gate.chapter_index);
  if (scope === "chapter") {
    return Boolean(gBook && book && gBook === book && gChap && chapter && gChap === chapter);
  }
  if (!gBook || !book || gBook !== book) return false;
  if (gChap && chapter && gChap > chapter) return false;
  return true;
}

function placesForReadingScope(sidecar, bookIndex, chapterIndex, scope) {
  const places = sidecarList(sidecar?.places);
  if (!places.length) return [];
  const mode = readingScopeValue(scope);
  const book = Number(bookIndex || 0);
  const chapter = Number(chapterIndex || 0);
  if (!sidecar || (!book && !chapter)) return places;
  const mentioned = new Set();
  const personNeedles = [];
  Object.values(sidecar?.people || {}).forEach((person) => {
    [person?.name, ...sidecarList(person?.aliases)].forEach((name) => {
      const needle = foldPlaceName(name);
      if (needle.includes(" ") && needle.length >= 5) personNeedles.push(needle);
    });
  });
  sidecarChapterEntries(sidecar)
    .filter((entry) => chapterEntryInReadingScope(entry, book, chapter, mode))
    .forEach((entry) => {
      const named = new Set(entry.namedPlaces.map(foldPlaceName));
      places.forEach((place) => {
        if (named.has(foldPlaceName(place.name))) mentioned.add(place.name);
      });
      let hay = foldPlaceName(narrativeScopeTexts(entry.narrative).join(" \n "));
      personNeedles
        .slice()
        .sort((a, b) => b.length - a.length)
        .forEach((needle) => {
          hay = ` ${hay} `.split(` ${needle} `).join(" ").trim();
        });
      const hits = [];
      places.forEach((place) => {
        const names = [place.name].concat(place.aliases || []);
        names.forEach((name) => {
          const needle = foldPlaceName(name);
          if (hayHasNeedle(hay, needle)) hits.push({ place, needle });
        });
      });
      const longer = hits.map((hit) => hit.needle);
      hits.forEach((hit) => {
        if (!needleCoveredByLonger(hay, hit.needle, longer)) {
          mentioned.add(hit.place.name);
        }
      });
    });
  return places.filter((place) => {
    if (mentioned.has(place.name)) return true;
    const sourceBook = Number(place.source_book);
    if (mode === "chapter") return false;
    if (mode === "volume") return Boolean(sourceBook && book && sourceBook === book);
    if (sourceBook && book && sourceBook > book) return false;
    return true;
  });
}

function sidecarSeriesSequence(sidecar) {
  return sidecarChapterEntries(sidecar).map((entry) => {
    const book = (sidecar.books || []).find(
      (item) => Number(item.index) === Number(entry.bookIndex)
    );
    return {
      kind: "sidecar",
      seriesTitle: sidecar.series_name || "",
      bookTitle: book?.title || "",
      bookIndex: entry.bookIndex,
      chapterIndex: entry.chapterIndex,
      title: entry.title || "",
      narrative: entry.narrative || null,
    };
  });
}

function findCatalogNarrativeByFilename(fileName) {
  const base = String(fileName || "")
    .split("/")
    .pop()
    .toLowerCase();
  if (!base) return null;
  const books = window.__catalogBooks || [];
  for (const book of books) {
    for (const ch of book.chapters || []) {
      const chBase = String(ch.file || "")
        .split("/")
        .pop()
        .toLowerCase();
      if (chBase && chBase === base) return ch.narrative || null;
    }
  }
  return null;
}

document.addEventListener("DOMContentLoaded", function () {
  document
    .getElementById("gedcomFile")
    .addEventListener("change", handleFile, false);
  document
    .getElementById("xraySidecarFile")
    ?.addEventListener("change", handleSidecarFile, false);
  document
    .getElementById("koreaderFolder")
    ?.addEventListener("change", handleKoreaderFolder, false);

  let lastImportedGedText = null;
  let lastImportedGedName = null;
  let pendingSidecar = null;
  let activeSidecar = null;
  let lastHorizonBook = 0;
  let lastHorizonChapter = 0;
  let catalogFullNodes = null;
  let catalogFullLinks = null;

  function cloneGraphLinks(links) {
    return (links || []).map((l) => ({
      source: l.source,
      target: l.target,
      relation: l.relation,
      type: l.type,
      notes: l.notes,
      citations: l.citations,
    }));
  }

  function applyPlacesForReadingScope(bookIndex, chapterIndex) {
    const places = activeSidecar
      ? placesForReadingScope(
          activeSidecar,
          bookIndex,
          chapterIndex,
          graphFilters.scope
        )
      : [];
    window.PlacesMap?.setPlaces(places);
  }

  /** The links as they were at an earlier chapter: a tie changes with the story (`tie_history`). */
  function linksAsOf(ctx) {
    const wordsThen = new Map();
    sidecarList(activeSidecar?.tie_history).forEach(({ a, b, steps }) => {
      const reached = sidecarList(steps).filter((step) => isSidecarGateVisible(step, ctx));
      if (reached.length === sidecarList(steps).length) return; // as it is now
      const { words = [], back = [] } = reached.at(-1) || {};
      wordsThen.set(`@${a}@|@${b}@`, words);
      wordsThen.set(`@${b}@|@${a}@`, back);
    });
    if (!wordsThen.size) return cloneGraphLinks(importedFullLinks);
    const links = [];
    const reasons = new Map();
    cloneGraphLinks(importedFullLinks).forEach((link) => {
      const { sourceId, targetId } = linkEnds(link);
      const way = `${sourceId}|${targetId}`;
      if (link.type === "association" && wordsThen.has(way)) reasons.set(way, link);
      else links.push(link);
    });
    wordsThen.forEach((words, way) => {
      const [source, target] = way.split("|");
      const { notes = [], citations = [] } = reasons.get(way) || {};
      // The reason is the one of today: it does not explain what the two were before
      const isSame = (word) => reasons.get(way)?.relation === word;
      words.forEach((relation) => links.push({ source, target, relation, type: "association", notes: isSame(relation) ? notes : [], citations: isSame(relation) ? citations : [] }));
    });
    return links;
  }

  function applyChapterHorizon(bookIndex, chapterIndex) {
    writeFiltersToDom();
    lastHorizonBook = Number(bookIndex || 0);
    lastHorizonChapter = Number(chapterIndex || 0);
    applyPlacesForReadingScope(lastHorizonBook, lastHorizonChapter);
    if (!importedFullNodes || !importedFullLinks) return;
    stampLayoutAnchors(importedFullNodes, importedFullLinks);
    const scope = readingScopeValue(graphFilters.scope);
    const ctx = {
      book_index: lastHorizonBook,
      chapter_index: lastHorizonChapter,
    };
    let visible;
    if (activeSidecar && (scope === "chapter" || scope === "volume")) {
      ctx.personIds = collectScopePersonIds(
        activeSidecar,
        importedFullNodes,
        lastHorizonBook,
        lastHorizonChapter,
        scope
      );
      // The chapter's list never guesses, so it can lack somebody whom a page names
      const live = window.__liveState;
      if (Number(live?.book_index || 0) === lastHorizonBook && Number(live?.chapter_index || 0) === lastHorizonChapter) {
        readPeopleIds(live).forEach((id) => ctx.personIds.add(id));
      }
      visible = importedFullNodes.filter((node) =>
        nodeVisibleForReadingScope(node, ctx)
      );
      if (!visible.length) {
        visible = importedFullNodes.filter((node) =>
          isSidecarGateVisible(node.visibleFrom, ctx)
        );
      }
    } else {
      const hasGates = importedFullNodes.some((node) => node.visibleFrom);
      visible = hasGates
        ? importedFullNodes.filter((node) =>
            isSidecarGateVisible(node.visibleFrom, ctx)
          )
        : importedFullNodes;
    }
    // Family ties may go through anyone met by this chapter, and nobody met later
    setFamilyTree(
      importedFullNodes.filter((node) => !node.visibleFrom || isSidecarGateVisible(node.visibleFrom, ctx)),
      importedFullLinks
    );
    const ids = new Set(visible.map((node) => node.id));
    window.allNodes = visible.map((n) => ({ ...n }));
    window.allLinks = linksAsOf(ctx).filter((link) => {
      const source = typeof link.source === "object" ? link.source.id : link.source;
      const target = typeof link.target === "object" ? link.target.id : link.target;
      return ids.has(source) && ids.has(target);
    });
    rebuildCurrentGraph();
  }

  function applyCatalogChapterScope() {
    writeFiltersToDom();
    if (!catalogFullNodes) {
      if (window.allNodes?.length) rebuildCurrentGraph();
      return;
    }
    const scope = readingScopeValue(graphFilters.scope);
    let visible = catalogFullNodes;
    if (scope === "chapter") {
      const ids = collectNarrativePersonIds(currentNarrative, catalogFullNodes);
      if (ids.size) visible = catalogFullNodes.filter((node) => ids.has(node.id));
    }
    setFamilyTree(catalogFullNodes, catalogFullLinks);
    const idSet = new Set(visible.map((node) => node.id));
    window.allNodes = visible.map((node) => ({ ...node }));
    window.allLinks = cloneGraphLinks(catalogFullLinks).filter((link) => {
      const source = typeof link.source === "object" ? link.source.id : link.source;
      const target = typeof link.target === "object" ? link.target.id : link.target;
      return idSet.has(source) && idSet.has(target);
    });
    rebuildCurrentGraph();
  }

  window.reapplyReadingScope = function reapplyReadingScope() {
    if (importedFullNodes || activeSidecar) {
      applyChapterHorizon(lastHorizonBook, lastHorizonChapter);
      return;
    }
    if (catalogFullNodes) {
      applyCatalogChapterScope();
      return;
    }
    if (window.allNodes?.length) rebuildCurrentGraph();
  };

  function applyParsedGraph(parsedData, deferRebuild) {
    importedFullNodes = parsedData.nodes.map((n) => ({ ...n }));
    importedFullLinks = cloneGraphLinks(parsedData.links);
    stampLayoutAnchors(importedFullNodes, importedFullLinks);
    window.allNodes = importedFullNodes.map((n) => ({ ...n }));
    window.allLinks = cloneGraphLinks(importedFullLinks);
    setFamilyTree(importedFullNodes, importedFullLinks);
    if (!deferRebuild) rebuildCurrentGraph();
    enrichLinkTooltips();
  }

  function applyImportedGedcom(gedcomData, meta = {}) {
    lastImportedGedText = gedcomData;
    lastImportedGedName = meta.fileName || lastImportedGedName;
    const parsedData = parseGedcom(gedcomData);
    const sidecar = normalizeSidecarPayload(meta.sidecar || pendingSidecar || null);
    if (sidecar) applySidecarToParsed(parsedData, sidecar);
    activeSidecar = sidecar;
    applyPlacesForReadingScope(
      Number(meta.bookIndex || 0),
      Number(meta.chapterIndex || 0)
    );
    const deferBook = Number(meta.bookIndex || 0);
    const deferChapter = Number(meta.chapterIndex || 0);
    applyParsedGraph(parsedData, Boolean(deferBook || deferChapter));

    const chapter = sidecar
      ? pickSidecarChapter(sidecar, meta.chapterIndex, meta.bookIndex)
      : null;
    const narrative = chapter
      ? normalizeSidecarNarrative(
          { ...(chapter.narrative || {}), chapter_title: chapter.title },
          window.allNodes,
          chapter.chapterIndex
        )
      : meta.narrative ||
        (isKoreaderMode() ? null : findCatalogNarrativeByFilename(meta.fileName)) ||
        null;

    setGraphChrome({
      seriesTitle: sidecar?.series_name || meta.bookTitle || window.t("customFile"),
      bookTitle:
        (sidecar?.books || []).find(
          (book) => Number(book.index) === Number(chapter?.bookIndex || meta.bookIndex)
        )?.title || meta.bookTitle || sidecar?.series_name || window.t("customFile"),
      chapterLabel: meta.chapterLabel || meta.fileName || window.t("uploadedGed"),
      chapterTitle:
        meta.chapterTitle ||
        chapter?.title ||
        window.t("uploadedGed"),
      file: null,
      bookIndex: meta.bookIndex || chapter?.bookIndex,
      chapterIndex: meta.chapterIndex || chapter?.chapterIndex,
    });
    setChapterNarrative(narrative);
    renderKoreaderChapterSelect(sidecar, chapter);
    setChapterSequence(
      sidecarSeriesSequence(sidecar),
      chapter
        ? sidecarSeriesSequence(sidecar).findIndex(
            (entry) =>
              Number(entry.bookIndex || 0) === Number(chapter.bookIndex || 0) &&
              Number(entry.chapterIndex || 0) === Number(chapter.chapterIndex || 0)
          )
        : -1
    );
    const horizonBook = Number(meta.bookIndex || chapter?.bookIndex || 0);
    const horizonChapter = Number(meta.chapterIndex || chapter?.chapterIndex || 0);
    if (horizonBook || horizonChapter) {
      applyChapterHorizon(horizonBook, horizonChapter);
    }
    writeFiltersToDom();
    setLibraryCollapsed(true);
  }

  function unzipStored(buffer) {
    const bytes = new Uint8Array(buffer);
    const view = new DataView(buffer);
    const files = {};
    let offset = 0;
    const decoder = new TextDecoder();
    while (offset + 30 <= bytes.length) {
      if (
        bytes[offset] !== 0x50 ||
        bytes[offset + 1] !== 0x4b ||
        bytes[offset + 2] !== 0x03 ||
        bytes[offset + 3] !== 0x04
      ) {
        break;
      }
      const method = view.getUint16(offset + 8, true);
      const size = view.getUint32(offset + 18, true);
      const nameLen = view.getUint16(offset + 26, true);
      const extraLen = view.getUint16(offset + 28, true);
      const nameStart = offset + 30;
      const name = decoder.decode(bytes.subarray(nameStart, nameStart + nameLen));
      const dataStart = nameStart + nameLen + extraLen;
      if (method !== 0) {
        throw new Error(window.t("errZip"));
      }
      files[name.split("/").pop()] = decoder.decode(
        bytes.subarray(dataStart, dataStart + size)
      );
      offset = dataStart + size;
    }
    return files;
  }

  function loadCompanionBundle(files, fallbackName) {
    const names = Object.keys(files);
    const gedName = names.find((name) => /\.ged$/i.test(name));
    const sideName = names.find((name) => /\.xray\.json$/i.test(name));
    if (!gedName) throw new Error(window.t("koreaderFolderEmpty"));
    let manifest = {};
    if (files["manifest.json"]) {
      try {
        manifest = JSON.parse(files["manifest.json"]);
      } catch (_) {
        manifest = {};
      }
    }
    const params = new URLSearchParams(window.location.search);
    let sidecar = null;
    if (sideName) {
      sidecar = normalizeSidecarPayload(JSON.parse(files[sideName]));
      pendingSidecar = sidecar;
    }
    const chapterIndex = Number(
      manifest.chapter_index || params.get("chapter") || 0
    );
    applyImportedGedcom(files[gedName], {
      fileName: gedName || fallbackName,
      sidecar,
      bookTitle: manifest.series_name || sidecar?.series_name || window.t("customFile"),
      chapterLabel: chapterIndex || chapterIndex === 0
        ? window.t("chapterN", { n: chapterIndex })
        : gedName,
      chapterIndex,
      bookIndex: Number(manifest.book_index || params.get("book") || 0) || undefined,
    });
    setLiveCompanionBanner(manifest);
  }

  function currentViewChapter() {
    const entry = chapterSequence[chapterCursor];
    if (entry) {
      return {
        book: Number(entry.bookIndex || 0),
        chapter: Number(entry.chapterIndex || 0),
      };
    }
    return {
      book: Number(window.__nowPlaying?.bookIndex || 0),
      chapter: Number(window.__nowPlaying?.chapterIndex || 0),
    };
  }

  function isViewingLiveChapter(state) {
    if (state?.book_index == null && state?.chapter_index == null) return false;
    const view = currentViewChapter();
    return (
      Number(view.book || 0) === Number(state.book_index || 0) &&
      Number(view.chapter || 0) === Number(state.chapter_index || 0)
    );
  }

  function goToLiveChapter() {
    const state = window.__liveState;
    if (!state) return;
    const bookIndex = Number(state.book_index || 0);
    const chapterIndex = Number(state.chapter_index || 0);
    const sequence = sidecarSeriesSequence(activeSidecar);
    const index = sequence.findIndex(
      (entry) =>
        Number(entry.bookIndex || 0) === bookIndex &&
        Number(entry.chapterIndex || 0) === chapterIndex
    );
    if (index >= 0) {
      chapterCursor = index;
      const entry = sequence[index];
      applyChapterHorizon(entry.bookIndex, entry.chapterIndex);
      setChapterNarrative(
        normalizeSidecarNarrative(
          { ...(entry.narrative || {}), chapter_title: entry.title },
          window.allNodes,
          entry.chapterIndex
        )
      );
      lastLiveMomentKey = ""; // the timeline is back at the start of the chapter
      if (window.__nowPlaying) {
        setGraphChrome({
          ...window.__nowPlaying,
          bookTitle: entry.bookTitle || window.__nowPlaying.bookTitle,
          chapterLabel: window.t("chapterN", { n: shownChapter(entry.chapterIndex) }),
          chapterTitle: entry.title || window.__nowPlaying.chapterTitle,
          bookIndex: entry.bookIndex,
          chapterIndex: entry.chapterIndex,
        });
      }
      const select = document.getElementById("koreaderChapterSelect");
      if (select) select.value = `${entry.bookIndex || 0}:${entry.chapterIndex || 0}`;
      refreshChapterNav();
    } else if (bookIndex || chapterIndex) {
      applyChapterHorizon(bookIndex, chapterIndex);
    }
    applyLiveReadingPosition(state);
    setLiveCompanionBanner(state);
  }

  /** Back in the chapter being read: go to the reader's place in it. */
  function resumeLiveReadingPosition() {
    lastLiveMomentKey = "";
    applyLiveReadingPosition(window.__liveState);
  }

  let lastLiveMomentKey = "";
  /** The people that the pages read since the current event began have named. */
  function readPeopleIds(state) {
    return sidecarList(state?.read_people?.ids).map(normalizeNarrativeCharacterId);
  }

  function applyLiveReadingPosition(state) {
    if (!state || !isViewingLiveChapter(state) || !currentNarrative) return;
    const chapter = `${state.book_index || 0}:${state.chapter_index || 0}`;
    const idx = momentIndexForReadingPage(currentNarrative, state);
    const ids = readPeopleIds(state);
    // A chapter can name people before its first event
    if (idx < 0 && !ids.length) return;
    const before = currentNarrative.readPeople?.ids.join() || "";
    const drawn = new Set((window.allNodes || []).map((n) => n.id));
    if (ids.join() !== before && (importedFullNodes || []).some((n) => ids.includes(n.id) && !drawn.has(n.id))) {
      applyChapterHorizon(Number(state.book_index || 0), Number(state.chapter_index || 0));
    }
    currentNarrative.readPeople = { event: eventKeyOf(sortedNarrativeMoments(currentNarrative)[idx]), ids };
    const key = `${chapter}:${idx}`;
    currentNarrative.followKey = key;
    if (key !== lastLiveMomentKey && idx >= 0) {
      lastLiveMomentKey = key;
      goToNarrativeMoment(idx, {
        clearFocus: false,
        forceCast: !isSelectionPinned(),
      });
      return;
    }
    lastLiveMomentKey = key;
    if (ids.join() === before || currentEventKey() !== currentNarrative.readPeople.event) return;
    syncNarrativeCastFromTime({ force: !isSelectionPinned() });
    requestAnimationFrame(frameNarrativeCast);
  }

  function setLiveCompanionBanner(state) {
    const el = document.getElementById("liveCompanion");
    if (!el) return;
    if (!state) {
      el.classList.add("is-hidden");
      el.textContent = "";
      syncPlaceCard();
      return;
    }
    if (state.series_slug || state.book_index || state.chapter_index || state.chapter_index === 0) {
      window.__liveState = state;
    }
    el.classList.remove("is-hidden");
    let html = "";
    if (state.book_index == null && state.chapter_index == null && !state.updated_at) {
      html = `<span class="live-companion-dot" aria-hidden="true"></span>
        <span class="live-companion-status">${escapeHtml(
          state.series_name || window.t("liveWaiting")
        )}</span>`;
    } else {
      const pageLabel = window.t("livePageShort", { page: state.page || "?" });
      const syncIso = latestLiveSyncIso(state);
      const syncLabel = syncIso
        ? window.t("liveLastSync", { when: formatLiveSyncTime(syncIso) })
        : "";
      const canJump = state.book_index != null || state.chapter_index != null;
      const onLive = canJump && isViewingLiveChapter(state);
      const loading = Boolean(liveChapterLoading || state.snapshot_pending);
      el.classList.toggle("is-loading", loading);
      html = `<span class="live-companion-dot" aria-hidden="true"></span>
      <span class="live-companion-status">${escapeHtml(pageLabel)}</span>
      ${
        loading
          ? `<span class="live-companion-loading">${escapeHtml(
              window.t("liveChapterLoading")
            )}</span>`
          : ""
      }
      ${syncLabel ? `<span class="live-companion-meta">${escapeHtml(syncLabel)}</span>` : ""}
      ${
        canJump && !onLive && !loading
          ? `<button type="button" class="btn btn-primary live-go-chapter" id="liveGoChapter">${escapeHtml(
              window.t("liveGoToChapter")
            )}</button>`
          : ""
      }`;
    }
    if (el.dataset.liveHtml !== html) {
      el.dataset.liveHtml = html;
      el.innerHTML = html;
    }
    syncPlaceCard();
  }

  function handleFile(event) {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    const isZip = /\.zip$/i.test(file.name);
    reader.onload = function (e) {
      try {
        if (isZip) {
          loadCompanionBundle(unzipStored(e.target.result), file.name);
          return;
        }
        applyImportedGedcom(e.target.result, {
          fileName: file.name,
          bookTitle: window.t("customFile"),
          chapterTitle: window.t("uploadedGed"),
        });
      } catch (error) {
        setKoreaderStatus(error.message, true);
      }
    };
    if (isZip) reader.readAsArrayBuffer(file);
    else reader.readAsText(file);
  }

  function handleSidecarFile(event) {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function (e) {
      try {
        pendingSidecar = normalizeSidecarPayload(JSON.parse(e.target.result));
      } catch (error) {
        setKoreaderStatus(error.message, true);
        return;
      }
      if (lastImportedGedText) {
        applyImportedGedcom(lastImportedGedText, {
          fileName: lastImportedGedName,
          sidecar: pendingSidecar,
        });
        setKoreaderStatus(
          window.t("koreaderLoadedSidecar", {
            file: lastImportedGedName || file.name,
          })
        );
      }
    };
    reader.readAsText(file);
  }

  function readFileText(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error(window.t("errRead")));
      reader.readAsText(file);
    });
  }

  function fileBaseName(file) {
    const path = file.webkitRelativePath || file.name || "";
    return path.split("/").pop();
  }

  function sidecarNameForGed(gedName) {
    return String(gedName || "").replace(/\.ged$/i, ".xray.json");
  }

  function collectKoreaderFolderExports(fileList) {
    const files = Array.from(fileList || []);
    const sidecars = new Map();
    files.forEach((file) => {
      const name = fileBaseName(file);
      if (/\.xray\.json$/i.test(name)) sidecars.set(name.toLowerCase(), file);
    });
    return files
      .filter((file) => /\.ged$/i.test(fileBaseName(file)))
      .map((file) => {
        const name = fileBaseName(file);
        const sidecar = sidecars.get(sidecarNameForGed(name).toLowerCase()) || null;
        return {
          name,
          path: file.webkitRelativePath || name,
          file,
          sidecarFile: sidecar,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  }

  async function loadKoreaderFolderExport(entry) {
    const gedcomData = await readFileText(entry.file);
    let sidecar = null;
    if (entry.sidecarFile) {
      sidecar = normalizeSidecarPayload(JSON.parse(await readFileText(entry.sidecarFile)));
    }
    pendingSidecar = sidecar;
    applyImportedGedcom(gedcomData, {
      fileName: entry.name,
      sidecar,
      bookTitle: sidecar?.series_name || window.t("customFile"),
      chapterLabel: entry.name,
    });
    setKoreaderStatus(
      sidecar
        ? window.t("koreaderLoadedSidecar", { file: entry.name })
        : window.t("koreaderLoaded", { file: entry.name })
    );
  }

  function renderKoreaderFolderExports(entries) {
    const list = document.getElementById("koreaderFileList");
    if (!list) return;
    list.innerHTML = entries
      .map((entry, index) => {
        const sidecarLabel = entry.sidecarFile
          ? window.t("koreaderSidecarYes")
          : window.t("koreaderSidecarNo");
        return `<button type="button" class="koreader-file" data-folder-index="${index}">
            <strong>${escapeHtml(entry.name)}</strong>
            <span>${escapeHtml(entry.path)} · ${escapeHtml(sidecarLabel)}</span>
          </button>`;
      })
      .join("");
    list.querySelectorAll("[data-folder-index]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const entry = entries[Number(btn.dataset.folderIndex)];
        if (!entry) return;
        list.querySelectorAll(".koreader-file").forEach((el) => {
          el.classList.toggle("is-active", el === btn);
        });
        try {
          await loadKoreaderFolderExport(entry);
        } catch (error) {
          setKoreaderStatus(error.message, true);
        }
      });
    });
  }

  async function handleKoreaderFolder(event) {
    const entries = collectKoreaderFolderExports(event.target.files);
    event.target.value = "";
    setKoreaderPanelOpen(true);
    if (!entries.length) {
      setKoreaderStatus(window.t("koreaderFolderEmpty"), true);
      const list = document.getElementById("koreaderFileList");
      if (list) list.innerHTML = "";
      return;
    }
    setKoreaderStatus(window.t("koreaderFolderFound", { n: entries.length }));
    renderKoreaderFolderExports(entries);
    if (entries.length === 1) {
      try {
        await loadKoreaderFolderExport(entries[0]);
      } catch (error) {
        setKoreaderStatus(error.message, true);
      }
    }
  }

  window.searchGraph = function () {
    applyGraphFilters({ debounce: true });
  };

  function setLibraryStatus(message, isError = false) {
    const el = document.getElementById("libraryStatus");
    if (!el) return;
    if (!message) {
      el.hidden = true;
      el.textContent = "";
      return;
    }
    el.hidden = false;
    el.textContent = message;
    el.classList.toggle("error", isError);
  }

  function setGraphChrome({ seriesTitle, bookTitle, chapterLabel, chapterTitle, file, bookIndex, chapterIndex }) {
    const empty = document.getElementById("emptyState");
    const now = document.getElementById("nowPlaying");
    window.__nowPlaying = { seriesTitle, bookTitle, chapterLabel, chapterTitle, file, bookIndex, chapterIndex };
    if (empty) empty.classList.add("is-hidden");
    if (now) {
      now.innerHTML = `
        <div class="kicker">${escapeHtml(
          bookTitle || window.t("brandTitle")
        )}</div>
        <strong>${escapeHtml(
          chapterTitle || chapterLabel || window.t("graph")
        )}</strong>
        <span>${escapeHtml(chapterLabel || "")}</span>
      `;
      now.classList.add("is-visible");
    }
    document.querySelectorAll(".chapter-btn").forEach((btn) => {
      btn.classList.toggle("is-active", file && btn.dataset.file === file);
    });
    if (typeof refreshPlaceBar === "function") refreshPlaceBar();
  }

  function escapeHtml(value) {
    return String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function humanizeSlug(slug) {
    return slug
      .replace(/^\/ged\//, "")
      .split("/")
      .filter(Boolean)
      .map((part) =>
        part
          .replace(/[-_]+/g, " ")
          .replace(/\b\w/g, (c) => c.toUpperCase())
      )
      .join(" · ");
  }

  function chapterFromFilename(filePath) {
    const base = filePath.split("/").pop().replace(/\.ged$/i, "");
    const upTo = base.match(/^up-to-chapter-(\d+)$/i);
    if (upTo) {
      return {
        label: window.t("chapterN", { n: upTo[1] }),
        title: window.t("upToChapterN", { n: upTo[1] }),
      };
    }
    return {
      label: window.t("fullMap"),
      title: humanizeSlug(base),
    };
  }

  function normalizeFilePath(filePath) {
    if (!filePath) return "";
    let p = String(filePath).replace(/\\/g, "/");
    while (p.startsWith("//")) p = p.slice(1);
    if (!p.startsWith("/")) p = `/${p}`;
    if (p.startsWith("/ged/ged/")) p = p.replace(/^\/ged\/ged\//, "/ged/");
    if (!p.startsWith("/ged/")) p = `/ged/${p.replace(/^\/+/, "")}`;
    return p;
  }

  /**
   * Turn a site-root path (`/ged/...`) into a URL relative to this page.
   * Needed on GitHub Pages where the app lives under
   * `/xray-companion/public/` — a leading `/` would hit the
   * domain root and 404.
   */
  function resolveAppUrl(pathFromSiteRoot) {
    const rel = String(pathFromSiteRoot || "").replace(/^\/+/, "");
    return new URL(rel, document.baseURI).href;
  }

  function mergeCatalogWithFiles(catalogBooks, files) {
    const byFile = new Map();
    (catalogBooks || []).forEach((book) => {
      (book.chapters || []).forEach((ch) => {
        byFile.set(normalizeFilePath(ch.file), { book, chapter: ch });
      });
    });

    const books = (catalogBooks || []).map((book) => ({
      ...book,
      chapters: [...(book.chapters || [])].map((ch) => ({
        ...ch,
        file: normalizeFilePath(ch.file),
      })),
    }));

    const bookById = new Map(books.map((b) => [b.id, b]));

    (files || []).forEach((raw) => {
      const file = normalizeFilePath(raw);
      if (byFile.has(file)) return;

      const parts = file.replace(/^\/ged\//, "").split("/");
      const fileName = parts.pop();
      const id = parts.join("/") || fileName.replace(/\.ged$/i, "");
      let book = bookById.get(id);
      if (!book) {
        book = {
          id,
          title: humanizeSlug(parts[parts.length - 1] || id),
          series: parts.length > 1 ? humanizeSlug(parts[0]) : "",
          author: "",
          blurb: window.t("discoveredBlurb"),
          chapters: [],
        };
        books.push(book);
        bookById.set(id, book);
      }
      const inferred = chapterFromFilename(file);
      book.chapters.push({
        file,
        label: inferred.label,
        title: inferred.title,
      });
      byFile.set(file, { book, chapter: book.chapters.at(-1) });
    });

    books.forEach((book) => {
      book.chapters.sort((a, b) => {
        const na = +(a.file.match(/chapter-(\d+)/i) || [])[1] || 0;
        const nb = +(b.file.match(/chapter-(\d+)/i) || [])[1] || 0;
        if (na && nb) return na - nb;
        return a.label.localeCompare(b.label);
      });
    });

    return books;
  }

  function renderLibrary(books) {
    const list = document.getElementById("bookList");
    if (!list) return;
    window.__libraryBooks = books;
    const openId =
      document.querySelector(".book-card.is-open")?.dataset.bookId ||
      books[0]?.id;

    if (!books.length) {
      list.innerHTML = "";
      setLibraryStatus(window.t("noBooks"), true);
      return;
    }

    setLibraryStatus("");
    list.innerHTML = books
      .map((book) => {
        const count = book.chapters.length;
        const countLabel =
          count === 1
            ? window.t("snapshots_one")
            : window.t("snapshots_other", { n: count });
        const blurb = window.localizeBookBlurb(book);
        const chapters = book.chapters
          .map((ch) => {
            const label = window.localizeChapterLabel(ch.label, ch.file);
            const title = window.localizeChapterTitle(ch.title, ch.file);
            return `
            <button type="button" class="chapter-btn" data-file="${escapeHtml(
              ch.file
            )}" data-book="${escapeHtml(book.title)}" data-label="${escapeHtml(
              label
            )}" data-title="${escapeHtml(title)}">
              <span class="chapter-label">${escapeHtml(label)}</span>
              <span class="chapter-title">${escapeHtml(title)}</span>
            </button>`;
          })
          .join("");

        return `
          <article class="book-card${
            book.id === openId ? " is-open" : ""
          }" data-book-id="${escapeHtml(book.id)}">
            <button type="button" class="book-card-header" data-toggle-book>
              ${
                book.series
                  ? `<span class="book-series">${escapeHtml(book.series)}</span>`
                  : ""
              }
              <h2 class="book-title">${escapeHtml(book.title)}</h2>
              <div class="book-meta">
                ${
                  book.author
                    ? `<span>${escapeHtml(book.author)}</span>`
                    : ""
                }
                <span class="book-count">${escapeHtml(countLabel)}</span>
              </div>
              ${
                blurb
                  ? `<p class="book-blurb">${escapeHtml(blurb)}</p>`
                  : ""
              }
            </button>
            <div class="book-chapters">${chapters}</div>
          </article>`;
      })
      .join("");

    if (window.__nowPlaying?.file) {
      setGraphChrome(window.__nowPlaying);
    }
  }

  function filterLibrary(query) {
    const q = query.trim().toLowerCase();
    document.querySelectorAll(".book-card").forEach((card) => {
      const text = card.textContent.toLowerCase();
      card.classList.toggle("is-hidden", Boolean(q) && !text.includes(q));
    });
  }

  async function loadFile(fileName, meta = {}) {
    if (isKoreaderMode()) {
      setLibraryStatus(window.t("koreaderLibraryHint"), true);
      return;
    }
    const file = normalizeFilePath(fileName);
    try {
      const response = await fetch(resolveAppUrl(file));
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const gedcomData = await response.text();
      if (gedcomData.trim().startsWith("<!")) {
        throw new Error(window.t("errNotGed"));
      }
      const parsedData = parseGedcom(gedcomData);
      catalogFullNodes = parsedData.nodes.map((n) => ({ ...n }));
      catalogFullLinks = parsedData.links.map((l) => ({
        source: l.source,
        target: l.target,
        relation: l.relation,
        type: l.type,
        notes: l.notes,
        citations: l.citations,
      }));
      window.allNodes = catalogFullNodes.map((n) => ({ ...n }));
      window.allLinks = cloneGraphLinks(catalogFullLinks);
      setFamilyTree(catalogFullNodes, catalogFullLinks);
      rebuildCurrentGraph();
      enrichLinkTooltips();
      const catalogBook = (window.__catalogBooks || []).find((book) =>
        (book.chapters || []).some((ch) => normalizeFilePath(ch.file) === file)
      );
      const seriesTitle = catalogBook?.series || catalogBook?.title || meta.bookTitle;
      const seriesBooks = (window.__catalogBooks || []).filter(
        (book) => (book.series || book.title) === seriesTitle
      );
      const bookIndex =
        Math.max(
          0,
          seriesBooks.findIndex((book) => book.id === catalogBook?.id)
        ) + 1;
      setGraphChrome({
        seriesTitle,
        bookTitle: meta.bookTitle || catalogBook?.title,
        chapterLabel: meta.chapterLabel,
        chapterTitle: meta.chapterTitle,
        file,
        bookIndex: bookIndex || undefined,
        chapterIndex: catalogChapterNumber(file, meta.chapterLabel) || undefined,
      });
      pendingSidecar = null;
      activeSidecar = null;
      importedFullNodes = null;
      lastHorizonBook = 0;
      lastHorizonChapter = 0;
      importedFullLinks = null;
      lastImportedGedText = gedcomData;
      lastImportedGedName = file;
      renderKoreaderChapterSelect(null, null);
      setChapterNarrative(
        meta.narrative || findChapterNarrative(file)
      );
      const sequence = catalogSeriesSequence(file);
      setChapterSequence(
        sequence,
        sequence.findIndex((entry) => normalizeFilePath(entry.file) === file)
      );
      applyCatalogChapterScope();
      // Free the graph after picking a chapter (desktop + mobile)
      setLibraryCollapsed(true);
    } catch (error) {
      console.error("Error loading file:", error);
      setLibraryStatus(
        window.t("couldNotLoad", { file, error: error.message }),
        true
      );
    }
  }

  function applyKoreaderModeChrome() {
    if (!isKoreaderMode()) return;
    document.body.classList.add("koreader-mode");
    const live = wantsLiveCompanion();
    document.body.classList.toggle("live-companion-mode", live);
    const emptyTitle = document.querySelector("#emptyState h2");
    const emptyBody = document.querySelector("#emptyState p");
    if (emptyTitle) emptyTitle.textContent = window.t(live ? "liveLoadTitle" : "koreaderEmptyTitle");
    if (emptyBody) emptyBody.textContent = window.t(live ? "liveEmptyBody" : "koreaderEmptyBody");
    if (live) {
      setKoreaderPanelOpen(false);
      setLibraryStatus("");
    }
  }

  async function initLibrary() {
    applyKoreaderModeChrome();
    if (isKoreaderMode()) {
      window.__catalogBooks = [];
      window.__liveFiles = [];
      window.__libraryBooks = [];
      const list = document.getElementById("bookList");
      if (list) list.innerHTML = "";
      setLibraryStatus(wantsLiveCompanion() ? "" : window.t("koreaderLibraryHint"));
      return;
    }

    let catalogBooks = [];
    try {
      const catalogRes = await fetch("./ged/catalog.json", { cache: "no-store" });
      if (catalogRes.ok) {
        const catalog = await catalogRes.json();
        catalogBooks = catalog.books || [];
      }
    } catch (error) {
      console.warn("catalog.json unavailable", error);
    }

    let liveFiles = [];
    try {
      const listRes = await fetch(resolveAppUrl("/ged"));
      if (listRes.ok) {
        const contentType = listRes.headers.get("content-type") || "";
        if (contentType.includes("application/json")) {
          liveFiles = await listRes.json();
        }
      }
    } catch (error) {
      // Static hosts (GitHub Pages) won't expose the Express /ged API.
    }

    window.__catalogBooks = catalogBooks;
    window.__liveFiles = liveFiles;
    const books = mergeCatalogWithFiles(catalogBooks, liveFiles);
    renderLibrary(books);

    if (!catalogBooks.length && !liveFiles.length) {
      setLibraryStatus(window.t("noLibraryData"), true);
    }
  }

  function syncLibraryScrim(open) {
    const scrim = document.getElementById("libraryScrim");
    if (!scrim) return;
    const show = Boolean(open) && window.innerWidth <= 900;
    scrim.hidden = !show;
    document.body.classList.toggle("library-drawer-open", show);
  }

  function setLibraryCollapsed(collapsed) {
    const shell = document.getElementById("appShell");
    const library = document.getElementById("library");
    if (!shell) return;
    shell.classList.toggle("library-collapsed", collapsed);
    const mobileOpen = !collapsed && window.innerWidth <= 900;
    library?.classList.toggle("is-mobile-open", mobileOpen);
    syncLibraryScrim(mobileOpen);
    localStorage.setItem("cm_library_collapsed", collapsed ? "1" : "0");
    // Recenter graph after layout change (desktop column change; skip on mobile drawer)
    if (window.innerWidth > 900) {
      requestAnimationFrame(() => {
        if (window.allNodes?.length) rebuildCurrentGraph();
      });
    }
  }

  function refreshLocale() {
    window.applyStaticI18n();
    syncMapLayoutToggle();
    if (isKoreaderMode()) {
      applyKoreaderModeChrome();
      if (!wantsLiveCompanion()) setLibraryStatus(window.t("koreaderLibraryHint"));
    } else if (window.__libraryBooks) {
      renderLibrary(window.__libraryBooks);
    } else if (window.__catalogBooks) {
      renderLibrary(
        mergeCatalogWithFiles(window.__catalogBooks, window.__liveFiles || [])
      );
    }
    const search = document.getElementById("librarySearch");
    if (search?.value) filterLibrary(search.value);
    if (window.__nowPlaying) setGraphChrome(window.__nowPlaying);
    if (typeof refreshPlaceBar === "function") refreshPlaceBar();
    if (window.__liveState) setLiveCompanionBanner(window.__liveState);
    if (typeof refreshLiveLoadOverlay === "function") refreshLiveLoadOverlay();
    if (typeof refreshKoreaderPanelI18n === "function") refreshKoreaderPanelI18n();
    if (currentNarrative) {
      updateNarrativePanelUI();
      refreshNodeAgeLabels();
    }
    syncKinControl();
    syncFocusChip();
  }

  document.getElementById("bookList")?.addEventListener("click", (event) => {
    const toggle = event.target.closest("[data-toggle-book]");
    if (toggle) {
      const card = toggle.closest(".book-card");
      const wasOpen = card.classList.contains("is-open");
      document
        .querySelectorAll(".book-card.is-open")
        .forEach((el) => el.classList.remove("is-open"));
      if (!wasOpen) card.classList.add("is-open");
      return;
    }

    const chapterBtn = event.target.closest(".chapter-btn");
    if (chapterBtn) {
      loadFile(chapterBtn.dataset.file, {
        bookTitle: chapterBtn.dataset.book,
        chapterLabel: chapterBtn.dataset.label,
        chapterTitle: chapterBtn.dataset.title,
      });
    }
  });

  document
    .getElementById("librarySearch")
    ?.addEventListener("input", (event) => {
      filterLibrary(event.target.value);
    });

  document.getElementById("sidebarToggle")?.addEventListener("click", () => {
    setLibraryCollapsed(false);
  });

  document.getElementById("collapseLibrary")?.addEventListener("click", () => {
    setLibraryCollapsed(true);
  });

  document.getElementById("libraryScrim")?.addEventListener("click", () => {
    setLibraryCollapsed(true);
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    const library = document.getElementById("library");
    if (library?.classList.contains("is-mobile-open")) {
      setLibraryCollapsed(true);
    }
  });

  function setSettingsPopoverOpen(open) {
    const pop = document.getElementById("settingsPopover");
    const toggle = document.getElementById("settingsToggle");
    if (!pop || !toggle) return;
    pop.classList.toggle("is-hidden", !open);
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
    const library = document.getElementById("library");
    if (open) {
      setFiltersPopoverOpen(false);
      bringOverlayToFront(library);
    } else {
      clearOverlayFront(library);
    }
  }

  document.getElementById("settingsToggle")?.addEventListener("click", (event) => {
    event.stopPropagation();
    const pop = document.getElementById("settingsPopover");
    const open = pop?.classList.contains("is-hidden");
    setSettingsPopoverOpen(Boolean(open));
  });
  document.getElementById("settingsClose")?.addEventListener("click", () => {
    setSettingsPopoverOpen(false);
  });

  document.querySelectorAll(".lang-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      window.setLang(btn.dataset.lang);
      refreshLocale();
    });
  });

  setTheme(getTheme());
  document.querySelectorAll("[data-theme-choice]").forEach((btn) => {
    btn.addEventListener("click", () => {
      setTheme(btn.dataset.themeChoice);
    });
  });

  initFullscreenToggle();

  document.querySelectorAll("[data-layout]").forEach((btn) => {
    btn.addEventListener("click", () => {
      setLayoutMode(btn.dataset.layout);
      rebuildCurrentGraph();
    });
  });
  document.getElementById("mapLayoutToggle")?.addEventListener("click", () => {
    if (getLayoutMode() === "map") {
      setLayoutMode(lastGraphLayout || "genealogy");
    } else {
      setLayoutMode("map");
    }
    rebuildCurrentGraph();
  });

  const linkDepthSlider = document.getElementById("linkDepthSlider");
  linkDepthSlider?.addEventListener("input", () => {
    changeKin({ depth: linkDepthSlider.value });
  });
  document.querySelectorAll('input[name="linkDepthMode"]').forEach((el) => {
    el.addEventListener("change", () => {
      if (el.checked) changeKin({ mode: el.value });
    });
  });
  document.getElementById("kinMarriages")?.addEventListener("change", (event) => {
    changeKin({ marriages: event.target.checked });
  });
  syncKinControl();

  loadGraphFilters();
  writeFiltersToDom();

  document.getElementById("filtersToggle")?.addEventListener("click", (event) => {
    event.stopPropagation();
    const pop = document.getElementById("filtersPopover");
    const open = pop?.classList.contains("is-hidden");
    setFiltersPopoverOpen(Boolean(open));
    if (open) {
      setSettingsPopoverOpen(false);
    }
  });
  document.getElementById("filtersClose")?.addEventListener("click", () => {
    setFiltersPopoverOpen(false);
  });
  document.getElementById("filtersReset")?.addEventListener("click", () => {
    resetGraphFilters();
  });
  document.getElementById("searchBox")?.addEventListener("input", () => {
    applyGraphFilters({ debounce: true });
  });
  document
    .getElementById("filterBirthAfter")
    ?.addEventListener("input", () => applyGraphFilters({ debounce: true }));
  document
    .getElementById("filterBirthBefore")
    ?.addEventListener("input", () => applyGraphFilters({ debounce: true }));
  document.querySelectorAll('input[name="filterSex"]').forEach((el) => {
    el.addEventListener("change", () => applyGraphFilters());
  });
  document.querySelectorAll('input[name="filterVitality"]').forEach((el) => {
    el.addEventListener("change", () => applyGraphFilters());
  });
  document.querySelectorAll('input[name="filterLinkKind"]').forEach((el) => {
    el.addEventListener("change", () => applyGraphFilters());
  });
  document
    .getElementById("filterBookEvidence")
    ?.addEventListener("change", () => applyGraphFilters());
  document.querySelectorAll('input[name="filterScope"]').forEach((el) => {
    el.addEventListener("change", () => applyGraphFilters());
  });

  document.addEventListener("click", (event) => {
    const filtersAnchor = document.querySelector(".filters-anchor");
    const filtersPop = document.getElementById("filtersPopover");
    if (
      filtersAnchor &&
      filtersPop &&
      !filtersPop.classList.contains("is-hidden") &&
      !filtersAnchor.contains(event.target)
    ) {
      setFiltersPopoverOpen(false);
    }
    const settingsAnchor = document.querySelector(".settings-anchor");
    const settingsPop = document.getElementById("settingsPopover");
    if (
      settingsAnchor &&
      settingsPop &&
      !settingsPop.classList.contains("is-hidden") &&
      !settingsAnchor.contains(event.target)
    ) {
      setSettingsPopoverOpen(false);
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    setFiltersPopoverOpen(false);
    setSettingsPopoverOpen(false);
    const narrativePanel = document.getElementById("narrativePanel");
    if (
      narrativePanel &&
      !narrativePanel.classList.contains("is-hidden") &&
      !narrativePanel.classList.contains("is-collapsed")
    ) {
      setNarrativeCollapsed(true);
    }
  });

  function setLegendCollapsed(collapsed) {
    const legend = document.getElementById("graphLegend");
    const toggle = document.getElementById("legendToggle");
    if (!legend || !toggle) return;
    legend.classList.toggle("is-collapsed", collapsed);
    toggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
    localStorage.setItem("cm_legend_collapsed", collapsed ? "1" : "0");
    const chrome = document.querySelector(".graph-br-chrome");
    if (collapsed) clearOverlayFront(chrome);
    else bringOverlayToFront(chrome);
  }

  const narrowViewport = () =>
    window.matchMedia("(max-width: 900px)").matches;

  const legendStored = localStorage.getItem("cm_legend_collapsed");
  setLegendCollapsed(
    legendStored === "1" || (legendStored == null && narrowViewport())
  );
  document.getElementById("legendToggle")?.addEventListener("click", () => {
    const legend = document.getElementById("graphLegend");
    setLegendCollapsed(!legend?.classList.contains("is-collapsed"));
  });

  document.getElementById("zoomInBtn")?.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    zoomGraphBy(1.35);
  });
  document.getElementById("zoomOutBtn")?.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    zoomGraphBy(1 / 1.35);
  });

  function setNarrativeCollapsed(collapsed) {
    const panel = document.getElementById("narrativePanel");
    const toggle = document.getElementById("narrativeToggle");
    if (!panel || !toggle) return;
    panel.classList.toggle("is-collapsed", collapsed);
    toggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
    localStorage.setItem("cm_narrative_collapsed", collapsed ? "1" : "0");
    if (!collapsed) pausedEventKey = "";
    if (collapsed && !isNarrativeCastShown()) {
      releaseNarrativeFriseHighlight();
    } else {
      syncNarrativeCastFromTime({
        force: !(lastFocusedNode || lastFocusedLink),
      });
    }
    // The timeline takes a part of the view, or gives it back
    if (graphSvg) requestAnimationFrame(frameStage);
  }

  watchNarrativeHeight();
  const narrativeStored = localStorage.getItem("cm_narrative_collapsed");
  setNarrativeCollapsed(
    narrativeStored === "1" ||
      (narrativeStored == null && narrowViewport())
  );
  document.getElementById("narrativeToggle")?.addEventListener("click", () => {
    const panel = document.getElementById("narrativePanel");
    setNarrativeCollapsed(!panel?.classList.contains("is-collapsed"));
  });
  document.getElementById("narrativeClose")?.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    setNarrativeCollapsed(true);
  });

  let chapterSequence = [];
  let chapterCursor = -1;

  function setChapterSequence(sequence, index) {
    chapterSequence = Array.isArray(sequence) ? sequence : [];
    chapterCursor = Number.isInteger(index) ? index : -1;
    refreshChapterNav();
  }

  function tomeLabel(bookIndex, bookTitle) {
    const n = bookIndex || "?";
    if (bookTitle) return window.t("placeTomeOption", { n, title: bookTitle });
    return window.t("placeTomeOnly", { n });
  }

  function chapterOptionLabel(chapterIndex, title) {
    const n = shownChapter(chapterIndex);
    if (title) return window.t("placeChapterOption", { n, title });
    return window.t("placeChapterOnly", { n });
  }

  function refreshPlaceBar() {
    const bar = document.getElementById("placeBar");
    if (!bar) return;
    const entry = chapterSequence[chapterCursor] || null;
    const now = window.__nowPlaying;
    if (!now && !entry) {
      document.body.classList.remove("has-place");
      syncPlaceCard();
      return;
    }
    document.body.classList.add("has-place");
    const series =
      entry?.seriesTitle ||
      now?.seriesTitle ||
      now?.bookTitle ||
      "";
    const bookIndex = entry?.bookIndex || now?.bookIndex || "";
    const bookTitle = entry?.bookTitle || "";
    const chapterIndex = entry?.chapterIndex || now?.chapterIndex || "";
    const rawTitle = entry?.title || now?.chapterTitle || "";
    const chapterTitle =
      rawTitle && rawTitle !== window.t("uploadedGed") ? rawTitle : "";
    const seriesEl = document.getElementById("placeSeriesName");
    if (seriesEl) {
      seriesEl.textContent =
        bookTitle && series && bookTitle !== series
          ? `${series} · ${bookTitle}`
          : series || bookTitle;
    }
    const tomeSelect = document.getElementById("placeTomeSelect");
    const chapterSelect = document.getElementById("placeChapterSelect");
    const tomes = [];
    chapterSequence.forEach((item) => {
      const key = String(item.bookIndex || 0);
      if (!tomes.some((tome) => tome.key === key)) {
        tomes.push({
          key,
          bookIndex: item.bookIndex,
          bookTitle: item.bookTitle || "",
        });
      }
    });
    if (tomeSelect) {
      if (!tomes.length && bookIndex) {
        tomes.push({ key: String(bookIndex), bookIndex, bookTitle });
      }
      tomeSelect.innerHTML = tomes
        .map(
          (tome) =>
            `<option value="${escapeHtml(tome.key)}">${escapeHtml(
              tomeLabel(tome.bookIndex, tome.bookTitle)
            )}</option>`
        )
        .join("");
      tomeSelect.value = String(bookIndex || tomes[0]?.key || "");
      tomeSelect.disabled = tomes.length <= 1;
    }
    if (chapterSelect) {
      const chapters = chapterSequence.filter(
        (item) => String(item.bookIndex || 0) === String(bookIndex || 0)
      );
      const options = chapters.length
        ? chapters
        : chapterIndex
          ? [{ bookIndex, chapterIndex, title: chapterTitle }]
          : [];
      chapterSelect.innerHTML = options
        .map(
          (item) =>
            `<option value="${escapeHtml(
              `${item.bookIndex || 0}:${item.chapterIndex || 0}`
            )}">${escapeHtml(chapterOptionLabel(item.chapterIndex, item.title))}</option>`
        )
        .join("");
      chapterSelect.value = `${bookIndex || 0}:${chapterIndex || 0}`;
      chapterSelect.disabled = options.length <= 1;
    }
    const prev = document.getElementById("placePrevChapter");
    const next = document.getElementById("placeNextChapter");
    if (prev) prev.disabled = chapterCursor <= 0;
    if (next) next.disabled = chapterCursor < 0 || chapterCursor >= chapterSequence.length - 1;
    syncPlaceCard();
  }

  /** The reading position in the library: shown when there is a chapter or a tablet to speak of. */
  function syncPlaceCard() {
    const live = document.getElementById("liveCompanion");
    const hasContent =
      document.body.classList.contains("has-place") || Boolean(live && !live.classList.contains("is-hidden"));
    document.getElementById("placeBar")?.classList.toggle("is-hidden", !hasContent);
  }

  function refreshChapterNav() {
    const label = document.getElementById("narrativeChapterLabel");
    const prev = document.getElementById("narrativePrevChapter");
    const next = document.getElementById("narrativeNextChapter");
    const entry = chapterSequence[chapterCursor];
    if (label) {
      label.textContent = entry
        ? window.t("narrativeChapterOf", {
            book: entry.bookIndex || "?",
            chapter: shownChapter(entry.chapterIndex),
          })
        : "";
    }
    if (prev) prev.disabled = chapterCursor <= 0;
    if (next) next.disabled = chapterCursor < 0 || chapterCursor >= chapterSequence.length - 1;
    refreshPlaceBar();
  }

  async function goToSequenceIndex(nextIndex) {
    const entry = chapterSequence[nextIndex];
    if (!entry) return;
    if (entry.kind === "catalog" && entry.file) {
      await loadFile(entry.file, {
        bookTitle: entry.bookTitle,
        chapterLabel: entry.label,
        chapterTitle: entry.title,
        narrative: entry.narrative,
      });
      return;
    }
    chapterCursor = nextIndex;
    applyChapterHorizon(entry.bookIndex, entry.chapterIndex);
    setChapterNarrative(
      normalizeSidecarNarrative(
        { ...(entry.narrative || {}), chapter_title: entry.title },
        window.allNodes,
        entry.chapterIndex
      )
    );
    if (window.__nowPlaying) {
      setGraphChrome({
        ...window.__nowPlaying,
        seriesTitle: entry.seriesTitle || window.__nowPlaying.seriesTitle,
        bookTitle: entry.bookTitle || window.__nowPlaying.bookTitle,
        chapterLabel: window.t("chapterN", { n: shownChapter(entry.chapterIndex) }),
        chapterTitle: entry.title || window.__nowPlaying.chapterTitle,
        bookIndex: entry.bookIndex,
        chapterIndex: entry.chapterIndex,
      });
    }
    const select = document.getElementById("koreaderChapterSelect");
    if (select) select.value = `${entry.bookIndex || 0}:${entry.chapterIndex || 0}`;
    refreshChapterNav();
    if (window.__liveState) setLiveCompanionBanner(window.__liveState);
    resumeLiveReadingPosition();
  }

  async function goChapter(delta) {
    await goToSequenceIndex(chapterCursor + delta);
  }

  document.getElementById("narrativePrevChapter")?.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    goChapter(-1);
  });
  document.getElementById("narrativeNextChapter")?.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    goChapter(1);
  });
  document.getElementById("placePrevChapter")?.addEventListener("click", (event) => {
    event.preventDefault();
    goChapter(-1);
  });
  document.getElementById("placeNextChapter")?.addEventListener("click", (event) => {
    event.preventDefault();
    goChapter(1);
  });
  document.getElementById("placeTomeSelect")?.addEventListener("change", (event) => {
    const bookIndex = Number(event.target.value || 0);
    const index = chapterSequence.findIndex(
      (entry) => Number(entry.bookIndex || 0) === bookIndex
    );
    if (index >= 0) goToSequenceIndex(index);
  });
  document.getElementById("placeChapterSelect")?.addEventListener("change", (event) => {
    const [bookIndex, chapterIndex] = String(event.target.value || "")
      .split(":")
      .map((n) => Number(n));
    const index = chapterSequence.findIndex(
      (entry) =>
        Number(entry.bookIndex || 0) === bookIndex &&
        Number(entry.chapterIndex || 0) === chapterIndex
    );
    if (index >= 0) goToSequenceIndex(index);
  });

  let resizeTimer = null;
  let wasMobileLibrary = window.innerWidth <= 900;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      const isMobile = window.innerWidth <= 900;
    if (isMobile !== wasMobileLibrary) {
        wasMobileLibrary = isMobile;
        // Crossing breakpoint: keep drawer closed on phone, restore desktop column logic
        if (isMobile) setLibraryCollapsed(true);
        else {
          const stored = localStorage.getItem("cm_library_collapsed") === "1";
          setLibraryCollapsed(stored);
        }
      } else {
        syncLibraryScrim(
          !document.getElementById("appShell")?.classList.contains(
            "library-collapsed"
          ) && isMobile
        );
      }
      rebuildCurrentGraph();
    }, 180);
  });

  function setKoreaderStatus(message, isError = false) {
    const el = document.getElementById("koreaderStatus");
    if (!el) return;
    if (!message) {
      el.hidden = true;
      el.textContent = "";
      el.classList.remove("is-error");
      return;
    }
    el.hidden = false;
    el.textContent = message;
    el.classList.toggle("is-error", Boolean(isError));
  }

  function setKoreaderPanelOpen(open) {
    const panel = document.getElementById("koreaderPanel");
    if (!panel) return;
    if (open && wantsLiveCompanion()) open = false;
    panel.hidden = !open;
    if (open) setLibraryCollapsed(false);
  }

  function renderKoreaderChapterSelect(sidecar, selected) {
    const wrap = document.getElementById("koreaderChapterWrap");
    const select = document.getElementById("koreaderChapterSelect");
    if (!wrap || !select) return;
    const entries = sidecarChapterEntries(sidecar);
    if (!entries.length) {
      wrap.hidden = true;
      select.innerHTML = "";
      return;
    }
    wrap.hidden = false;
    select.innerHTML = entries
      .map((entry) => {
        const label = entry.title
          ? `${shownChapter(entry.chapterIndex)} · ${entry.title}`
          : window.t("chapterN", { n: shownChapter(entry.chapterIndex) });
        const value = `${entry.bookIndex || 0}:${entry.chapterIndex || 0}`;
        return `<option value="${escapeHtml(value)}">${escapeHtml(label)}</option>`;
      })
      .join("");
    if (selected) {
      select.value = `${selected.bookIndex || 0}:${selected.chapterIndex || 0}`;
    }
    select.onchange = () => {
      const [bookIndex, chapterIndex] = String(select.value || "")
        .split(":")
        .map((n) => Number(n));
      const entry = sidecarChapterEntries(activeSidecar).find(
        (e) =>
          Number(e.bookIndex || 0) === bookIndex &&
          Number(e.chapterIndex || 0) === chapterIndex
      );
      if (!entry) return;
      applyChapterHorizon(entry.bookIndex, entry.chapterIndex);
      setChapterNarrative(
        normalizeSidecarNarrative(
          { ...(entry.narrative || {}), chapter_title: entry.title },
          window.allNodes,
          entry.chapterIndex
        )
      );
      if (window.__nowPlaying) {
        setGraphChrome({
          ...window.__nowPlaying,
          bookTitle:
            (activeSidecar?.books || []).find(
              (book) => Number(book.index) === Number(entry.bookIndex)
            )?.title || window.__nowPlaying.bookTitle,
          chapterLabel: window.t("chapterN", { n: shownChapter(entry.chapterIndex) }),
          chapterTitle: entry.title || window.__nowPlaying.chapterTitle,
          bookIndex: entry.bookIndex,
          chapterIndex: entry.chapterIndex,
        });
      }
      const sequence = sidecarSeriesSequence(activeSidecar);
      setChapterSequence(
        sequence,
        sequence.findIndex(
          (item) =>
            Number(item.bookIndex || 0) === Number(entry.bookIndex || 0) &&
            Number(item.chapterIndex || 0) === Number(entry.chapterIndex || 0)
        )
      );
      if (window.__liveState) setLiveCompanionBanner(window.__liveState);
      resumeLiveReadingPosition();
    };
  }

  function refreshKoreaderPanelI18n() {
    const panel = document.getElementById("koreaderPanel");
    if (!panel || panel.hidden) return;
    const hint = document.getElementById("koreaderPublicHint");
    if (hint && !hint.hidden) {
      const span = hint.querySelector("[data-i18n='koreaderPublicLimit']");
      if (span) span.textContent = window.t("koreaderPublicLimit");
    }
  }

  async function probeKoreaderHelper() {
    try {
      const res = await fetch("/api/koreader/status", { cache: "no-store" });
      if (!res.ok) return null;
      const data = await res.json();
      return data?.helper ? data : null;
    } catch (_) {
      return null;
    }
  }

  async function refreshKoreaderFiles() {
    const list = document.getElementById("koreaderFileList");
    const hint = document.getElementById("koreaderPublicHint");
    if (list) list.innerHTML = "";
    if (isPublicStaticHost()) {
      if (hint) hint.hidden = false;
      setKoreaderStatus("");
    } else if (hint) {
      hint.hidden = true;
    }

    const status = await probeKoreaderHelper();
    if (!status) {
      if (!isPublicStaticHost()) {
        setKoreaderStatus(window.t("koreaderHelperMissing"), true);
      }
      return;
    }
    if (!status.adb) {
      setKoreaderStatus(window.t("koreaderNoDevice"), true);
      return;
    }
    try {
      const res = await fetch("/api/koreader/files", { cache: "no-store" });
      const data = await res.json();
      const files = data.files || [];
      if (!files.length) {
        setKoreaderStatus(window.t("koreaderNoFiles"), true);
        return;
      }
      setKoreaderStatus(
        `${data.device?.serial || status.device?.serial || "ADB"} · ${files.length}`
      );
      if (!list) return;
      list.innerHTML = files
        .map((file) => {
          const sidecarLabel = file.sidecar
            ? window.t("koreaderSidecarYes")
            : window.t("koreaderSidecarNo");
          const kind =
            file.exportKind === "xray-export"
              ? window.t("koreaderExportBadge")
              : file.path;
          return `<button type="button" class="koreader-file" data-ged="${escapeHtml(
            file.path
          )}" data-sidecar="${escapeHtml(file.sidecar || "")}">
            <strong>${escapeHtml(file.name)}</strong>
            <span>${escapeHtml(kind)} · ${escapeHtml(sidecarLabel)}</span>
          </button>`;
        })
        .join("");
    } catch (error) {
      setKoreaderStatus(error.message, true);
    }
  }

  async function loadKoreaderTabletFile(gedPath, sidecarPath) {
    setKoreaderStatus(window.t("koreaderLoad") + "…");
    const gedRes = await fetch(
      `/api/koreader/file?path=${encodeURIComponent(gedPath)}`
    );
    if (!gedRes.ok) throw new Error(`HTTP ${gedRes.status}`);
    const gedcomData = await gedRes.text();
    let sidecar = null;
    if (sidecarPath) {
      const sideRes = await fetch(
        `/api/koreader/file?path=${encodeURIComponent(sidecarPath)}`
      );
      if (sideRes.ok) sidecar = normalizeSidecarPayload(await sideRes.json());
    }
    pendingSidecar = sidecar;
    applyImportedGedcom(gedcomData, {
      fileName: gedPath.split("/").pop(),
      sidecar,
      bookTitle: sidecar?.series_name || "KOReader",
      chapterLabel: gedPath.split("/").pop(),
    });
    setKoreaderStatus(
      sidecar
        ? window.t("koreaderLoadedSidecar", { file: gedPath.split("/").pop() })
        : window.t("koreaderLoaded", { file: gedPath.split("/").pop() })
    );
  }

  function initKoreaderImport() {
    const openBtn = document.getElementById("koreaderOpenBtn");
    const refreshBtn = document.getElementById("koreaderRefresh");
    const list = document.getElementById("koreaderFileList");
    openBtn?.addEventListener("click", () => {
      const panel = document.getElementById("koreaderPanel");
      const open = panel?.hidden !== false;
      setKoreaderPanelOpen(open);
      if (open) refreshKoreaderFiles();
      const url = new URL(window.location.href);
      url.searchParams.set("source", "koreader");
      window.history.replaceState({}, "", url);
    });
    refreshBtn?.addEventListener("click", () => refreshKoreaderFiles());
    list?.addEventListener("click", async (event) => {
      const btn = event.target.closest(".koreader-file");
      if (!btn) return;
      list.querySelectorAll(".koreader-file").forEach((el) => {
        el.classList.toggle("is-active", el === btn);
      });
      try {
        await loadKoreaderTabletFile(btn.dataset.ged, btn.dataset.sidecar);
      } catch (error) {
        setKoreaderStatus(error.message, true);
      }
    });
    document.getElementById("liveCompanion")?.addEventListener("click", (event) => {
      const btn = event.target.closest("#liveGoChapter");
      if (!btn || btn.disabled) return;
      followLiveChapter = true;
      goToLiveChapter();
    });
    syncPlaceCard();
    if (isKoreaderMode()) {
      applyKoreaderModeChrome();
      if (!wantsLiveCompanion()) {
        setKoreaderPanelOpen(true);
        refreshKoreaderFiles();
      }
    }
    startLiveCompanion();
  }

  let liveRevision = 0;
  let livePositionStamp = "";
  let livePullInFlight = null;
  let liveChapterLoading = false;
  let followLiveChapter = true;
  let lastLiveChapterKey = "";
  let lastLiveGedText = "";
  let lastLiveSidecarText = "";
  let liveGraphReady = false;
  let liveLoadView = null;

  function refreshLiveLoadOverlay() {
    setLiveLoadOverlay(liveLoadView);
  }

  function setLiveLoadOverlay(view) {
    liveLoadView = view && view.visible ? view : null;
    const root = document.getElementById("liveLoad");
    if (!root) return;
    if (!liveLoadView) {
      root.hidden = true;
      root.classList.remove("is-indeterminate", "is-error");
      return;
    }
    const ratio = Math.max(0, Math.min(1, Number(liveLoadView.ratio) || 0));
    const pct = Math.round(ratio * 100);
    root.hidden = false;
    root.classList.toggle("is-indeterminate", Boolean(liveLoadView.indeterminate));
    root.classList.toggle("is-error", Boolean(liveLoadView.error));
    const title = document.getElementById("liveLoadTitle");
    const step = document.getElementById("liveLoadStep");
    const bar = document.getElementById("liveLoadBar");
    const pctEl = document.getElementById("liveLoadPct");
    if (title) title.textContent = window.t("liveLoadTitle");
    if (step) {
      step.textContent = liveLoadView.error
        ? window.t("liveLoadError", { error: liveLoadView.error })
        : window.t(liveLoadView.step || "liveLoadState");
    }
    if (bar) bar.style.width = liveLoadView.indeterminate ? "" : `${pct}%`;
    if (pctEl) {
      pctEl.textContent = liveLoadView.indeterminate
        ? ""
        : window.t("liveLoadProgress", { pct });
    }
    root.setAttribute("aria-valuemin", "0");
    root.setAttribute("aria-valuemax", "100");
    root.setAttribute("aria-valuenow", String(pct));
  }

  function yieldToPaint() {
    return new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(resolve));
    });
  }

  async function readResponseText(res, onRatio) {
    const total = Number(res.headers.get("content-length") || 0);
    const encoding = String(res.headers.get("content-encoding") || "").trim();
    if (!res.body || !total || encoding) {
      const text = await res.text();
      onRatio?.(1);
      return text;
    }
    const reader = res.body.getReader();
    const chunks = [];
    let received = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.byteLength;
      onRatio?.(Math.min(1, received / total));
    }
    const bytes = new Uint8Array(received);
    let offset = 0;
    chunks.forEach((chunk) => {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    });
    onRatio?.(1);
    return new TextDecoder("utf-8").decode(bytes);
  }

  /** @returns {Promise<{revision: number, ged: string, sidecar: object|null}>} always of one revision */
  async function fetchLiveBundle(token, slug, onRatio) {
    const res = await fetch(
      `/api/live/bundle?token=${encodeURIComponent(token)}&series_slug=${encodeURIComponent(slug)}&_=${Date.now()}`,
      { cache: "no-store" }
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return JSON.parse(await readResponseText(res, onRatio));
  }

  function showLiveLoad(step, ratio, extra = {}) {
    setLiveLoadOverlay({
      visible: true,
      step,
      ratio,
      indeterminate: Boolean(extra.indeterminate),
      error: extra.error || "",
    });
  }

  function liveChapterKey(state) {
    return `${state?.book_index || 0}:${state?.chapter_index || 0}`;
  }

  function viewMatchesChapterKey(key) {
    if (!key) return false;
    const [book, chapter] = String(key).split(":");
    const view = currentViewChapter();
    return (
      Number(view.book || 0) === Number(book || 0) &&
      Number(view.chapter || 0) === Number(chapter || 0)
    );
  }


  /** An earlier version, opened from the sync window in a page of its own: only to look at. */
  async function showEarlierVersion(token, slug, id) {
    const query = new URLSearchParams({ token, series_slug: slug, id });
    const res = await fetch(`/api/live/history/version?${query}`, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { ged, sidecar, state } = await res.json();
    window.isEarlierVersion = true;
    applyImportedGedcom(ged, {
      sidecar,
      bookTitle: state.series_name,
      chapterLabel: window.t("chapterN", { n: shownChapter(state.chapter_index) }),
      chapterIndex: state.chapter_index,
      bookIndex: state.book_index,
    });
    const note = document.createElement("div");
    note.className = "earlier-version";
    note.setAttribute("role", "status");
    note.dataset.i18n = "earlierVersion";
    note.textContent = window.t("earlierVersion");
    document.body.append(note);
    setLiveLoadOverlay(null);
  }

  async function pullLiveCompanion(options = {}) {
    const force = Boolean(options.force);
    const params = new URLSearchParams(window.location.search);
    const token = companionToken();
    if (window.isEarlierVersion) return false;
    if (!token || params.get("live") !== "1") {
      if (force) window.location.reload();
      return false;
    }
    if (livePullInFlight) return livePullInFlight;
    livePullInFlight = (async () => {
      if (!liveGraphReady || force) showLiveLoad("liveLoadState", 0.04, { indeterminate: true });
      const res = await fetch(
        `/api/live/state?token=${encodeURIComponent(token)}&_=${Date.now()}`,
        { cache: "no-store" }
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const state = data.state;
      if (!state) {
        setLiveCompanionBanner({ series_name: window.t("liveWaiting") });
        if (!liveGraphReady) showLiveLoad("liveWaiting", 0, { indeterminate: true });
        return false;
      }
      window.__liveState = state;
      const chapterKey = liveChapterKey(state);
      const chapterMoved = Boolean(lastLiveChapterKey && chapterKey !== lastLiveChapterKey);
      const wasFollowing = !lastLiveChapterKey || viewMatchesChapterKey(lastLiveChapterKey);
      if (chapterMoved) followLiveChapter = wasFollowing;
      if ((chapterMoved || state.snapshot_pending) && followLiveChapter) {
        liveChapterLoading = true;
      }
      setLiveCompanionBanner(state);
      const revisionChanged = Boolean(state.revision && state.revision !== liveRevision);
      if (force || revisionChanged) {
        liveChapterLoading = true;
        setLiveCompanionBanner(state);
        showLiveLoad("liveLoadGed", 0.08);
        const bundle = await fetchLiveBundle(token, state.series_slug, (ratio) => {
          showLiveLoad("liveLoadGed", 0.08 + 0.78 * ratio);
        });
        const ged = bundle.ged;
        const sidecarText = bundle.sidecar ? JSON.stringify(bundle.sidecar) : "";
        const sidecar = bundle.sidecar ? normalizeSidecarPayload(bundle.sidecar) : null;
        // Only now: after a failed download, the next check must try again
        liveRevision = bundle.revision || liveRevision;
        if (!force && ged === lastLiveGedText && sidecarText === lastLiveSidecarText) {
          if (followLiveChapter) goToLiveChapter();
          else applyLiveReadingPosition(state);
          liveChapterLoading = Boolean(state.snapshot_pending);
          setLiveCompanionBanner(state);
          lastLiveChapterKey = chapterKey;
          liveGraphReady = true;
          setLiveLoadOverlay(null);
          return true;
        }
        lastLiveGedText = ged;
        lastLiveSidecarText = sidecarText;
        pendingSidecar = sidecar;
        showLiveLoad("liveLoadApply", 0.92);
        await yieldToPaint();
        applyImportedGedcom(ged, {
          fileName: state.ged,
          sidecar,
          bookTitle: state.series_name,
          chapterLabel: window.t("chapterN", { n: shownChapter(state.chapter_index) }),
          chapterIndex: state.chapter_index,
          bookIndex: state.book_index,
        });
        lastLiveMomentKey = "";
        if (followLiveChapter) goToLiveChapter();
        else applyLiveReadingPosition(state);
        liveChapterLoading = Boolean(state.snapshot_pending);
        setLiveCompanionBanner(state);
        liveGraphReady = true;
        showLiveLoad("liveLoadApply", 1);
        setLiveLoadOverlay(null);
      } else {
        if (!liveGraphReady) setLiveLoadOverlay(null);
        const stamp = [
          state.book_index || 0,
          state.chapter_index || 0,
          state.page || 0,
          state.position_updated_at || "",
        ].join(":");
        if (stamp !== livePositionStamp) {
          livePositionStamp = stamp;
          if (followLiveChapter && chapterMoved) goToLiveChapter();
          else applyLiveReadingPosition(state);
        }
        if (!state.snapshot_pending && (!followLiveChapter || isViewingLiveChapter(state))) {
          liveChapterLoading = false;
        }
        setLiveCompanionBanner(state);
      }
      lastLiveChapterKey = chapterKey;
      livePositionStamp = [
        state.book_index || 0,
        state.chapter_index || 0,
        state.page || 0,
        state.position_updated_at || "",
      ].join(":");
      return true;
    })();
    try {
      const done = await livePullInFlight;
      showRequestedPlace(window.__liveState?.show_place);
      return done;
    } finally {
      livePullInFlight = null;
    }
  }

  const SHOW_PLACE_FOR_MS = 2 * 60 * 1000;

  /** The reader pressed "show on the map" on a place of the tablet: do it once, while it is recent. */
  function showRequestedPlace(place) {
    if (!place?.id || !(place.age_ms < SHOW_PLACE_FOR_MS) || !window.L) return;
    if (sessionStorage.getItem("cm_shown_place") === String(place.id)) return;
    sessionStorage.setItem("cm_shown_place", String(place.id));
    if (!document.getElementById("modalContainer")?.classList.contains("hidden")) clearGraphSelection();
    if (getLayoutMode() !== "map") {
      setLayoutMode("map");
      rebuildCurrentGraph();
    }
    window.PlacesMap?.showPlace(place);
  }

  const isCatalogDocument = () => Boolean(catalogFullNodes && !importedFullNodes);
  const isLiveDocument = () => Boolean(wantsLiveCompanion() && window.__liveState && lastLiveGedText);
  const tokenQuery = () => {
    const token = companionToken();
    return token ? `?token=${encodeURIComponent(token)}` : "";
  };

  async function reloadLiveDocument() {
    if (livePullInFlight) await livePullInFlight.catch(() => {});
    const view = currentViewChapter();
    await pullLiveCompanion();
    // Reloading jumps to the chapter open on the reader: go back to the one being read here
    const now = currentViewChapter();
    if (now.book === view.book && now.chapter === view.chapter) return;
    const index = chapterSequence.findIndex(
      (entry) =>
        Number(entry.bookIndex || 0) === view.book &&
        Number(entry.chapterIndex || 0) === view.chapter
    );
    if (index >= 0) await goToSequenceIndex(index);
  }

  async function postJson(path, body) {
    const res = await fetch(path + tokenQuery(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.status === 409) throw missingPerson();
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  }

  const missingPerson = () => Object.assign(new Error("person missing"), { code: "missing" });

  /** The full GEDCOM + sidecar behind the graph, which only shows a filtered part of it. */
  window.graphDocument = {
    current() {
      if (isLiveDocument()) {
        return {
          ged: lastLiveGedText,
          sidecar: lastLiveSidecarText ? JSON.parse(lastLiveSidecarText) : null,
        };
      }
      return { ged: lastImportedGedText, sidecar: activeSidecar };
    },
    /** The server's newest copy, without redrawing the page. */
    async newest() {
      if (!isLiveDocument()) return this.current();
      const token = companionToken();
      const res = await fetch(`/api/live/state?token=${encodeURIComponent(token)}&_=${Date.now()}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const { state } = await res.json();
      // The live view follows the last active series: another one is no newer copy of this one
      if (!state || state.series_slug !== window.__liveState.series_slug || state.revision === liveRevision) return this.current();
      return fetchLiveBundle(token, state.series_slug);
    },
    position: currentViewChapter,
    canApplyToAll: isCatalogDocument,
    newPersonId: (doc) => (isLiveDocument() ? GedPatch.newPersonId(doc) : GedPatch.nextId(doc, "I")),
    async reload() {
      if (isLiveDocument()) await reloadLiveDocument();
    },
    /**
     * Store a list of edits (see GedPatch.applyEdits).
     * @returns {Promise<"server"|"page">} "page" when there is no server copy to update
     */
    async update(edits, { applyAll = false } = {}) {
      const edit = (ged, sidecar) => {
        const doc = GedPatch.parse(ged);
        return GedPatch.applyEdits(doc, sidecar, edits)
          ? { ged: GedPatch.stringify(doc), sidecar }
          : null;
      };
      if (isLiveDocument()) {
        // The server applies them to its newest copy, and again to every snapshot from
        // the reader until the plugin says it has them.
        await postJson("/api/live/edit", { edits, series_slug: window.__liveState.series_slug });
        await reloadLiveDocument().catch((error) => console.error("Reload after edit failed:", error));
        return "server";
      }
      if (isCatalogDocument()) {
        const file = lastImportedGedName;
        const relative = (path) => normalizeFilePath(path).replace(/^\/?ged\//, "");
        const next = edit(lastImportedGedText, null);
        if (!next) throw missingPerson();
        await postJson("/api/live/write-ged-chapter", { path: relative(file), ged: next.ged });
        if (applyAll) {
          const folder = relative(file).split("/").slice(0, -1).join("/");
          const files = await (await fetch("/ged")).json();
          for (const other of files.map((f) => relative(String(f).replace(/\\/g, "/")))) {
            if (other === relative(file) || !other.startsWith(`${folder}/`)) continue;
            const res = await fetch(resolveAppUrl(`/ged/${other}`), { cache: "no-store" });
            const edited = res.ok ? edit(await res.text(), null) : null;
            if (edited) await postJson("/api/live/write-ged-chapter", { path: other, ged: edited.ged });
          }
        }
        const { bookTitle, chapterLabel, chapterTitle } = window.__nowPlaying || {};
        await loadFile(file, { bookTitle, chapterLabel, chapterTitle });
        return "server";
      }
      const sidecar = activeSidecar ? JSON.parse(JSON.stringify(activeSidecar)) : null;
      const next = edit(lastImportedGedText, sidecar);
      if (!next) throw missingPerson();
      const view = currentViewChapter();
      applyImportedGedcom(next.ged, {
        fileName: lastImportedGedName,
        sidecar: next.sidecar,
        bookTitle: window.__nowPlaying?.bookTitle,
        chapterLabel: window.__nowPlaying?.chapterLabel,
        chapterTitle: window.__nowPlaying?.chapterTitle,
        bookIndex: view.book,
        chapterIndex: view.chapter,
      });
      return "page";
    },
  };

  async function startLiveCompanion() {
    const params = new URLSearchParams(window.location.search);
    const token = companionToken();
    if (!token || params.get("live") !== "1") return;
    setLiveCompanionBanner({ series_name: window.t("liveWaiting") });
    showLiveLoad("liveLoadState", 0, { indeterminate: true });
    if (params.get("version")) {
      try {
        await showEarlierVersion(token, params.get("series"), params.get("version"));
      } catch (error) {
        showLiveLoad("liveLoadState", 0, { error: error.message });
      }
      return;
    }
    const tick = async () => {
      try {
        await pullLiveCompanion();
      } catch (error) {
        setLiveCompanionBanner({ series_name: error.message });
        if (!liveGraphReady) {
          showLiveLoad("liveLoadState", 0, { error: error.message });
        } else {
          setLiveLoadOverlay(null);
        }
      }
    };
    await tick();
    // Nobody looks at a hidden page: it catches up as soon as it is shown again
    window.setInterval(() => document.hidden || tick(), 2000);
    document.addEventListener("visibilitychange", () => document.hidden || tick());
  }

  window.setLang(window.getLang());
  window.applyStaticI18n();
  setLayoutMode(getLayoutMode());
  // Phone: drawer starts closed (toggle opens it). Desktop: respect stored collapse.
  if (window.innerWidth <= 900 || localStorage.getItem("cm_library_collapsed") === "1") {
    setLibraryCollapsed(true);
  } else {
    syncLibraryScrim(false);
  }
  bindFocusChip();
  initLibrary();
  initKoreaderImport();

  window.loadFile = loadFile;
  window.closeModal = closeModal;
  window.applyImportedGedcom = applyImportedGedcom;
});

// Add these lines at the end of graph.js
window.parseGedcom = parseGedcom;
window.createGraph = createGraph;
window.formatName = formatName;
window.clearGraphSelection = clearGraphSelection;
const EDIT_LOCK_KEY = "cm_edit_lock";
const EDIT_LOCK_TTL = 30000;
const EDIT_LOCK_REFRESH = 10000;
let editLockTabId = Math.random().toString(36).slice(2);
let editLockInterval = null;

function acquireEditLock() {
  try {
    const raw = localStorage.getItem(EDIT_LOCK_KEY);
    if (raw) {
      const lock = JSON.parse(raw);
      if (lock.tabId !== editLockTabId && Date.now() - lock.timestamp < EDIT_LOCK_TTL) {
        return false; // another tab holds the lock
      }
    }
    localStorage.setItem(EDIT_LOCK_KEY, JSON.stringify({ tabId: editLockTabId, timestamp: Date.now() }));
    if (editLockInterval) clearInterval(editLockInterval);
    editLockInterval = setInterval(() => {
      try {
        const raw = localStorage.getItem(EDIT_LOCK_KEY);
        if (raw) {
          const lock = JSON.parse(raw);
          if (lock.tabId === editLockTabId) {
            localStorage.setItem(EDIT_LOCK_KEY, JSON.stringify({ tabId: editLockTabId, timestamp: Date.now() }));
          }
        }
      } catch (e) {}
    }, EDIT_LOCK_REFRESH);
    return true;
  } catch (e) {
    return true;
  }
}

function releaseEditLock() {
  try {
    const raw = localStorage.getItem(EDIT_LOCK_KEY);
    if (raw) {
      const lock = JSON.parse(raw);
      if (lock.tabId === editLockTabId) {
        localStorage.removeItem(EDIT_LOCK_KEY);
      }
    }
  } catch (e) {}
  if (editLockInterval) {
    clearInterval(editLockInterval);
    editLockInterval = null;
  }
}

function isEditLocked() {
  try {
    const raw = localStorage.getItem(EDIT_LOCK_KEY);
    if (!raw) return false;
    const lock = JSON.parse(raw);
    return lock.tabId !== editLockTabId && Date.now() - lock.timestamp < EDIT_LOCK_TTL;
  } catch (e) {
    return false;
  }
}

// Cross-tab listener
window.addEventListener("storage", (event) => {
  if (event.key === EDIT_LOCK_KEY && event.newValue) {
    try {
      const lock = JSON.parse(event.newValue);
      if (lock.tabId !== editLockTabId) {
        // Another tab acquired the lock
        if (editingPersonId) {
          alert((window.t || ((k) => k))("editLockTaken"));
          window.closePersonEditor();
          hideCharacterSheet();
        }
      }
    } catch (e) {}
  }
});

// Release lock on tab close
window.addEventListener("beforeunload", () => {
  releaseEditLock();
});

// Dirty flag visual indicator + beforeunload warning
window.addEventListener("beforeunload", (event) => {
  if (dirty) {
    event.preventDefault();
    event.returnValue = "";
  }
});

/** The two dots of the toolbar. Written only when they change: each writing makes an e-ink screen work. */
function syncDots() {
  const put = (id, wanted) => {
    const dot = document.getElementById(id);
    if (!dot || dot.dataset.shown === JSON.stringify(wanted)) return;
    dot.dataset.shown = JSON.stringify(wanted);
    if (wanted.display) dot.style.display = wanted.display;
    if (wanted.colour) dot.style.background = wanted.colour;
    if (wanted.text) dot.title = wanted.text;
  };
  put("dirtyIndicator", { display: dirty ? "inline-block" : "none" });
  put("syncStatusIndicator", dirty ? { colour: "var(--warning, #f59e0b)", text: window.t("unsavedChanges") } : window.syncStatus());
}
setInterval(() => document.hidden || syncDots(), 500);
