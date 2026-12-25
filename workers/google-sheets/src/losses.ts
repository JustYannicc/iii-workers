// What something of Google's loses when a new form is put in its place, by the names of its fields.
import { Schema } from "effect";

import { isColor, twinOf } from "./contracts/twins.ts";
import { isThing } from "./google-things.ts";

type Json = typeof Schema.Json.Type;
const isList = Schema.is(Schema.Array(Schema.Json));

/** One value to a person, whose zeros and open ends Google leaves out. */
const isOneValue = (name: string | undefined) =>
  name !== undefined &&
  (["range", "sortSpecs", "sourceRange"].includes(name) || isColor(name));

const isEmpty = (value: Json) =>
  isList(value)
    ? value.length === 0
    : isThing(value) && Object.keys(value).length === 0;

/** Whether a list still has all it had: as many things, and every text or number it held. */
const isKept = (was: readonly Json[], given: readonly Json[]) =>
  given.length >= was.length &&
  was.every((each) => isThing(each) || isList(each) || given.includes(each));

/** The fields, by their path, that `was` has and `given` leaves out; a list that loses something is one. */
export const lostFrom = (
  was: Json,
  given: Json | undefined,
  path: readonly string[] = []
): readonly string[] => {
  if (isEmpty(was)) {
    return [];
  }
  const lost = [path.join(".")];
  if (given === undefined || given === null) {
    return lost;
  }
  if (isList(was)) {
    return isList(given) && isKept(was, given)
      ? was.flatMap((each, at) => lostFrom(each, given[at], path))
      : lost;
  }
  if (!isThing(was) || isOneValue(path.at(-1))) {
    return [];
  }
  return isThing(given)
    ? Object.entries(was).flatMap(([name, held]) => {
        const twin = isColor(name) ? twinOf(name) : undefined;
        return given[name] === undefined &&
          twin !== undefined &&
          given[twin] !== undefined
          ? []
          : lostFrom(held, given[name], [...path, name]);
      })
    : lost;
};
