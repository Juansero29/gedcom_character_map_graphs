const test = require("node:test");
const assert = require("node:assert/strict");
const { eventOf, lines, progress, DRAW_MS, HOLD_MS } = require("../public/route-motion.js");

const event = (place, label = "", text = "") => ({ place, label, text: `${label} ${text}` });

test("a journey belongs to the event with its title, else to the one where it ends", () => {
  const events = [event("Northmarch", "Council"), event("Eastford", "Feast"), event("Eastford", "The long ride")];
  assert.equal(eventOf({ from: "Northmarch", to: "Eastford", label: "the long ride" }, events), 2);
  assert.equal(eventOf({ from: "Northmarch", to: "Eastford", label: "Ride" }, events), 1);
});

test("else to the event that speaks of where it goes, else to the last one where it leaves", () => {
  const events = [event("Northmarch", "Council"), event("Northmarch", "News from Highkeep"), event("Northmarch", "Farewell")];
  assert.equal(eventOf({ from: "Northmarch", to: "Highkeep" }, events), 1);
  assert.equal(eventOf({ from: "Northmarch", to: "Saltmere" }, events), 2);
  assert.equal(eventOf({ from: "Farhaven", to: "Saltmere" }, events), 0);
  assert.equal(eventOf({ from: "Farhaven", to: "Saltmere" }, []), -1);
});

test("a journey moves during its event only, and is drawn once", () => {
  const travels = [{ from: "Northmarch", to: "Eastford" }];
  const events = [event("Eastford"), event("Eastford"), event("Highkeep")];
  const at = (current) => lines(travels, events, current).map((line) => [line.from, line.to, line.moving]);
  assert.deepEqual(at(0), [["Northmarch", "Eastford", true], ["Eastford", "Highkeep", false]]);
  assert.deepEqual(at(1), [["Northmarch", "Eastford", false], ["Eastford", "Highkeep", false]]);
  assert.deepEqual(at(2), [["Northmarch", "Eastford", false], ["Eastford", "Highkeep", true]]);
});

test("a move between two events is not repeated when a journey tells it", () => {
  const found = lines([{ from: "Northmarch", to: "Eastford" }], [event("Northmarch"), event("Eastford")], 1);
  assert.equal(found.length, 1);
  assert.equal(found[0].travel, 0);
  assert.deepEqual(lines([{ from: "", to: "Eastford" }, { from: "Eastford", to: "Eastford" }], [], -1), []);
});

test("the line grows from the start to the end, waits, and starts again", () => {
  assert.equal(progress(0), 0);
  assert.equal(progress(DRAW_MS / 2), 0.5);
  assert.equal(progress(DRAW_MS), 1);
  assert.equal(progress(DRAW_MS + HOLD_MS - 1), 1);
  assert.equal(progress(DRAW_MS + HOLD_MS), 0);
  let before = 0;
  for (let t = 0; t <= DRAW_MS; t += 100) {
    assert.ok(progress(t) >= before);
    before = progress(t);
  }
});
