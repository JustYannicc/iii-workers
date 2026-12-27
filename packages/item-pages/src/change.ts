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

export const ChangeArgs = Schema.Struct({
  kinds: optional(Schema.Array(Kind), "Only pull requests, or only issues."),
  places: optional(
    Schema.Array(Place),
    "Only these projects. Where many are observed, each may be looked at less often. Without them what concerns the connected accounts."
  ),
});
export type ChangeArgs = typeof ChangeArgs.Type;

const isSame = (a: typeof Place.Type, b: typeof Place.Type) =>
  a.host.toLowerCase() === b.host.toLowerCase() &&
  a.scope.toLowerCase() === b.scope.toLowerCase();

/** One that does not say where or what it is about may be about anything. */
export const wants = (
  { kinds, places }: ChangeArgs,
  event: Pick<ItemsChanged, "items" | "places">
) =>
  (places === undefined ||
    event.places.length === 0 ||
    event.places.some((there) => places.some((one) => isSame(one, there)))) &&
  (kinds === undefined ||
    event.items.length === 0 ||
    event.items.some((id) => kinds.some((kind) => id.startsWith(`${kind}:`))));
