const test = require("node:test");
const assert = require("node:assert");
const { arrange, zoomToTellApart } = require("../public/place-labels.js");

const place = (id, x, y, kind = "other", width = 60) => ({ id, x, y, kind, width, height: 16, radius: 6 });
const box = (p, at) => ({ left: at.left, right: at.left + p.width, top: at.top, bottom: at.top + p.height });
const overlap = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

test("a place alone has its name on the right of its pin", () => {
  assert.deepStrictEqual(arrange([place("a", 100, 100)]).get("a"), { left: 110, top: 92 });
});

test("a name goes to another side when the right one is taken", () => {
  const at = arrange([place("a", 100, 100), place("b", 130, 100)]);
  assert.ok(at.get("a").left < 100);
  assert.ok(at.get("b").left > 130);
});

test("in a crowd, no name covers another name or a pin", () => {
  const crowd = Array.from({ length: 200 }, (_, i) => place(`p${i}`, (i * 137) % 700, (i * 211) % 500));
  const at = arrange(crowd);
  const shown = crowd.filter((p) => at.has(p.id));
  assert.ok(shown.length > 5 && shown.length < crowd.length);
  shown.forEach((p, i) => {
    const mine = box(p, at.get(p.id));
    shown.slice(i + 1).forEach((q) => assert.ok(!overlap(mine, box(q, at.get(q.id)))));
    crowd.forEach((q) => {
      if (q !== p) assert.ok(!overlap(mine, { left: q.x - 6, right: q.x + 6, top: q.y - 6, bottom: q.y + 6 }));
    });
  });
});

test("the current place and the route always have their name, before the others", () => {
  const same = [place("o", 100, 100), place("r", 100, 100, "route"), place("a", 100, 100, "active")];
  const crowd = Array.from({ length: 40 }, (_, i) => place(`p${i}`, 80 + (i % 8) * 6, 80 + Math.floor(i / 8) * 8));
  const at = arrange([...crowd, ...same]);
  assert.ok(at.has("r") && at.has("a"));
  assert.deepStrictEqual(at.get("a"), { left: 110, top: 92 });
});

test("zooming in shows more names", () => {
  const at = (zoom) => arrange(Array.from({ length: 50 }, (_, i) => place(`p${i}`, ((i * 37) % 100) * zoom, ((i * 53) % 100) * zoom))).size;
  assert.ok(at(8) > at(2));
});

test("the starting zoom tells the closest pins of the route apart, within limits", () => {
  const apart = (px) => zoomToTellApart([{ x: 0, y: 0 }, { x: px, y: 0 }, { x: 9, y: 9 }], { gap: 30, min: 7, max: 12 });
  assert.strictEqual(apart(8 / 2 ** 7), 9); // 8 px at zoom 7, 32 px at zoom 9
  assert.strictEqual(apart(5), 7);
  assert.strictEqual(apart(0.001), 12);
  assert.strictEqual(zoomToTellApart([{ x: 1, y: 1 }], { min: 7, max: 12 }), 7);
  assert.strictEqual(zoomToTellApart([{ x: 1, y: 1 }, { x: 1, y: 1 }], { min: 7, max: 12 }), 7);
});
