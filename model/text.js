"use strict";

// Texts are compared here exactly as the plugin does, so that both programs answer the same.

/** By UTF-8 bytes. "<" compares UTF-16 units, which differ outside the common letters. */
function compareText(a, b) {
  if (a === b) return 0;
  return Buffer.compare(Buffer.from(String(a)), Buffer.from(String(b)));
}

/**
 * A name in the form used to compare it: small letters, no blank at its ends.
 * Not trim(): it also drops the no-break space, which the plugin keeps. Letter by letter: on a
 * whole word toLowerCase() writes the last sigma differently.
 */
function fold(text) {
  const bare = String(text ?? "").replace(/^[ \t\n\v\f\r]+|[ \t\n\v\f\r]+$/g, "");
  return Array.from(bare, (letter) => (letter === "İ" ? "i" : letter.toLowerCase())).join("");
}

module.exports = { compareText, fold };
