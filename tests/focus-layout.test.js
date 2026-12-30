// Run with: node --test tests/focus-layout.test.js
const test = require("node:test");
const assert = require("node:assert");
const F = require("../public/focus-layout.js");

const p = (id, x, y, tie, half = 50) => ({ id, x, y, half, tie });
const clear = (people, places) => {
  for (let i = 0; i < people.length; i += 1) {
    for (let j = i + 1; j < people.length; j += 1) {
      const [a, b] = [people[i], people[j]];
      assert.ok(!F.overlap(F.boxOf(a, places.get(a.id)), F.boxOf(b, places.get(b.id))), `${a.id} covers ${b.id}`);
    }
  }
};

test("the family gathers around the person, who does not move", () => {
  const ego = p("ego", 1000, 400);
  const kin = [p("father", 100, 200, "family"), p("mother", 2400, 200, "family"), p("wife", 3000, 400, "spouse"),
    p("sister", 60, 400, "sibling"), p("son", 5000, 600, "family")];
  const at = F.gather(ego, kin, []);
  assert.equal(at.get("ego"), 1000);
  assert.ok(at.get("wife") > 1000 && at.get("wife") < 1150);
  assert.ok(at.get("sister") < 1000 && at.get("sister") > 850);
  assert.equal(at.get("father") + at.get("mother"), 2000, "parents are centered above");
  assert.ok(at.get("father") < at.get("mother"), "and keep their order");
  assert.equal(at.get("son"), 1000);
  clear([ego, ...kin], at);
});

test("the others make room on their own side", () => {
  const ego = p("ego", 1000, 400);
  const kin = [p("wife", 4000, 400, "spouse")];
  const others = [p("a", 1110, 400), p("b", 1230, 400), p("c", 880, 400), p("far", 3000, 400), p("row", 1000, 800)];
  const at = F.gather(ego, kin, others);
  assert.ok(at.get("a") > at.get("wife"));
  assert.ok(at.get("c") < 1000);
  assert.equal(at.get("far"), 3000, "nobody moves without a reason");
  assert.equal(at.get("row"), 1000);
  clear([ego, ...kin, ...others], at);
});

test("nobody covers anybody, whatever the birth years and however many relations", () => {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let round = 0; round < 40; round += 1) {
    const ego = p("ego", random() * 3000, random() * 1500);
    const ties = ["spouse", "sibling", "family", "other"];
    const kin = Array.from({ length: Math.floor(random() * 45) }, (_, i) => p(`k${i}`, random() * 6000, random() * 1500, ties[Math.floor(random() * 4)], 30 + random() * 60));
    const others = Array.from({ length: 170 }, (_, i) => p(`o${i}`, random() * 6000, random() * 1500, undefined, 30 + random() * 60));
    const at = F.gather(ego, kin, others);
    assert.equal(at.size, 1 + kin.length + others.length);
    clear([ego, ...kin, ...others], at);
  }
});

test("the view shows the relations, but names stay readable", () => {
  const ego = { x: 0, y: 0 };
  const room = { width: 1000, height: 600 };
  assert.deepEqual(F.viewOf(ego, [], room), { scale: 1.25, dx: 0, dy: 0 });
  assert.equal(F.viewOf(ego, [{ left: -5000, right: 100, top: -20, bottom: 40 }], room).scale, 0.85);
  // A father far above: she stands lower, still in the middle half of the view
  const view = F.viewOf(ego, [{ left: -50, right: 50, top: -450, bottom: -400 }], room);
  assert.ok(view.dy > 0 && view.dy <= 150);
  assert.ok(450 * view.scale <= 300 + view.dy + 0.01, "he is in the view");
  assert.ok(90 * view.scale <= 300 - view.dy + 0.01, "and so is her name");
});

test("nobody stands on the line to the parents", () => {
  const ego = p("ego", 1000, 900);
  const at = F.gather(ego, [p("father", 0, 200, "family"), p("uncle", 990, 550, "other")], [p("other", 1010, 550)]);
  assert.equal(at.get("father"), 1000);
  assert.ok(Math.abs(at.get("uncle") - 1000) > 50);
  assert.ok(Math.abs(at.get("other") - 1000) > 50);
});

test("parents of different ages are side by side", () => {
  const at = F.gather(p("ego", 1000, 900), [p("father", 0, 200, "family"), p("mother", 10, 420, "family")], []);
  assert.equal(at.get("father") + at.get("mother"), 2000);
  assert.ok(at.get("mother") - at.get("father") > 100);
});
