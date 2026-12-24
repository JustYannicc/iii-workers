// What a change replaces, read just before it, so that whoever asked can put it back. It is handed
// back in the answer and goes nowhere else.
import { textAt } from "atlassian";
import type { Given } from "atlassian";
import { Effect, Schema } from "effect";

import type { Site } from "./names/reads.ts";
import { service } from "./service.ts";

/** Those of `fields` that a thing has now: `read` asks Jira for it. */
export const kept =
  (
    read: (at: Site, given: Given) => ReturnType<Site["send"]>,
    fields: readonly string[]
  ) =>
  (given: Given, at: Site) =>
    read(at, given).pipe(
      service.as(Schema.Record(Schema.String, Schema.Json)),
      Effect.map((thing): Schema.JsonObject =>
        Object.fromEntries(
          fields.flatMap((field) => {
            const value = thing[field];
            return value === undefined ? [] : [[field, value]];
          })
        )
      )
    );

const NOT_FOUND = 404;

/** The whole answer, such as a filter's columns or a preference; null when none is set, a 404. */
export const whatItIs =
  (read: (at: Site, given: Given) => ReturnType<Site["send"]>) =>
  (given: Given, at: Site) =>
    read(at, given).pipe(
      service.as(Schema.Json),
      Effect.catchTag("ServiceRefused", (refused) =>
        refused.status === NOT_FOUND
          ? Effect.succeed(null)
          : Effect.fail(refused)
      )
    );

export const idOf = (given: Given, field = "id") => textAt(given, field);
