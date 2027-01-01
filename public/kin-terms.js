/**
 * The word for how two people are related, worked out from the way between them in the family tree.
 *
 * Only marriages, parents and siblings are recorded; everything else follows from them. Relations
 * that share a word in one language are kept apart here (in French "belle-mère" is both the mother
 * of one's wife and the new wife of one's father), so each language can name them as it does.
 *
 * Steps go from the first person to the second: "child" means the first is a parent of the next
 * one, "parent" that they are their child, then "sibling", "half" (half-sibling) and "spouse".
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.KinTerms = factory();
})(typeof self !== "undefined" ? self : this, function () {
  // [man, woman, not known]
  const WORDS = {
    en: {
      spouse: ["husband", "wife", "spouse"],
      parent: ["father", "mother", "parent"],
      child: ["son", "daughter", "child"],
      sibling: ["brother", "sister", "sibling"],
      half: ["half-brother", "half-sister", "half-sibling"],
      stepSibling: ["stepbrother", "stepsister", "stepsibling"],
      stepParent: ["stepfather", "stepmother", "step-parent"],
      stepChild: ["stepson", "stepdaughter", "stepchild"],
      parentInLaw: ["father-in-law", "mother-in-law", "parent-in-law"],
      childInLaw: ["son-in-law", "daughter-in-law", "child-in-law"],
      siblingInLaw: ["brother-in-law", "sister-in-law", "sibling-in-law"],
      uncle: ["uncle", "aunt", "uncle/aunt"],
      nephew: ["nephew", "niece", "nephew/niece"],
      cousin: ["cousin", "cousin", "cousin"],
      distantCousin: ["distant cousin", "distant cousin", "distant cousin"],
      distant: ["distant relative by marriage", "distant relative by marriage", "distant relative by marriage"],
    },
    fr: {
      spouse: ["époux", "épouse", "époux/épouse"],
      parent: ["père", "mère", "parent"],
      child: ["fils", "fille", "enfant"],
      sibling: ["frère", "sœur", "frère/sœur"],
      half: ["demi-frère", "demi-sœur", "demi-frère/demi-sœur"],
      stepSibling: ["quasi-frère", "quasi-sœur", "quasi-frère/quasi-sœur"],
      stepParent: ["beau-père", "belle-mère", "beau-parent"],
      stepChild: ["beau-fils", "belle-fille", "beau-fils/belle-fille"],
      parentInLaw: ["beau-père", "belle-mère", "beau-parent"],
      childInLaw: ["gendre", "belle-fille", "gendre/belle-fille"],
      siblingInLaw: ["beau-frère", "belle-sœur", "beau-frère/belle-sœur"],
      uncle: ["oncle", "tante", "oncle/tante"],
      nephew: ["neveu", "nièce", "neveu/nièce"],
      cousin: ["cousin", "cousine", "cousin(e)"],
      distantCousin: ["cousin éloigné", "cousine éloignée", "cousin(e) éloigné(e)"],
      distant: ["parent éloigné par alliance", "parente éloignée par alliance", "parent(e) éloigné(e) par alliance"],
    },
    es: {
      spouse: ["esposo", "esposa", "cónyuge"],
      parent: ["padre", "madre", "progenitor/a"],
      child: ["hijo", "hija", "hijo/a"],
      sibling: ["hermano", "hermana", "hermano/a"],
      half: ["medio hermano", "media hermana", "medio/a hermano/a"],
      stepSibling: ["hermanastro", "hermanastra", "hermanastro/a"],
      stepParent: ["padrastro", "madrastra", "padrastro/madrastra"],
      stepChild: ["hijastro", "hijastra", "hijastro/a"],
      parentInLaw: ["suegro", "suegra", "suegro/a"],
      childInLaw: ["yerno", "nuera", "yerno/nuera"],
      siblingInLaw: ["cuñado", "cuñada", "cuñado/a"],
      uncle: ["tío", "tía", "tío/a"],
      nephew: ["sobrino", "sobrina", "sobrino/a"],
      cousin: ["primo", "prima", "primo/a"],
      distantCousin: ["primo lejano", "prima lejana", "primo/a lejano/a"],
      distant: ["pariente lejano político", "pariente lejana política", "pariente lejano/a político/a"],
    },
  };
  const BY_MARRIAGE = { en: " by marriage", fr: " par alliance", es: " por matrimonio" };

  const pick = (words, sex) => words[sex === "M" ? 0 : sex === "F" ? 1 : 2];
  const both = (sex, man, woman, join = "/") => (sex === "M" ? man : sex === "F" ? woman : `${man}${join}${woman}`);
  const langOf = (lang) => (WORDS[lang] ? lang : "en");

  /** Words for relations that go further back: n is 1 for the closest one. */
  const FURTHER = {
    ancestor: {
      en: (n, sex) => "great-".repeat(n - 2) + (sex ? both(sex, "grandfather", "grandmother") : "grandparent"),
      fr: (n, sex) => "arrière-".repeat(n - 2) + (sex ? both(sex, "grand-père", "grand-mère") : "grand-parent"),
      es: (n, sex) => {
        const word = ["abuel", "bisabuel", "tatarabuel"][n - 2];
        return word ? (sex ? both(sex, `${word}o`, `${word}a`) : `${word}o/a`) : both(sex, "antepasado", "antepasada");
      },
    },
    descendant: {
      en: (n, sex) => "great-".repeat(n - 2) + (sex ? both(sex, "grandson", "granddaughter") : "grandchild"),
      fr: (n, sex) => "arrière-".repeat(n - 2) + (sex ? both(sex, "petit-fils", "petite-fille") : "petit-enfant"),
      es: (n, sex) => {
        const word = ["niet", "bisniet", "tataraniet"][n - 2];
        return word ? (sex ? both(sex, `${word}o`, `${word}a`) : `${word}o/a`) : "descendiente";
      },
    },
    uncle: {
      en: (n, sex) => both(sex, `${"great-".repeat(n - 1)}uncle`, `${"great-".repeat(n - 1)}aunt`),
      fr: (n, sex) => both(sex, `${"arrière-".repeat(n - 2)}grand-oncle`, `${"arrière-".repeat(n - 2)}grand-tante`),
      es: (n, sex) => {
        const word = ["abuel", "bisabuel", "tatarabuel"][n - 2] || "tatarabuel";
        return both(sex, `tío ${word}o`, `tía ${word}a`);
      },
    },
    nephew: {
      en: (n, sex) => both(sex, `${"great-".repeat(n - 1)}nephew`, `${"great-".repeat(n - 1)}niece`),
      fr: (n, sex) => both(sex, `${"arrière-".repeat(n - 2)}petit-neveu`, `${"arrière-".repeat(n - 2)}petite-nièce`),
      es: (n, sex) => {
        const word = ["niet", "bisniet", "tataraniet"][n - 2] || "tataraniet";
        return both(sex, `sobrino ${word}o`, `sobrina ${word}a`);
      },
    },
  };

  function wordFor(term, sex, lang) {
    const { kind, n = 1 } = term;
    let text;
    if (kind === "ancestor" || kind === "descendant") {
      text = n === 1 ? pick(WORDS[lang][kind === "ancestor" ? "parent" : "child"], sex) : FURTHER[kind][lang](n, sex);
    } else if (n > 1) text = FURTHER[kind][lang](n, sex);
    else text = pick(WORDS[lang][kind], sex);
    return term.married ? text + BY_MARRIAGE[lang] : text;
  }

  /** Relation by blood of a way without any marriage. */
  function blood(steps) {
    let up = 0;
    let down = 0;
    let half = false;
    for (const step of steps) {
      if (step === "parent" && !down) up += 1;
      else if (step === "child") down += 1;
      else if ((step === "sibling" || step === "half") && !down) {
        up += 1;
        down += 1;
        half = step === "half";
      } else return null;
    }
    if (!up) return { kind: "ancestor", n: down };
    if (!down) return { kind: "descendant", n: up };
    if (up === 1 && down === 1) return { kind: half ? "half" : "sibling" };
    if (up === 1) return { kind: "uncle", n: down - 1 };
    if (down === 1) return { kind: "nephew", n: up - 1 };
    return { kind: up === 2 && down === 2 ? "cousin" : "distantCousin" };
  }

  /**
   * Whether the tree leaves a doubt: the wife of someone's father may be the mother, when no
   * mother is recorded. She is then "the wife of the father", neither mother nor stepmother.
   */
  function doubtful(path, steps, parentCount) {
    return steps.some((step, i) => {
      if (step !== "spouse") return false;
      if (steps[i + 1] === "child" && parentCount(path[i + 2]) < 2) return true;
      return steps[i - 1] === "parent" && parentCount(path[i - 1]) < 2;
    });
  }

  /** One word for the whole way, or null. */
  function single(path, steps, parentCount) {
    if (!steps.length) return null;
    if (!steps.includes("spouse")) return blood(steps);
    const plain = steps.map((step) => (step === "half" ? "sibling" : step)).join(".");
    if (plain === "spouse") return { kind: "spouse" };
    if (doubtful(path, steps, parentCount)) return null;
    const known = {
      "child.spouse": "parentInLaw",
      "spouse.parent": "childInLaw",
      "sibling.spouse": "siblingInLaw",
      "spouse.sibling": "siblingInLaw",
      "spouse.sibling.spouse": "siblingInLaw",
      "spouse.child": "stepParent",
      "parent.spouse": "stepChild",
      "parent.spouse.child": "stepSibling",
    }[plain];
    if (known) return { kind: known };
    // The husband of an aunt, the nephew of a wife: the word of the blood relation, by marriage
    const first = steps[0] === "spouse";
    if (first === (steps[steps.length - 1] === "spouse")) return null;
    const rest = first ? steps.slice(1) : steps.slice(0, -1);
    const base = rest.includes("spouse") ? null : blood(rest);
    if (!base || base.kind === "sibling" || base.kind === "half") return null;
    if ((base.kind === "ancestor" || base.kind === "descendant") && base.n < 2) return null;
    return { ...base, married: true };
  }

  const MAX_PARTS = 3;

  /** The way cut into as few words as possible: "brother of the wife of the cousin". */
  function parts(path, steps, parentCount) {
    const best = [[]];
    for (let end = 1; end <= steps.length; end += 1) {
      for (let start = 0; start < end; start += 1) {
        if (!best[start] || (best[end] && best[end].length <= best[start].length + 1)) continue;
        const term = single(path.slice(start, end + 1), steps.slice(start, end), parentCount);
        if (term && (!term.married || (start === 0 && end === steps.length))) best[end] = [...best[start], { term, id: path[start] }];
      }
    }
    return best[steps.length] || null;
  }

  function ofThe(word, sex, lang) {
    if (lang === "en") return ` of the ${word}`;
    if (lang === "es") return sex === "F" ? ` de la ${word}` : ` del ${word}`;
    if (/^[aeiouéèêàâîôûœ]/i.test(word)) return ` de l’${word}`;
    return sex === "F" ? ` de la ${word}` : ` du ${word}`;
  }

  /**
   * What the first person of `path` is to the last one.
   * @param {{path: string[], steps: string[]}} way
   * @param {{sexOf: (id) => "M"|"F"|null, parentCount: (id) => number, lang: string}} about
   * @returns {{text: string, kind: string, n?: number, married?: boolean}} `kind` is "compound"
   *   when it takes several words, "distant" when it would take too many
   */
  function describe({ path, steps }, { sexOf, parentCount, lang }) {
    const code = langOf(lang);
    const words = parts(path, steps, parentCount);
    if (!words || !words.length || words.length > MAX_PARTS) {
      return { kind: "distant", text: pick(WORDS[code].distant, sexOf(path[0])) };
    }
    const text = words
      .map(({ term, id }, i) => {
        const word = wordFor(term, sexOf(id), code);
        return i ? ofThe(word, sexOf(id), code) : word;
      })
      .join("");
    return words.length === 1 ? { ...words[0].term, text } : { kind: "compound", text };
  }

  const fold = (text) =>
    String(text || "").normalize("NFD").replace(/\p{M}/gu, "").replace(/œ/g, "oe").toLowerCase().replace(/[^a-z]+/g, " ").trim();
  const kindsByWord = new Map();
  Object.keys(WORDS).forEach((lang) => {
    const add = (kind, word) => {
      const key = fold(word);
      if (!kindsByWord.has(key)) kindsByWord.set(key, new Set());
      kindsByWord.get(key).add(kind);
    };
    Object.entries(WORDS[lang]).forEach(([kind, words]) => words.forEach((word) => add(kind, word)));
    Object.entries(FURTHER).forEach(([kind, words]) => [2, 3].forEach((n) => ["M", "F", null].forEach((sex) => add(kind, words[lang](n, sex)))));
  });
  const FAMILY = { parent: "ancestor", child: "descendant", distantCousin: "cousin", half: "sibling" };
  const family = (kind) => FAMILY[kind] || kind;

  /** Whether a word written by hand or by the AI ("Uncle", "Belle-sœur") says the same as `term`. */
  function says(word, term) {
    const kinds = kindsByWord.get(fold(word));
    return Boolean(kinds && term) && [...kinds].some((kind) => family(kind) === family(term.kind));
  }

  /** Whether a word names a family tie, in any of the languages of the page. */
  const isKinWord = (word) => kindsByWord.has(fold(word));

  /** The plain word for one step, as in "brother of". */
  function step(name, sex, lang) {
    const kind = { child: "parent", parent: "child" }[name] || name;
    return pick(WORDS[langOf(lang)][kind] || WORDS[langOf(lang)].distant, sex);
  }

  return { describe, says, step, isKinWord };
});
