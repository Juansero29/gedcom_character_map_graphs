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

  const MARGIN = 6; // between a name or a text and the next

  const placeBox = (box, x, y) => ({ left: box.left + x, right: box.right + x, top: box.top + y, bottom: box.bottom + y });
  const touches = (a, b) =>
    a.left < b.right + MARGIN && b.left < a.right + MARGIN && a.top < b.bottom + MARGIN && b.top < a.bottom + MARGIN;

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

  // —— Everybody of an event, in the free view ————————————————————————————————

  // What is worse than what. A text that touches something cannot be read; the rest is a matter of taste
  const BAD = { names: 1000, text: 500, hidden: 300, foreign: 220, crossing: 160, angle: 45, order: 190, own: 14 };
  const SPOTS = { any: [0.5, 0.42, 0.58, 0.34, 0.66], near: [0.3, 0.36, 0.24, 0.42], far: [0.7, 0.64, 0.76, 0.58] };

  const WORK = 600000; // comparisons, so that a crowd does not hold up a tablet: about a quarter of a second on a computer

  const middleOf = (box) => ({ x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 });
  const turn = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const meet = (a, b, c, d) => turn(a, b, c) > 0 !== turn(a, b, d) > 0 && turn(c, d, a) > 0 !== turn(c, d, b) > 0;

  /**
   * Places people and the texts of their links in a room, all at once. A text always stands on its
   * own line. Starts from a few orders and moves one person at a time while that is better.
   */
  function search(people, links, size, starts, work) {
    const n = people.length;
    const cols = Math.max(2, Math.min(9, Math.round(size.width / 85)));
    const rows = Math.max(2, Math.min(13, Math.round(size.height / 62)));
    const ideal = Math.sqrt((size.width * size.height) / Math.max(n, 2)) * 0.95;
    const linksOf = people.map((_, i) => links.filter((link) => link.a === i || link.b === i));
    const seats = people.map(({ box }) => {
      const free = [];
      const across = Math.max(0, size.width - (box.right - box.left));
      const down = Math.max(0, size.height - (box.bottom - box.top));
      for (let r = 0; r < rows; r += 1) {
        for (let c = 0; c < cols; c += 1) free.push({ x: (across * c) / (cols - 1) - box.left, y: (down * r) / (rows - 1) - box.top });
      }
      return free;
    });

    const run = (start) => {
      const at = new Array(n).fill(null);
      const names = new Array(n).fill(null);
      const texts = new Map(links.map((link) => [link, []]));
      const isThere = (link) => at[link.a] && at[link.b];

      /** What is wrong with person `i` standing at `spot`, and where the texts of their links would go. */
      const judge = (i, spot) => {
        work.left -= n + links.length * (1 + linksOf[i].length);
        const name = placeBox(people[i].box, spot.x, spot.y);
        const here = middleOf(name);
        let cost = 0;
        let broken = 0;
        const add = (kind, times = 1) => {
          cost += BAD[kind] * times;
          if (kind === "names" || kind === "text" || kind === "hidden" || kind === "foreign") broken += times;
        };
        const own = linksOf[i].filter((link) => at[link.a === i ? link.b : link.a]);
        for (let j = 0; j < n; j += 1) {
          if (j === i || !at[j]) continue;
          if (touches(name, names[j])) add("names");
          const there = middleOf(names[j]);
          const away = Math.hypot(here.x - there.x, here.y - there.y) / ideal;
          if (own.some((link) => link.a === j || link.b === j)) cost += 26 * Math.abs(away - 0.95);
          else if (away < 1.6) cost += 30 * (1.6 - away) ** 2;
        }
        links.forEach((link) => {
          if (link.a === i || link.b === i || !isThere(link)) return;
          if (crosses(at[link.a], at[link.b], name)) add("hidden");
          texts.get(link).forEach(({ box }) => touches(box, name) && add("text"));
        });
        const placed = [];
        const ways = own.map((link) => {
          const j = link.a === i ? link.b : link.a;
          return { link, j, from: link.a === i ? spot : at[j], to: link.a === i ? at[j] : spot };
        });
        ways.forEach(({ link, j, from, to }, k) => {
          const high = link.a === i ? spot.y : at[j].y;
          const low = link.a === i ? at[j].y : spot.y;
          if (link.up && (link.up === "a" ? low - high : high - low) < 45) add("order");
          if (link.level) cost += Math.min(70, Math.abs(high - low) * 0.25);
          if (crosses(from, to, { ...name, left: name.left + 26 })) add("own");
          if (crosses(from, to, { ...names[j], left: names[j].left + 26 })) add("own");
          for (let other = 0; other < n; other += 1) {
            if (other !== i && other !== j && at[other] && crosses(from, to, names[other])) add("hidden");
          }
          links.forEach((other) => {
            if (other === link || !isThere(other) || other.a === i || other.b === i) return;
            if (other.a !== j && other.b !== j && meet(from, to, at[other.a], at[other.b])) add("crossing");
            texts.get(other).forEach(({ box }) => crosses(from, to, box) && add("foreign"));
          });
          // Two lines leaving somebody almost together read as one
          const heading = Math.atan2(at[j].y - spot.y, at[j].x - spot.x);
          ways.slice(k + 1).forEach((next) => {
            const gap = Math.abs(Math.atan2(at[next.j].y - spot.y, at[next.j].x - spot.x) - heading);
            const angle = Math.min(gap, 2 * Math.PI - gap);
            if (angle < 0.5) add("angle", (0.5 - angle) * 2);
          });
        });
        const marks = ways.flatMap(({ link, j, from, to }) =>
          link.labels.map((label) => {
            let best = null;
            SPOTS[label.side].forEach((part, rank) => {
              const x = from.x + (to.x - from.x) * part;
              const y = from.y + (to.y - from.y) * part;
              const box = { left: x - label.width / 2, right: x + label.width / 2, top: y - label.height / 2, bottom: y + label.height / 2 };
              let over = touches(box, name) ? 1 : 0;
              for (let other = 0; other < n; other += 1) if (other !== i && at[other] && touches(box, names[other])) over += 1;
              placed.forEach((mark) => { if (touches(mark.box, box)) over += 1; });
              let foreign = 0;
              links.forEach((other) => {
                if (other === link) return;
                const way = ways.find((one) => one.link === other);
                if (!way && !isThere(other)) return;
                if (!way) texts.get(other).forEach((mark) => { if (touches(mark.box, box)) over += 1; });
                if (crosses(way ? way.from : at[other.a], way ? way.to : at[other.b], box)) foreign += 1;
              });
              const outside = box.left < -6 || box.right > size.width + 6 || box.top < -6 || box.bottom > size.height + 6 ? 1 : 0;
              const bad = (over + outside) * BAD.text + foreign * BAD.foreign + rank;
              if (!best || bad < best.bad) best = { link, label, part, box, bad, broken: over + outside + foreign };
            });
            cost += best.bad;
            broken += best.broken;
            placed.push(best);
            return best;
          })
        );
        return { cost, broken, marks };
      };
      const put = (i, spot, { marks }) => {
        at[i] = spot;
        names[i] = placeBox(people[i].box, spot.x, spot.y);
        linksOf[i].forEach((link) => texts.set(link, marks.filter((mark) => mark.link === link)));
      };
      const bestSeat = (i, now) => {
        let best = now;
        seats[i].forEach((spot) => {
          const found = { spot, ...judge(i, spot) };
          if (!best || found.cost < best.cost - 1) best = found;
        });
        return best;
      };

      const stand = (i, spot) => put(i, spot, judge(i, spot));
      const costOf = (i, j) => judge(i, at[i]).cost + judge(j, at[j]).cost;
      const exchange = (i, j) => {
        const [one, two] = [at[i], at[j]];
        const before = costOf(i, j);
        const inside = (k, { x, y }) => ({ x: Math.min(Math.max(x, -people[k].box.left), size.width - people[k].box.right), y });
        const swap = (a, b) => {
          at[i] = null; // neither is in the way of the other meanwhile
          stand(j, b);
          stand(i, a);
          stand(j, b);
        };
        swap(inside(i, two), inside(j, one));
        if (costOf(i, j) < before - 1) return true;
        swap(one, two);
        return false;
      };

      start.order.forEach((i) => {
        const share = start.shares?.get(people[i].id);
        const seat = share && seats[i].reduce((best, spot) => {
          const far = (one) => Math.hypot(one.x - share.x * size.width, one.y - share.y * size.height);
          return far(spot) < far(best) ? spot : best;
        });
        const found = seat ? { spot: seat, ...judge(i, seat) } : bestSeat(i, null);
        put(i, found.spot, found);
      });
      for (let pass = 0; pass < 5; pass += 1) {
        let isBetter = false;
        for (let i = 0; i < n; i += 1) {
          const now = { spot: at[i], ...judge(i, at[i]) };
          put(i, now.spot, now);
          if (start.shares?.has(people[i].id) && !now.broken && now.cost < BAD.crossing) continue; // who stands well stays
          const best = bestSeat(i, now);
          if (best.spot === now.spot) continue;
          put(i, best.spot, best);
          isBetter = true;
        }
        // Two people may each be well only where the other one is
        if (!start.shares) for (let i = 0; i < n; i += 1) for (let j = i + 1; j < n && work.left > 0; j += 1) isBetter = exchange(i, j) || isBetter;
        if (!isBetter || work.left < 0) break;
      }
      const ends = people.map((_, i) => judge(i, at[i]));
      return { at, names, texts, cost: ends.reduce((sum, end) => sum + end.cost, 0) / 2, broken: ends.reduce((sum, end) => sum + end.broken, 0) };
    };
    const first = run(starts[0]);
    // A new name must not send everybody elsewhere
    if (starts[0].shares && !first.broken) return first;
    return [first, ...starts.slice(1).map((start) => (work.left > 0 ? run(start) : first))].reduce((best, one) => (one.broken < best.broken || (one.broken === best.broken && one.cost < best.cost) ? one : best));
  }

  /**
   * The people of an event in the free view, as large as the room allows.
   * @param people [{id, box}]  the name of each, relative to their pin
   * @param links  [{from, to, up, level, labels: [{id, width, height, side}]}]  one for two people.
   *   `up`: the id of the parent, who stands above; `level`: side by side, as a couple;
   *   `side`: "near" `from`, "far" from it, or "any"
   * @param room   {width, height} of the view, in pixels
   * @param before the `shares` of the last arrangement: who was there stays about there
   * @returns {{spots: Map<string, {x, y}>, along: Map<*, number>, boxes: object[], shares: Map<string, {x, y}>}}
   */
  function arrange(people, links, room, { min = 0.45, max = 1.5, before = null } = {}) {
    const index = new Map(people.map((person, i) => [person.id, i]));
    const ties = links.map((link) => ({
      a: index.get(link.from),
      b: index.get(link.to),
      up: link.up == null ? "" : link.up === link.from ? "a" : "b",
      level: Boolean(link.level),
      labels: link.labels || [],
    }));
    const degree = people.map((_, i) => ties.filter((tie) => tie.a === i || tie.b === i).length);
    // Family by family, each from the one with the most links
    const order = [];
    const visit = (i) => {
      if (order.includes(i)) return;
      order.push(i);
      ties.filter((tie) => tie.a === i || tie.b === i).map((tie) => (tie.a === i ? tie.b : tie.a)).sort((a, b) => degree[b] - degree[a] || a - b).forEach(visit);
    };
    people.map((_, i) => i).sort((a, b) => degree[b] - degree[a] || a - b).forEach(visit);
    // Few people: many beginnings, as each of them may end in a different arrangement
    const turned = (k) => ({ order: [...order.slice(k), ...order.slice(0, k)] });
    const starts = [{ order }, { order: [...order].reverse() }, ...(people.length <= 9 ? order.slice(1).map((_, k) => turned(k + 1)) : [])];
    const known = before ? people.filter(({ id }) => before.has(id)).length : 0;
    if (known && known >= people.length / 2) {
      const isKnown = (i) => before.has(people[i].id);
      starts.unshift({ order: [...order.filter(isKnown), ...order.filter((i) => !isKnown(i))], shares: before });
    }

    const area = (box) => (box.right - box.left + 16) * (box.bottom - box.top + 16);
    const needed = people.reduce((sum, { box }) => sum + area(box), 0) + ties.reduce((sum, { labels }) => sum + labels.reduce((all, one) => all + (one.width + 16) * (one.height + 16), 0), 0);
    let scale = Math.max(min, Math.min(max, Math.sqrt((room.width * room.height) / (needed * 2.6 * Math.max(1, ties.length / people.length)))));
    const work = { left: WORK };
    let best = null;
    for (;;) {
      const size = { width: room.width / scale, height: room.height / scale };
      const found = { ...search(people, ties, size, work.left < WORK / 2 ? starts.slice(0, 1) : starts, work), size };
      // One text in the way is better than everything a good deal smaller
      found.value = scale - found.broken * 0.05;
      if (!best || found.value > best.value) best = found;
      if (!found.broken || scale <= min || work.left < 0) break;
      scale = Math.max(min, scale / (found.broken > 6 ? 1.35 : 1.16));
    }
    const along = new Map();
    const boxes = [...best.names];
    best.texts.forEach((marks) => marks.forEach((mark) => {
      along.set(mark.label.id, mark.part);
      boxes.push(mark.box);
    }));
    return {
      spots: new Map(people.map(({ id }, i) => [id, best.at[i]])),
      shares: new Map(people.map(({ id }, i) => [id, { x: best.at[i].x / best.size.width, y: best.at[i].y / best.size.height }])),
      along,
      boxes,
      broken: best.broken,
    };
  }

  return { gather, viewOf, boxOf, overlap, arrange };
});
