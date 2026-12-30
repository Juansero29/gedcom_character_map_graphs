/**
 * Who is related to whom, and through whom.
 *
 * Steps: one for a parent, child or sibling, and for a husband or wife when marriages count.
 * Blood goes up to ancestors, across once to a sibling, then down. It never climbs again:
 * the other parent of one's child is not a relative.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.Kinship = factory();
})(typeof self !== "undefined" ? self : this, function () {
  const endId = (end) => (end && typeof end === "object" ? end.id : end);
  const edgeKey = (a, b) => (a < b ? `${a}::${b}` : `${b}::${a}`);

  /** Family links of a tree, by person. */
  function index(nodes, links) {
    const moves = new Map((nodes || []).map((node) => [node.id, []]));
    const pairs = new Map();
    (links || []).forEach((link) => {
      if (link.type !== "family") return;
      const a = endId(link.source);
      const b = endId(link.target);
      if (a === b || !moves.has(a) || !moves.has(b)) return;
      const key = edgeKey(a, b);
      if (!pairs.has(key)) pairs.set(key, []);
      pairs.get(key).push(link);
      if (link.relation === "Parent") {
        moves.get(a).push({ id: b, step: "child" });
        moves.get(b).push({ id: a, step: "parent" });
      } else if (link.relation === "Sibling" || link.relation === "Spouse") {
        const step = link.relation.toLowerCase();
        moves.get(a).push({ id: b, step });
        moves.get(b).push({ id: a, step });
      }
    });
    return { moves, pairs };
  }

  /** The way on after a step, or null when it would leave the blood line. */
  function nextPhase(phase, step, marriages) {
    if (marriages) return "any";
    if (step === "child") return "down";
    if (phase !== "up") return null;
    if (step === "parent") return "up";
    return step === "sibling" ? "down" : null;
  }

  /**
   * Everyone related to `ego`, with the shortest way to them. Between ways of the same
   * length, the one with the fewest people outside `cast` wins.
   * @returns {Map<string, {id, steps, outside, step, from}>} `from` is the previous one on the way
   */
  function reach(tree, ego, { marriages = false, cast = null } = {}) {
    const found = new Map();
    if (!tree.moves.has(ego)) return found;
    const start = { id: ego, phase: marriages ? "any" : "up", steps: 0, outside: 0, step: null, from: null };
    const seen = new Set([`${ego}|${start.phase}`]);
    let frontier = [start];
    while (frontier.length) {
      const next = new Map();
      frontier.forEach((here) => {
        const best = found.get(here.id);
        if (!best || (best.steps === here.steps && here.outside < best.outside)) found.set(here.id, here);
        tree.moves.get(here.id).forEach((move) => {
          const phase = nextPhase(here.phase, move.step, marriages);
          if (!phase) return;
          const key = `${move.id}|${phase}`;
          if (seen.has(key)) return;
          const outside = here.outside + (cast && !cast.has(move.id) ? 1 : 0);
          const rival = next.get(key);
          if (rival && rival.outside <= outside) return;
          next.set(key, { id: move.id, phase, steps: here.steps + 1, outside, step: move.step, from: here });
        });
      });
      next.forEach((_, key) => seen.add(key));
      frontier = [...next.values()];
    }
    return found;
  }

  function wayTo(entry) {
    const path = [];
    const steps = [];
    for (let here = entry; here; here = here.from) {
      path.unshift(here.id);
      if (here.step) steps.unshift(here.step);
    }
    return { path, steps };
  }

  /** How two people are related: by blood when they are, else through marriages, else null. */
  function between(tree, from, to) {
    if (from === to) return null;
    for (const marriages of [false, true]) {
      const entry = reach(tree, from, { marriages }).get(to);
      if (entry) return { ...wayTo(entry), blood: !marriages };
    }
    return null;
  }

  /**
   * The relatives of `ego` among `cast`, and what it takes to draw them.
   * @param {{mode: "upto"|"exact"|"all", depth: number, marriages: boolean, cast: Set<string>}} options
   * @returns {{relatives: Set, ids: Set, bridges: Set, edges: Set}} `bridges` are people outside
   *   the cast who link two of its members; `edges` are the pairs to join (see edgeKey)
   */
  function select(tree, ego, { mode = "upto", depth = 1, marriages = false, cast }) {
    const relatives = new Set();
    const ids = new Set([ego]);
    const edges = new Set();
    reach(tree, ego, { marriages, cast }).forEach((entry) => {
      if (!entry.steps || !cast.has(entry.id)) return;
      if (mode === "exact" ? entry.steps !== depth : mode === "upto" && entry.steps > depth) return;
      relatives.add(entry.id);
      const { path } = wayTo(entry);
      path.forEach((id, i) => {
        ids.add(id);
        if (i) edges.add(edgeKey(path[i - 1], id));
      });
    });
    if (mode !== "exact") {
      // An uncle is reached through the father; show that he is the grandfather's son too
      tree.pairs.forEach((links, key) => {
        const [a, b] = key.split("::");
        if (!ids.has(a) || !ids.has(b)) return;
        if (links.some((l) => l.relation === "Parent" || (marriages && l.relation === "Spouse"))) edges.add(key);
      });
    }
    return { relatives, ids, edges, bridges: new Set([...ids].filter((id) => !cast.has(id))) };
  }

  /** The longest way between two relatives of the tree. */
  function longest(tree, marriages = false) {
    let max = 0;
    tree.moves.forEach((moves, id) => {
      if (moves.length) reach(tree, id, { marriages }).forEach((entry) => (max = Math.max(max, entry.steps)));
    });
    return max;
  }

  return { index, reach, between, select, longest, edgeKey };
});
