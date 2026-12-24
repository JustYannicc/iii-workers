// What a call leaves out goes back as it is where Atlassian does not say that it stays: the rest of
// an escalation, a rotation, an Assets object, its type, its schema and its statuses. `now` is what
// `before` read once the person approved. Undefined when it lacks what Atlassian always says, or the
// failure that says what cannot go back; then nothing is changed.
import {
  bodyOver,
  laidOver,
  listAt,
  NotWhatWasApproved,
  textAt,
  valueAt,
} from "atlassian";
import type { Given } from "atlassian";
import type { Schema } from "effect";

import { isOnTheHalfHour } from "./shows/when.ts";

/** The call over what is there, once the answer holds `fields`: those Atlassian always says. */
const over = (
  given: Given,
  now: Schema.Json,
  fields: readonly string[],
  more: Schema.JsonObject = {}
) =>
  fields.some((field) => (valueAt(now, field) ?? null) === null)
    ? undefined
    : bodyOver(given, laidOver(now, more));

export const sameEscalation = (given: Given, now: Schema.Json) =>
  over(given, now, ["name", "rules"]);

/**
 * A rotation. Atlassian moves a date that is sent to the nearest half hour, and with it whose turn
 * it is: one that is off it now does not go back unsaid, and the call has to give it.
 */
export const sameRotation = (given: Given, now: Schema.Json) => {
  const moved = ["startDate", "endDate"].find((field) => {
    const date = textAt(now, field);
    return (
      valueAt(given, "body", field) === undefined &&
      date !== undefined &&
      !isOnTheHalfHour(date)
    );
  });
  return moved === undefined
    ? over(given, now, ["name", "participants", "startDate", "type"])
    : new NotWhatWasApproved({
        instead: `give body.${moved}, on the hour or the half hour`,
        reason: "rest_unreadable",
        what: `the ${moved} of the rotation`,
      });
};

/**
 * What a schema, an object type or a status is shown by: another name than its own stays; where
 * both are the same the new name is shown too.
 */
const shown = (given: Given, now: Schema.Json) => {
  const name = textAt(now, "name");
  return textAt(now, "displayName") === name
    ? { displayName: textAt(given, "body", "name") ?? name ?? null }
    : {};
};
export const sameSchema = (given: Given, now: Schema.Json) =>
  over(given, now, ["name", "objectSchemaKey"], shown(given, now));
export const sameStatus = (given: Given, now: Schema.Json) =>
  over(given, now, ["name", "category"], shown(given, now));
/** An object type's icon is answered whole and taken by its id. */
export const sameType = (given: Given, now: Schema.Json) => {
  const iconId = textAt(now, "icon", "id") ?? null;
  return iconId === null && valueAt(given, "body", "iconId") === undefined
    ? undefined
    : over(
        given,
        laidOver(now, { icon: null, iconId }),
        ["name", "abstractObjectType", "inherited"],
        shown(given, now)
      );
};

/**
 * An object keeps the attributes a call does not name, each with all of its values. One whose
 * values cannot be sent back stops the change, by its id: what it is called or holds is not said.
 */
export const sameObject = (given: Given, now: Schema.Json) => {
  const unsettable = listAt(now, "attributes").find(
    (each) => valueAt(each, "objectAttributeValues") === null
  );
  if (unsettable !== undefined) {
    return new NotWhatWasApproved({
      instead: "change the object in Assets itself",
      reason: "rest_unreadable",
      what: `attribute ${textAt(unsettable, "objectTypeAttributeId") ?? ""} of the object`,
    });
  }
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
