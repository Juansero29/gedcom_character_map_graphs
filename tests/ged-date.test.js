// Run with: node --test tests/ged-date.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const GedDate = require("../public/ged-date.js");

test("writes the tablet's dates the GEDCOM way", () => {
  assert.equal(GedDate.fromIso("1316-06-05"), "5 JUN 1316");
  assert.equal(GedDate.fromIso("ABT 1316-06"), "ABT JUN 1316");
  assert.equal(GedDate.fromIso("BET 1316-06-05 AND 1317-01-31"), "BET 5 JUN 1316 AND 31 JAN 1317");
  for (const same of ["1316", "5 JUN 1316", "ABT 1316", "1316-1317", "1316-13-01", "1316-06-40", "-0044", "", null, undefined]) {
    assert.equal(GedDate.fromIso(same), same);
  }
  assert.equal(GedDate.yearBeforeEra("-0044"), -44);
  assert.equal(GedDate.yearBeforeEra("-0044-03-15"), -44);
  assert.equal(GedDate.yearBeforeEra("1316"), null);
});

// The date functions of the page, as they are in graph.js
function pageFunctions() {
  const source = fs.readFileSync(path.join(__dirname, "../public/graph.js"), "utf8").replace(/\r\n/g, "\n");
  const take = (start) => {
    const from = source.indexOf(`\n${start}`);
    assert.ok(from >= 0, start);
    return source.slice(from, source.indexOf("\n}", from) + 2);
  };
  const names = ["parseGedDateParts", "gedPartsToDate", "diffAgeYears", "ageAtDeathOf", "wouldBeAgeAt", "ageAtNarrative", "narrativeBounds", "deathKnownOnGraph"];
  const code = [take("const GED_MONTH_INDEX") + ";", ...names.map((name) => take(`function ${name}(`))].join("\n");
  return new Function("GedDate", "window", `let currentNarrative = null;${code}
    return { parseGedDateParts, ageAtNarrative, at(n) { currentNarrative = n; }, deathKnownOnGraph };`)(GedDate, {});
}

test("a dead king is dead from the next chapter on", () => {
  const page = pageFunctions();
  const king = { birth: { date: "1289-10-04" }, death: { date: "1316-06-05", status: true } };
  page.at({ start: "1316-06-05T08:00:00", end: "1316-06-05T18:00:00" });
  assert.equal(page.deathKnownOnGraph(king), false);
  page.at({ start: "1316-07-16T08:00:00", end: "1316-07-16T18:00:00" });
  assert.equal(page.deathKnownOnGraph(king), true);
  const age = page.ageAtNarrative(king, new Date("1316-07-16T12:00:00"));
  assert.equal(age.kind, "dead");
  assert.equal(age.ageAtDeath.years, 26);
  assert.equal(age.ageAtDeath.approx, false);
  assert.equal(page.deathKnownOnGraph({ death: { date: "-0044", status: true } }), true);
  assert.equal(page.deathKnownOnGraph({ death: { date: "1316-08-01", status: true } }), false);
  assert.deepEqual(page.parseGedDateParts("5 JUN 1316"), { year: 1316, month: 6, day: 5, approx: false });
});
