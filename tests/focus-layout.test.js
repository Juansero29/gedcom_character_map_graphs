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

const named = (id, width = 110) => ({ id, box: { left: -12, right: 8 + width, top: -14, bottom: 30 } });
const tied = (from, to, width, more = {}) => ({ from, to, ...more, labels: [{ id: `${from}-${to}`, width, height: 24, side: "any" }] });
const ROOM = { width: 608, height: 760 };
const two = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const families = [named("father"), named("mother"), named("son", 80), named("king"), named("queen"), named("prince"), named("friend", 130)];
const familyTies = [
  tied("father", "mother", 190, { level: true }), tied("father", "son", 90, { up: "father" }), tied("mother", "son", 95, { up: "mother" }),
  tied("king", "queen", 120, { level: true }), tied("king", "prince", 90, { up: "king" }), tied("queen", "prince", 95, { up: "queen" }),
];

test("an event: every text on its own line, nothing covered, parents above, the room used", () => {
  const { spots, along, boxes, broken } = F.arrange(families, familyTies, ROOM);
  assert.equal(broken, 0);
  boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => assert.ok(!two(a, b))));
  familyTies.forEach((tie) => {
    const part = along.get(`${tie.from}-${tie.to}`);
    assert.ok(part > 0.3 && part < 0.7);
    if (tie.up) assert.ok(spots.get(tie.up).y < spots.get(tie.up === tie.from ? tie.to : tie.from).y, `${tie.up} stands above`);
  });
  const size = (low, high) => Math.max(...boxes.map((box) => box[high])) - Math.min(...boxes.map((box) => box[low]));
  const scale = Math.min(ROOM.width / size("left", "right"), ROOM.height / size("top", "bottom"));
  assert.ok(scale > 1 && size("left", "right") * scale > ROOM.width * 0.8 && size("top", "bottom") * scale > ROOM.height * 0.7);
});

test("an event: a new name leaves the others about where they were", () => {
  const { shares } = F.arrange(families, familyTies, ROOM);
  const next = F.arrange([...families, named("nurse")], [...familyTies, tied("nurse", "friend", 80)], ROOM, { before: shares });
  const moved = families.filter(({ id }) => Math.hypot(next.shares.get(id).x - shares.get(id).x, next.shares.get(id).y - shares.get(id).y) > 0.15);
  assert.equal(next.broken, 0);
  assert.ok(moved.length <= 2, `${moved.length} moved`);
});

test("an event: one person, nobody linked, and a crowd around one", () => {
  assert.equal(F.arrange([named("a")], [], ROOM).spots.size, 1);
  assert.equal(F.arrange([named("a"), named("b"), named("c")], [], ROOM).broken, 0);
  const many = Array.from({ length: 12 }, (_, i) => named(`p${i}`, 90 + i * 5));
  assert.equal(F.arrange(many, many.slice(1).map(({ id }, i) => tied("p0", id, 70 + i * 9)), ROOM).broken, 0);
});
