// Run with: node --test tests/*.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const G = require("../public/ged-patch.js");

const FIXTURE = `0 HEAD
1 SOUR Test
1 GEDC
2 VERS 5.5

0 @I0001@ INDI
1 NAME Louis /Capet/
2 NICK Le Roi
1 SEX M
1 BIRT
2 DATE ABT 1289
1 OCCU Roi
1 QUOT "Le voici."
2 TYPE Première mention
1 NOTE Un roi.
2 CONT Rôle : Souverain
1 QUOT "Une réplique."
1 EVEN
2 TYPE sacre
2 DATE 1315
2 QUOT "Vive le roi"
1 ASSO @I0005@
2 RELA Rival
2 FROM Rival
2 TO Ennemi
2 _LABL rivaux
2 NOTE Ils se détestent.
1 FAMS @F0001@

0 @I0002@ INDI
1 NAME Clémence de /Hongrie/
1 SEX F
1 FAMS @F0001@
1 FAMC @F0002@
1 FAMC @F0003@

0 @I0003@ INDI
1 NAME Béatrice /d’Hirson/
1 SEX F
1 FAMC @F0002@
1 FAMC @F0003@

0 @I0004@ INDI
1 NAME Charles /Martel/
1 SEX M
1 FAMS @F0002@

0 @I0005@ INDI
1 NAME Robert /d'Artois/
1 SEX M
1 ASSO @I0001@
2 RELA Ennemi

0 @I0006@ INDI
1 NAME Mahaut /d'Hirson/
1 FAMC @F0003@

0 @F0001@ FAM
1 HUSB @I0001@
1 WIFE @I0002@
1 QUOT "mariés"

0 @F0002@ FAM
1 HUSB @I0004@
1 CHIL @I0002@
2 NOTE fille
1 CHIL @I0003@

0 @F0003@ FAM
1 CHIL @I0002@
1 CHIL @I0003@
1 CHIL @I0006@

0 @P0001@ _PAIR
1 FROM @I0001@
1 TO @I0005@
1 LABL rivaux

0 TRLR
`;
const side = () => ({
  format: "xray-character-map-sidecar",
  people: { I0001: { name: "Louis Capet", aliases: ["Le Roi"], gender: "Masculin", age: "27" } },
  pair_labels: [{ a: "I0001", b: "I0005", label: "rivaux" }],
});
const changed = (before, after) => {
  const a = before.split("\n");
  const b = after.split("\n");
  return { removed: a.filter((l) => !b.includes(l)), added: b.filter((l) => !a.includes(l)) };
};
const roles = (doc, id) =>
  G.relations(doc, id).map((r) => `${r.role}:${r.otherId}`).sort();

test("text survives a round trip unchanged, with either line ending", () => {
  assert.equal(G.stringify(G.parse(FIXTURE)), FIXTURE);
  const crlf = FIXTURE.replace(/\n/g, "\r\n");
  assert.equal(G.stringify(G.parse(crlf)), crlf);
});

test("a field edit touches only its own lines", () => {
  const doc = G.parse(FIXTURE);
  G.patchPerson(doc, "@I0001@", { occupation: "Roi de France" });
  assert.deepEqual(changed(FIXTURE, G.stringify(doc)), { removed: ["1 OCCU Roi"], added: ["1 OCCU Roi de France"] });
});

test("aliases, birth and quotes are replaced without losing their neighbours", () => {
  const doc = G.parse(FIXTURE);
  G.patchPerson(doc, "@I0001@", {
    aliases: ["Le Hutin", "Le Roi"],
    birth: { date: "ABT 1289", place: "Paris" },
    quotes: ['Il a dit "oui"\nenfin'],
  });
  const out = G.stringify(doc);
  assert.match(out, /1 NAME Louis \/Capet\/\n2 NICK Le Hutin\n2 NICK Le Roi\n1 SEX M/);
  assert.match(out, /2 DATE ABT 1289\n2 PLAC Paris/);
  assert.match(out, /1 QUOT "Le voici\."\n2 TYPE Première mention/);
  assert.match(out, /1 QUOT "Il a dit 'oui' enfin"/);
  assert.match(out, /2 QUOT "Vive le roi"/);
  assert.doesNotMatch(out, /Une réplique/);
});

test("removing an only parent also removes the siblings that came through that parent", () => {
  const doc = G.parse(FIXTURE);
  assert.deepEqual(roles(doc, "@I0003@"), ["parent:@I0004@", "sibling:@I0002@", "sibling:@I0006@"]);
  assert.equal(G.applyRelation(doc, null, { action: "remove", me: "@I0003@", other: "@I0004@", role: "parent" }), "ok");
  assert.equal(G.applyRelation(doc, null, { action: "remove", me: "@I0003@", other: "@I0002@", role: "sibling" }), "ok");
  assert.deepEqual(roles(doc, "@I0003@"), ["sibling:@I0006@"]);
  assert.deepEqual(roles(doc, "@I0002@"), ["parent:@I0004@", "sibling:@I0006@", "spouse:@I0001@"]);
  assert.match(G.stringify(doc), /1 CHIL @I0002@\n2 NOTE fille/);
});

test("FAMS and FAMC always match the families", () => {
  const doc = G.parse(FIXTURE);
  G.applyRelation(doc, null, { action: "remove", me: "@I0003@", other: "@I0002@", role: "sibling" });
  G.applyRelation(doc, null, { action: "add", me: "@I0005@", other: "@I0001@", role: "parent" });
  G.applyRelation(doc, null, { action: "remove", me: "@I0001@", other: "@I0002@", role: "spouse" });
  doc.records.filter((r) => r.type === "INDI").forEach((r) => {
    const refs = (tag) => r.blocks.filter((b) => b[0].startsWith(`1 ${tag} `)).map((b) => b[0].split(" ")[2]).sort();
    const fams = (tags) => doc.records
      .filter((f) => f.type === "FAM" && f.blocks.some((b) => tags.some((t) => b[0] === `1 ${t} ${r.id}`)))
      .map((f) => f.id).sort();
    assert.deepEqual(refs("FAMS"), fams(["HUSB", "WIFE"]), r.id);
    assert.deepEqual(refs("FAMC"), fams(["CHIL"]), r.id);
  });
});

test("a sibling through a parent is reported as such, and cannot be removed directly", () => {
  const doc = G.parse(FIXTURE);
  G.applyRelation(doc, null, { action: "remove", me: "@I0002@", other: "@I0003@", role: "sibling" });
  const row = G.relations(doc, "@I0002@").find((r) => r.otherId === "@I0003@");
  assert.deepEqual([row.via, row.recorded], [["@I0004@"], false]);
  assert.equal(G.applyRelation(doc, null, { action: "remove", me: "@I0002@", other: "@I0003@", role: "sibling" }), "missing");
});

test("adding a sibling never merges two families", () => {
  const doc = G.parse(FIXTURE);
  G.applyRelation(doc, null, { action: "add", me: "@I0006@", other: "@I0005@", role: "sibling" });
  assert.deepEqual(roles(doc, "@I0005@").filter((r) => r.startsWith("sibling")), ["sibling:@I0006@"]);
});

test("impossible or repeated links are refused", () => {
  const doc = G.parse(FIXTURE);
  const add = (me, other, role) => G.applyRelation(doc, null, { action: "add", me, other, role });
  assert.equal(add("@I0002@", "@I0004@", "parent"), "exists");
  assert.equal(add("@I0004@", "@I0002@", "parent"), "cycle");
  assert.equal(add("@I0001@", "@I0001@", "sibling"), "cycle");
  assert.equal(add("@I0002@", "@I0001@", "spouse"), "exists");
  assert.equal(G.stringify(doc), FIXTURE);
});

test("a second parent joins the couple when the parents are married", () => {
  const doc = G.parse(FIXTURE);
  const add = (me, other) => G.applyRelation(doc, null, { action: "add", me, other, role: "parent" });
  assert.equal(add("@I0005@", "@I0001@"), "ok");
  assert.equal(add("@I0005@", "@I0002@"), "ok");
  const homes = doc.records.filter((r) => r.type === "FAM" && r.blocks.some((b) => b[0] === "1 CHIL @I0005@"));
  assert.deepEqual(homes.map((r) => r.id), ["@F0001@"]);
});

test("associations are edited on both people, with their stale pair label", () => {
  const doc = G.parse(FIXTURE);
  const s = side();
  const row = G.relations(doc, "@I0001@").find((r) => r.kind === "assoc");
  assert.deepEqual([row.myRole, row.theirRole, row.note], ["Rival", "Ennemi", "Ils se détestent."]);
  G.applyRelation(doc, s, { action: "remove", me: "@I0001@", other: "@I0005@", role: "other", rela: row.rela, otherRela: row.otherRela });
  assert.equal(G.relations(doc, "@I0005@").length, 0);
  assert.deepEqual(s.pair_labels, []);
  assert.doesNotMatch(G.stringify(doc), /_PAIR/);
  G.applyRelation(doc, s, { action: "add", me: "@I0001@", other: "@I0005@", role: "other", myRole: "Suzerain", theirRole: "Vassal" });
  const back = G.relations(doc, "@I0005@")[0];
  assert.deepEqual([back.myRole, back.theirRole], ["Vassal", "Suzerain"]);
});

test("deleting a person leaves no reference behind", () => {
  const doc = G.parse(FIXTURE);
  const s = side();
  G.deletePerson(doc, s, "@I0001@");
  assert.doesNotMatch(G.stringify(doc), /@I0001@/);
  assert.equal(s.people.I0001, undefined);
  assert.deepEqual(s.pair_labels, []);
});

test("sidecar edits keep the fields the companion does not know", () => {
  const s = side();
  G.patchSidecarPerson(s, "@I0001@", { sex: "F", aliases: ["X"], traits: { opinions: "o" }, occupation: "" });
  assert.deepEqual(s.people.I0001, {
    name: "Louis Capet", aliases: ["X"], gender: "Féminin", age: "27", opinions: "o", political_opinions: "o",
  });
});

test("a new person is a complete record placed among the others", () => {
  const doc = G.parse(FIXTURE);
  const id = G.nextId(doc, "I");
  G.addPerson(doc, id, "Guccio Baglioni");
  assert.equal(id, "@I0007@");
  assert.match(G.stringify(doc), /\n\n0 @I0007@ INDI\n1 NAME Guccio \/Baglioni\/\n\n0 @F0001@ FAM/);
});

test("a trait edit keeps the other traits and the lines the editor does not show", () => {
  const text = FIXTURE.replace("2 CONT Rôle : Souverain", "2 CONT Rôle : Souverain\n2 CONT Âge : 27");
  const doc = G.parse(text);
  G.patchPerson(doc, "@I0001@", { traits: { opinions: "Se méfie." } });
  assert.match(G.stringify(doc), /1 NOTE Un roi\.\n2 CONT Rôle : Souverain\n2 CONT Opinions : Se méfie\.\n2 CONT Âge : 27\n1 QUOT/);
  assert.equal(G.readNotes(["Un roi.", "Rôle : Souverain", "Âge : 27"]).role, "Souverain");
});

test("replaying the same edits changes nothing more", () => {
  const edits = [
    { kind: "person", person: "@I900001@", create: true, fields: { name: "Guccio Baglioni", sex: "M" } },
    { kind: "relation", action: "add", me: "@I900001@", other: "@I0001@", role: "other", myRole: "Messager", theirRole: "Roi" },
    { kind: "relation", action: "remove", me: "@I0003@", other: "@I0004@", role: "parent" },
    { kind: "person", person: "@I0002@", fields: { aliases: ["La Reine"], traits: { role: "Reine" } } },
    { kind: "delete", person: "@I0006@" },
  ];
  const doc = G.parse(FIXTURE);
  const s = side();
  assert.equal(G.applyEdits(doc, s, edits), true);
  const once = [G.stringify(doc), JSON.stringify(s)];
  const again = G.parse(once[0]);
  assert.equal(G.applyEdits(again, s, edits), true);
  assert.deepEqual([G.stringify(again), JSON.stringify(s)], once);
  assert.equal(G.applyEdits(doc, s, [{ kind: "person", person: "@I0099@", fields: {} }]), false);
});
