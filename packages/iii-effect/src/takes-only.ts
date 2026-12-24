// What a function takes, held to what its caller sent. A struct drops a field it does not know in
// silence, and something else happens than the caller was told: here such a call is refused, by the
// field's path.
import * as Schema from "effect/Schema";

import { REFUSES_UNTAKEN, written } from "./taking-schema.ts";
import type { Path } from "./taking-schema.ts";
import { taking } from "./taking.ts";

/** A name a field could have, or a place in a list. */
const NAME = /^(?:[A-Za-z_]\w{0,39}|\[\d+\])$/u;

/** The same for a failure, which is kept in traces: any other name could be a person's words. */
const withoutWords = (path: Path) =>
  written(path.map((name) => (NAME.test(name) ? name : "…")));

/** Most fields a failure names. */
const MOST_NAMED = 5;

/**
 * The input of a function that refuses a field it does not take, at any depth, by its path
 * (`guests[1].role`). A struct alone drops it in silence, and the call would do something else than
 * its caller was told; a struct without fields takes none. A part whose fields are the service's own
 * is open: `Schema.Json`, or a record. Throws where a schema leaves open which fields a call may have.
 */
export const takesOnly = <I>(struct: Schema.Codec<I, unknown>) => {
  const { codec, sent, untaken } = taking(struct);
  return sent((call) => {
    const named = untaken(call).slice(0, MOST_NAMED).map(withoutWords);
    return named.length === 0 || `it takes no field ${named.join(", ")}`;
  }).pipe(Schema.decodeTo(codec, REFUSES_UNTAKEN));
};
