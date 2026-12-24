// What a call leaves out goes back as it is where Atlassian does not say that it stays: the rest of
// an escalation, a rotation, an Assets object, its type, its schema and its statuses. `now` is what
// `before` read once the person approved. Undefined when it does not tell, and nothing is changed.
import { bodyOver, laidOver, listAt, textAt, valueAt } from "atlassian";
import type { Given } from "atlassian";
import type { Schema } from "effect";

const NO_NAME = "";
const nameOf = (now: Schema.Json) => textAt(now, "name") ?? NO_NAME;

/** An escalation or a rotation, whose answer has the fields a change takes. */
export const sameTurns = (given: Given, now: Schema.Json) =>
  nameOf(now) === NO_NAME ? undefined : bodyOver(given, now);

/**
 * A schema, an object type or a status. One shown by another name than its own keeps that; where
 * both are the same the shown one is left out, or a new name would show nowhere.
 */
export const sameSetup = (given: Given, now: Schema.Json) => {
  const name = nameOf(now);
  return name === NO_NAME
    ? undefined
    : bodyOver(
        given,
        textAt(now, "displayName") === name
          ? laidOver(now, { displayName: null })
          : now
      );
};
/** The same of an object type, whose icon is answered whole and taken by its id. */
export const sameType = (given: Given, now: Schema.Json) => {
  const iconId = textAt(now, "icon", "id") ?? null;
  return iconId === null && valueAt(given, "body", "iconId") === undefined
    ? undefined
    : sameSetup(given, laidOver(now, { icon: null, iconId }));
};

/** An object keeps the attributes a call does not name, each with all of its values. */
export const sameObject = (given: Given, now: Schema.Json) => {
  const named = listAt(given, "body", "attributes");
  const ids = new Set(
    named.map((each) => textAt(each, "objectTypeAttributeId"))
  );
  const rest = listAt(now, "attributes").filter(
    (each) =>
      !ids.has(textAt(each, "objectTypeAttributeId")) &&
      listAt(each, "objectAttributeValues").length > 0
  );
  return laidOver(given, {
    body: laidOver(valueAt(given, "body"), { attributes: [...named, ...rest] }),
  });
};
