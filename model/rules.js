"use strict";

// What kinds of links exist and what each allows. The rules are data, in model_rules.json: a copy of
// the file of the plugin (a test compares them).

const data = require("./model_rules.json");

const fixedFields = new Set(data.fixed_fields);
const sourceRank = new Map(data.sources.map((source, rank) => [source, rank]));

/**
 * For what a reader types. A row received from another device is never refused: the devices would
 * then hold different rows.
 * @param {{kind: string, from_id: string, to_id: string, nature?: string, degree?: string, replaces?: string}} link
 * @param {{kindOf: (id) => string|null, links: (kind) => object[]}} view
 * @returns {string|null} why it is refused, as a code; null when it is allowed
 */
function refusal(link, view) {
  const rule = Object.hasOwn(data.links, link.kind) ? data.links[link.kind] : null;
  if (!rule) return "unknown_link";
  if (link.from_id === link.to_id) return "to_itself";
  const { nature } = link;
  if (nature && rule.natures && !rule.natures.includes(nature)) return "unknown_nature";
  const missing = (rule.needs || []).find((column) => !link[column]);
  if (missing) return `missing_${missing}`;
  const from = view.kindOf(link.from_id);
  const to = view.kindOf(link.to_id);
  if (!from || !to) return "unknown_entity";
  if ((rule.from && !rule.from.includes(from)) || (rule.to && !rule.to.includes(to))) return "wrong_kind";
  if (rule.same_kind && nature !== "not" && from !== to) return "different_kinds";

  const most = nature && rule.most?.[nature];
  const noCircle = Boolean(nature && rule.no_circle?.includes(nature));
  if (!most && !noCircle) return null;
  const above = new Map();
  for (const other of view.links(link.kind)) {
    if (other.nature !== nature || other.id === link.replaces) continue;
    if (other.from_id === link.from_id && other.to_id === link.to_id) return "already_there";
    if (!above.has(other.from_id)) above.set(other.from_id, []);
    above.get(other.from_id).push(other.to_id);
  }
  if (most && (above.get(link.from_id) || []).length >= most) return "too_many";
  if (noCircle) {
    const seen = new Set();
    const waiting = [link.to_id];
    while (waiting.length) {
      const id = waiting.pop();
      if (id === link.from_id) return "circle";
      if (seen.has(id)) continue;
      seen.add(id);
      waiting.push(...(above.get(id) || []));
    }
  }
  return null;
}

module.exports = { data, fixedFields, sourceRank, refusal };
