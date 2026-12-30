/**
 * Which place names fit on the map, and on which side of their pin.
 *
 * Everything is in pixels at the current zoom. The current place and those of the chapter's route
 * always get their name. The others get it only where it covers no other name and no pin, so that
 * more names appear as the reader zooms in.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.PlaceLabels = factory();
})(typeof self !== "undefined" ? self : this, function () {
  const GAP = 4;
  const RANK = { active: 0, route: 1, other: 2 };

  const covered = (a, b) => {
    const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    return w > 0 && h > 0 ? w * h : 0;
  };
  const pinBox = (p) => ({ left: p.x - p.radius, right: p.x + p.radius, top: p.y - p.radius, bottom: p.y + p.radius });

  function boxesAround(p) {
    const { x, y, width: w, height: h } = p;
    const away = p.radius + GAP;
    const box = (left, top) => ({ left, top, right: left + w, bottom: top + h });
    return [box(x + away, y - h / 2), box(x - away - w, y - h / 2), box(x - w / 2, y - away - h), box(x - w / 2, y + away)];
  }

  /**
   * @param places [{id, x, y, radius, width, height, kind}]  kind: "active", "route" or "other";
   *               x and y are the pin, width and height the size of the name
   * @returns {Map<string, {left: number, top: number}>} corner of each name that is shown
   */
  function arrange(places) {
    const shown = new Map();
    const names = [];
    const pins = places.map((p) => ({ id: p.id, kind: p.kind, box: pinBox(p) }));
    const order = places
      .map((p, i) => ({ p, i }))
      .sort((a, b) => RANK[a.p.kind] - RANK[b.p.kind] || a.i - b.i);
    order.forEach(({ p }) => {
      const must = p.kind !== "other";
      const others = pins.filter((pin) => pin.id !== p.id && (!must || pin.kind !== "other"));
      let best = null;
      boxesAround(p).forEach((box) => {
        const wide = { left: box.left - GAP, right: box.right + GAP, top: box.top - 1, bottom: box.bottom + 1 };
        const hidden =
          names.reduce((sum, name) => sum + covered(wide, name), 0) +
          others.reduce((sum, pin) => sum + covered(wide, pin.box), 0);
        if (!best || hidden < best.hidden) best = { box, hidden };
      });
      if (best.hidden > 0 && !must) return;
      names.push(best.box);
      shown.set(p.id, { left: best.box.left, top: best.box.top });
    });
    return shown;
  }

  /**
   * The zoom at which the two closest pins are `gap` pixels apart, between `min` and `max`.
   * @param points [{x, y}] in pixels at zoom 0; places at the same spot are ignored
   */
  function zoomToTellApart(points, { gap = 30, min = 0, max = 18 } = {}) {
    let closest = Infinity;
    points.forEach((a, i) =>
      points.slice(i + 1).forEach((b) => {
        const distance = Math.hypot(a.x - b.x, a.y - b.y);
        if (distance * 2 ** max > 1) closest = Math.min(closest, distance);
      })
    );
    if (closest === Infinity) return min;
    return Math.min(max, Math.max(min, Math.ceil(Math.log2(gap / closest))));
  }

  return { arrange, zoomToTellApart };
});
