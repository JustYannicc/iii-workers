/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a page hears when items changed, and may ask for: `<worker>::items::on-change`. Ids and places only.
import { Schema } from "effect";

import { Kind, optional } from "./format.ts";

const Place = Schema.Struct({
  host: Schema.String,
  scope: Schema.String.annotate({
    description: "The project, as an item's scope has it.",
  }),
});

export const ItemsChanged = Schema.Struct({
  at: Schema.String.annotate({
    description: "When it was known (RFC 3339, UTC).",
  }),
  by: Schema.Literals(["worker", "service"]).annotate({
    description:
      "worker: a change made through this worker, or one it asked for of which the service did not say whether it was made. service: one seen there.",
  }),
  event_id: Schema.String.annotate({
    description: "The same when it is delivered again.",
  }),
  items: Schema.Array(Schema.String).annotate({
    description:
      "The id of each, as the worker's items::list gives it. Empty when it is not known which of a project.",
  }),
  places: Schema.Array(Place).annotate({
    description: "Where they are. Empty when that is not known.",
  }),
});
export type ItemsChanged = typeof ItemsChanged.Type;

/** The most ids one observer may name: as many as it may name places in a list. */
const MOST_IDS = 50;

/**
 * What an observer may ask for. `id` is how the worker's own ids look, without flags: the engine holds an
 * observer to it, and refuses one that names something else.
 */
export const changeArgs = (id: RegExp) =>
  Schema.Struct({
    ids: optional(
      Schema.Array(Schema.String.check(Schema.isPattern(id))).check(
        Schema.isMaxLength(MOST_IDS)
      ),
      "The items somebody has open, by their id. The worker reads each again when its answer is due and tells when it changed, so nobody else has to ask on a timer. An observer that gives ids alone hears of those only; with places or kinds too, of both."
    ),
    kinds: optional(Schema.Array(Kind), "Only pull requests, or only issues."),
    places: optional(
      Schema.Array(Place),
      "Only these projects. Where many are observed, each may be looked at less often. Without them, and without ids, what concerns the connected accounts."
    ),
  });
export type ChangeArgs = ReturnType<typeof changeArgs>["Type"];

const isSame = (a: typeof Place.Type, b: typeof Place.Type) =>
  a.host.toLowerCase() === b.host.toLowerCase() &&
  a.scope.toLowerCase() === b.scope.toLowerCase();

/** Whether it asks for lists: one that names items and nothing else does not. */
export const asksLists = ({ ids, kinds, places }: ChangeArgs) =>
  ids === undefined || kinds !== undefined || places !== undefined;

const ID = /^[^:]+:(?<host>[^/]+)\/(?<scope>[^#]+)#/u;
/** Where an item is, by its id. */
export const placeIn = (id: string): typeof Place.Type | undefined => {
  const { host, scope } = ID.exec(id)?.groups ?? {};
  return host === undefined || scope === undefined
    ? undefined
    : { host, scope };
};

type About = Pick<ItemsChanged, "items" | "places">;

/** Whether an event may be about one item. One that does not say which may be about any in its places. */
export const isAbout = (id: string, { items, places }: About) => {
  if (items.length > 0) {
    return items.some((one) => one.toLowerCase() === id.toLowerCase());
  }
  const there = placeIn(id);
  return (
    places.length === 0 ||
    there === undefined ||
    places.some((one) => isSame(one, there))
  );
};

const isInLists = ({ kinds, places }: ChangeArgs, event: About) =>
  (places === undefined ||
    event.places.length === 0 ||
    event.places.some((there) => places.some((one) => isSame(one, there)))) &&
  (kinds === undefined ||
    event.items.length === 0 ||
    event.items.some((id) => kinds.some((kind) => id.startsWith(`${kind}:`))));

/** One that does not say where or what it is about may be about anything. */
export const wants = (args: ChangeArgs, event: About) =>
  (asksLists(args) && isInLists(args, event)) ||
  (args.ids ?? []).some((id) => isAbout(id, event));
