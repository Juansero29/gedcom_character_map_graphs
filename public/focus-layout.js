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

  const RING = { near: 110, far: 640, step: 12, turns: 12, gap: 6 };
  // Where the text of a link may stand on it, from the middle person (0) to the other one (1)
  const ALONG = { near: [0.4, 0.34, 0.46, 0.28, 0.5, 0.22], far: [0.66, 0.72, 0.6, 0.78, 0.54, 0.84], any: [0.55, 0.62, 0.48, 0.7, 0.4, 0.34] };

  const placeBox = (box, x, y) => ({ left: box.left + x, right: box.right + x, top: box.top + y, bottom: box.bottom + y });
  const touches = (a, b) =>
    a.left < b.right + RING.gap && b.left < a.right + RING.gap && a.top < b.bottom + RING.gap && b.top < a.bottom + RING.gap;

  /** Whether the straight line between two points passes over a box. */
  function crosses(a, b, box) {
    let from = 0;
    let to = 1;
    for (const [start, move, low, high] of [[a.x, b.x - a.x, box.left, box.right], [a.y, b.y - a.y, box.top, box.bottom]]) {
      if (Math.abs(move) < 1e-9) {
        if (start < low || start > high) return false;
        continue;
      }
      const one = (low - start) / move;
      const two = (high - start) / move;
      from = Math.max(from, Math.min(one, two));
      to = Math.min(to, Math.max(one, two));
    }
    return from < to;
  }

  /** Every order of a short list; for a long one, as given and with the longest texts up and down. */
  function orders(people, slots) {
    if (people.length <= 5) {
      const all = (list) => (list.length < 2 ? [list] : list.flatMap((item, i) => all([...list.slice(0, i), ...list.slice(i + 1)]).map((rest) => [item, ...rest])));
      return all(people);
    }
    const wide = (person) => Math.max(0, ...person.labels.map((label) => label.width));
    const upright = slots.map((angle, i) => ({ i, tilt: Math.abs(Math.sin(angle)) })).sort((a, b) => b.tilt - a.tilt || a.i - b.i);
    const sorted = new Array(people.length);
    people.slice().sort((a, b) => wide(b) - wide(a)).forEach((person, k) => (sorted[upright[k].i] = person));
    return [people, sorted];
  }

  /**
   * People around one of them, each as near as the names and the texts of the links allow: one
   * long text must not push everybody away. Chooses the directions that show them largest.
   * @param hub    {box}  the name of the person in the middle, relative to their pin
   * @param people [{id, box, labels: [{id, width, height, side: "near"|"far"|"any"}]}]
   * @param room   {width, height} of the view, in pixels
   * @param pairs  [[id, id]] people linked to each other: side by side, their line passes over nobody
   * @returns {{spots: Map<string, {x, y}>, along: Map<*, number>, scale: number}} relative to the pin in the middle
   */
  function around(hub, people, room, { max = 1.6, pairs = [] } = {}) {
    let best = null;
    const n = people.length;
    const turns = n === 5 ? RING.turns / 2 : RING.turns; // five people already have 120 orders
    for (let turn = 0; turn < turns; turn += 1) {
      const slots = people.map((_, i) => -Math.PI / 2 + (2 * Math.PI * (i + turn / turns)) / n);
      orders(people, slots).forEach((order) => {
        const taken = [hub.box];
        const free = (box) => !taken.some((other) => touches(box, other));
        const spots = new Map();
        const along = new Map();
        let length = 0;
        let missed = 0;
        order.forEach((person, i) => {
          const at = (part, reach) => [Math.cos(slots[i]) * reach * part, Math.sin(slots[i]) * reach * part];
          let done = null;
          for (let reach = RING.near; !done; reach += RING.step) {
            const last = reach + RING.step > RING.far;
            const name = placeBox(person.box, ...at(1, reach));
            if (!free(name) && !last) continue;
            const boxes = [{ ...name, names: [person.id] }];
            const marks = [];
            const fits = person.labels.every((label) => {
              const half = { left: -label.width / 2, right: label.width / 2, top: -label.height / 2, bottom: label.height / 2 };
              const part = ALONG[label.side].find((candidate) => {
                const box = placeBox(half, ...at(candidate, reach));
                return free(box) && !boxes.some((other) => touches(box, other));
              });
              if (part === undefined && !last) return false;
              if (part === undefined) missed += 1;
              marks.push([label.id, part ?? ALONG[label.side][0]]);
              boxes.push(placeBox(half, ...at(part ?? ALONG[label.side][0], reach)));
              return true;
            });
            if (fits || last) done = { reach, boxes, marks };
          }
          const [x, y] = at(1, done.reach);
          spots.set(person.id, { x, y });
          done.marks.forEach(([id, part]) => along.set(id, part));
          taken.push(...done.boxes);
          length += done.reach;
        });
        const width = Math.max(...taken.map((box) => box.right)) - Math.min(...taken.map((box) => box.left));
        const height = Math.max(...taken.map((box) => box.bottom)) - Math.min(...taken.map((box) => box.top));
        const scale = Math.min(max, room.width / width, room.height / height);
        // As large as possible first; then close together. The first order found wins a tie.
        const over = pairs.reduce((sum, [a, b]) => {
          const [from, to] = [spots.get(a), spots.get(b)];
          return sum + taken.filter((box) => !box.names?.includes(a) && !box.names?.includes(b) && crosses(from, to, box)).length;
        }, 0);
        const score = scale - length / n / 4000 - missed - over * 0.12;
        if (!best || score > best.score + 0.03) best = { spots, along, scale, score };
      });
    }
    return best ? { spots: best.spots, along: best.along, scale: best.scale } : { spots: new Map(), along: new Map(), scale: max };
  }

  return { gather, viewOf, boxOf, overlap, around };
});
