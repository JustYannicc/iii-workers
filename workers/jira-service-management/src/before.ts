// What a change replaces, read just before it, so that whoever asked can put it back. It is handed
// back in the answer and goes nowhere else.
import { listAt, textAt } from "atlassian";
import type { Given } from "atlassian";
import { Effect, Predicate, Schema } from "effect";

import type { Site } from "./names/reads.ts";
import { service } from "./service.ts";

const isRecord = (value: Schema.Json): value is Schema.JsonObject =>
  Predicate.isObject(value);

type Reading = (at: Site, given: Given) => ReturnType<Site["send"]>;

const picked = (thing: Schema.JsonObject, fields: readonly string[]) =>
  Object.fromEntries(
    fields.flatMap((field) => {
      const { [field]: value } = thing;
      return value === undefined ? [] : [[field, value]];
    })
  );
const Thing = Schema.Record(Schema.String, Schema.Json);

/** Those of `fields` that a thing has now: `read` asks Atlassian for it. */
export const kept =
  (read: Reading, fields: readonly string[]) => (given: Given, at: Site) =>
    read(at, given).pipe(
      service.as(Thing),
      Effect.map((thing) => picked(thing, fields))
    );

/**
 * Those of `fields` that one thing of a list has now: the list stands at `list` of the answer, or is
 * the answer, and `is` tells the one the call means. It fails when that is not among them.
 */
export const keptOf =
  (
    read: Reading,
    list: string | undefined,
    is: (thing: Schema.JsonObject, given: Given) => boolean,
    fields: readonly string[]
  ) =>
  (given: Given, at: Site) =>
    read(at, given).pipe(
      service.as(Schema.Json),
      Effect.flatMap((answer) =>
        Effect.succeed(
          (list === undefined
            ? listAt({ answer }, "answer")
            : listAt(answer, list)
          ).find((thing) => isRecord(thing) && is(thing, given))
        ).pipe(service.as(Thing))
      ),
      Effect.map((thing) => picked(thing, fields))
    );

export const idOf = (given: Given, field = "id") => textAt(given, field);
