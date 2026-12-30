/**
 * Bring the relations of one person next to them in the layered views.
 *
 * There the height means something, a generation or a birth year, so nobody changes height:
 * people only slide sideways. The selected person does not move at all. Everybody else makes
 * room, on their own side.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.FocusLayout = factory();
})(typeof self !== "undefined" ? self : this, function () {
  const GAP = 18;
  const ABOVE = 18; // circle
  const BELOW = 48; // name and age under it

  const boxOf = (person, x) => ({ left: x - person.half, right: x + person.half, top: person.y - ABOVE, bottom: person.y + BELOW });
  const sameBand = (a, b) => a.top < b.bottom && b.top < a.bottom;
  // Exactly side by side is fine, rounding included
  const overlap = (a, b) => sameBand(a, b) && a.left < b.right + GAP - 0.01 && b.left < a.right + GAP - 0.01;

  /** The free place nearest to `wanted`; `side` (-1 or 1) keeps the person on that side of `from`. */
  function freeX(person, wanted, taken, side = 0, from = 0) {
    const near = taken.filter((box) => sameBand(box, boxOf(person, 0)));
    const free = (x) => !near.some((box) => overlap(box, boxOf(person, x)));
    if (free(wanted)) return wanted;
    let best = null;
    near.forEach((box) => {
      [box.left - GAP - person.half, box.right + GAP + person.half].forEach((x) => {
        if (side && Math.sign(x - from) !== side) return;
        if ((best === null || Math.abs(x - wanted) < Math.abs(best - wanted)) && free(x)) best = x;
      });
    });
    return best ?? wanted;
  }

  /**
   * @param ego    {id, x, y, half}
   * @param kin    [{id, x, y, half, tie}]  tie: "spouse", "sibling", "family" or "other"
   * @param others [{id, x, y, half}]
   * @returns {Map<string, number>} the new x of everybody
   */
  function gather(ego, kin, others) {
    const places = new Map([[ego.id, ego.x]]);
    const taken = [boxOf(ego, ego.x)];
    const put = (person, x) => {
      places.set(person.id, x);
      taken.push(boxOf(person, x));
    };
    const byX = (a, b) => a.x - b.x || String(a.id).localeCompare(String(b.id));
    const beside = kin.filter((p) => sameBand(boxOf(p, 0), boxOf(ego, 0)));

    // Beside: brothers and sisters on the left, husbands and wives on the right
    beside.filter((p) => p.tie === "spouse").sort(byX).forEach((p) => put(p, freeX(p, ego.x + ego.half + GAP + p.half, taken, 1, ego.x)));
    beside.filter((p) => p.tie === "sibling").sort(byX).reverse().forEach((p) => put(p, freeX(p, ego.x - ego.half - GAP - p.half, taken, -1, ego.x)));

    // Above and below: parents, then children, each group centered on the person. Members of
    // one group can be at different heights (birth years), so nobody stands on another's line.
    const apart = kin.filter((p) => !beside.includes(p));
    [-1, 1].forEach((side) => {
      const family = apart.filter((p) => p.tie !== "other" && Math.sign(p.y - ego.y) === side).sort(byX);
      if (!family.length) return;
      let x = ego.x - family.reduce((sum, p) => sum + p.half * 2 + GAP, -GAP) / 2;
      family.forEach((p) => {
        put(p, freeX(p, x + p.half, taken));
        x += p.half * 2 + GAP;
      });
      // The line to them starts straight up or down: keep it free
      const near = family.reduce((best, p) => (Math.abs(p.y - ego.y) < Math.abs(best.y - ego.y) ? p : best));
      const [top, bottom] = side < 0 ? [near.y + BELOW, ego.y - ABOVE] : [ego.y + BELOW, near.y - ABOVE];
      if (bottom > top) taken.push({ left: ego.x - 6, right: ego.x + 6, top, bottom });
    });

    // Other links fan out on both sides, the farthest ones closest to the middle
    const links = kin.filter((p) => p.tie === "other").sort(byX);
    const half = Math.ceil(links.length / 2);
    [[-1, links.slice(0, half)], [1, links.slice(half)]].forEach(([side, list]) => {
      list
        .sort((a, b) => Math.abs(b.y - ego.y) - Math.abs(a.y - ego.y) || byX(a, b))
        .forEach((p, i) => put(p, freeX(p, ego.x + side * (p.half + 24 + i * 56), taken, side, ego.x)));
    });
    beside.filter((p) => p.tie === "family").sort(byX).forEach((p) => put(p, freeX(p, ego.x, taken)));

    // The others: from the nearest to the farthest, so that each pushes the next one outward
    others
      .slice()
      .sort((a, b) => Math.abs(a.x - ego.x) - Math.abs(b.x - ego.x) || byX(a, b))
      .forEach((p) => put(p, freeX(p, p.x, taken, p.x < ego.x ? -1 : 1, ego.x)));
    return places;
  }

  /**
   * How to look at the person: in the middle, as large as it can be while their relations fit,
   * but never so small that names cannot be read. When the relations are mostly on one side, the
   * person stands a little off the middle, by a quarter of the view at most, to show more of them.
   * @param boxes  [{left, right, top, bottom}] of the relations  @param room {width, height}
   * @returns {{scale: number, dx: number, dy: number}} shift from the middle, in screen pixels
   */
  function viewOf(ego, boxes, room, { min = 0.85, max = 1.25 } = {}) {
    const need = { left: 90, right: 90, top: 60, bottom: 90 };
    boxes.forEach((box) => {
      need.left = Math.max(need.left, ego.x - box.left);
      need.right = Math.max(need.right, box.right - ego.x);
      need.top = Math.max(need.top, ego.y - box.top);
      need.bottom = Math.max(need.bottom, box.bottom - ego.y);
    });
    const fit = (size, before, after) => Math.min(size / (before + after), (size * 0.75) / Math.max(before, after));
    const best = Math.min(fit(room.width, need.left, need.right), fit(room.height, need.top, need.bottom));
    // A little smaller when that is enough to show everybody
    const scale = best >= min * 0.8 ? Math.min(max, best) : min;
    const shift = (size, before, after) => {
      const missing = Math.max(before, after) * scale - size / 2;
      if (missing <= 0) return 0;
      const spare = Math.max(0, size / 2 - Math.min(before, after) * scale);
      return Math.min(missing, spare, size / 4) * (before > after ? 1 : -1);
    };
    return { scale, dx: shift(room.width, need.left, need.right), dy: shift(room.height, need.top, need.bottom) };
  }

  return { gather, viewOf, boxOf, overlap };
});
