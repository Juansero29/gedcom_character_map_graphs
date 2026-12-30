/**
 * The lines of the chapter's journeys on the map, and which ones are still going on.
 *
 * A journey does not say to which event it belongs. It is worked out from what both say. The line
 * of a journey draws itself again and again while its event is the current one, then stays still.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.RouteMotion = factory();
})(typeof self !== "undefined" ? self : this, function () {
  const fold = (text) =>
    String(text || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

  /**
   * @param travel {from, to, label}  from and to are names of places
   * @param events [{place, label, text}] in the order of the story
   * @returns {number} index of the event of this journey, -1 without any event
   */
  function eventOf(travel, events) {
    const to = fold(travel.to);
    const from = fold(travel.from);
    const label = fold(travel.label);
    const first = (test) => events.findIndex(test);
    const tries = [
      () => (label ? first((event) => fold(event.label) === label) : -1),
      () => (to ? first((event) => fold(event.place) === to) : -1), // it ends where this event happens
      () => (to ? first((event) => ` ${fold(event.text)} `.includes(` ${to} `)) : -1),
      () => (from ? events.map((event) => fold(event.place)).lastIndexOf(from) : -1), // it leaves from there
    ];
    for (const attempt of tries) {
      const index = attempt();
      if (index >= 0) return index;
    }
    return events.length ? 0 : -1;
  }

  /**
   * The lines to draw: the journeys told, then the moves from one event to the next that no
   * journey tells.
   * @param travels [{from, to, label}]  @param events as in eventOf  @param current index of the current event
   * @returns {[{from, to, travel?, event, moving: boolean}]} `travel` and `event` are indexes
   */
  function lines(travels, events, current) {
    const found = [];
    const told = new Set();
    travels.forEach((travel, index) => {
      if (!travel.from || !travel.to || travel.from === travel.to) return;
      const event = eventOf(travel, events);
      told.add(`${travel.from}|${travel.to}`);
      found.push({ from: travel.from, to: travel.to, travel: index, event, moving: event === current });
    });
    let last = null;
    events.forEach(({ place }, index) => {
      if (!place) return;
      if (last && last !== place && !told.has(`${last}|${place}`)) {
        found.push({ from: last, to: place, event: index, moving: index === current });
      }
      last = place;
    });
    return found;
  }

  const DRAW_MS = 3600;
  const HOLD_MS = 1600;

  /** How much of a moving line is drawn, 0 to 1: slow at both ends, then still for a while. */
  function progress(elapsed) {
    const t = Math.min(1, (elapsed % (DRAW_MS + HOLD_MS)) / DRAW_MS);
    return t < 0.5 ? 2 * t * t : 1 - (2 - 2 * t) ** 2 / 2;
  }

  return { eventOf, lines, progress, DRAW_MS, HOLD_MS };
});
