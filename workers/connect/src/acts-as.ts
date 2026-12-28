// How a declared entry says who its worker acts as with the copies connect hands it (acts_as): a
// function of that worker, and a path to the ids in its answer. An account's name at the worker may
// be another than connect's, so only ids are ever compared.
import { Option } from "effect";

import { isList, isNumber, isObject, isText } from "./json-pointer.ts";
import type { Json } from "./json-pointer.ts";

/** One element for each of a list. */
const EACH = "*";
const PATH = /^(?:\*|[A-Za-z0-9_-]+)(?:\.(?:\*|[A-Za-z0-9_-]+))*$/u;
const FUNCTION = /^[A-Za-z0-9_-]+(?:::[A-Za-z0-9_-]+)+$/u;

export const isPeoplePath = (people: string): boolean => PATH.test(people);

/** Whether a function is one of this worker's own, by its id. */
export const isOwnFunction = (owner: string, id: string): boolean =>
  id.startsWith(`${owner}::`) && FUNCTION.test(id);

/** What is one step further from `place`; none where nothing of that kind is there to go into. */
const stepFrom = (
  place: Json,
  step: string
): Option.Option<readonly Json[]> => {
  if (step === EACH) {
    return isList(place) ? Option.some(place) : Option.none();
  }
  if (isList(place) || !isObject(place)) {
    return Option.none();
  }
  const inner = Object.hasOwn(place, step) ? place[step] : undefined;
  return Option.some(inner === undefined ? [] : [inner]);
};

/**
 * The ids at a path in a worker's answer, or none when the answer has no such place, which says
 * nothing of anybody. Past a list an element may lack the rest of the path: it acts as nobody, as a
 * workspace whose token does not work. So an answer can say that the worker acts as no one at all.
 */
export const peopleAt = (
  answer: Json,
  people: string
): Option.Option<ReadonlySet<string>> => {
  let places: readonly Json[] = [answer];
  let listed = false;
  for (const step of people.split(".")) {
    const next: Json[] = [];
    for (const place of places) {
      const further = stepFrom(place, step);
      if (Option.isNone(further)) {
        return Option.none();
      }
      next.push(...further.value.filter((inner) => inner !== null));
    }
    listed ||= step === EACH;
    if (next.length === 0 && !listed) {
      return Option.none();
    }
    places = next;
  }
  return places.every((place) => isText(place) || isNumber(place))
    ? Option.some(new Set(places.map(String)))
    : Option.none();
};
