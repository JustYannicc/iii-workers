// What a change replaces, read just before it, so that whoever asked can put it back. It is handed
// back in the answer and goes nowhere else.
import { listAt, textAt, valueAt } from "atlassian";
import type { Given } from "atlassian";
import { Effect, Predicate, Schema } from "effect";

import type { Site } from "./names/reads.ts";
import { service } from "./service.ts";
import { AGILE, API } from "./site.ts";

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

/** Those of `fields` that a thing has now: `read` asks Jira for it. */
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

const NOT_FOUND = 404;

/** `read`, and null when there is none, a 404. */
export const orNone = <A, R>(read: Effect.Effect<A, Failing, R>) =>
  read.pipe(
    Effect.catchTag("ServiceRefused", (refused) =>
      refused.status === NOT_FOUND ? Effect.succeed(null) : Effect.fail(refused)
    )
  );
type Failing = Effect.Error<ReturnType<ReturnType<typeof kept>>>;

/** The whole answer, such as a filter's columns or a preference; null when none is set. */
export const whatItIs = (read: Reading) => (given: Given, at: Site) =>
  orNone(read(at, given).pipe(service.as(Schema.Json)));

export const idOf = (given: Given, field = "id") => textAt(given, field);

const issueFields = (at: Site, issue: string, fields: readonly string[]) =>
  at
    .send({
      method: "GET",
      params: { issue },
      path: `${API}/issue/{issue}`,
      query: { fields: fields.join(",") },
    })
    .pipe(
      service.as(Schema.Struct({ fields: Thing })),
      Effect.map((found) => found.fields)
    );

const keysAt = (given: Given, ...path: readonly string[]) => {
  const value = valueAt(given, ...path);
  return Predicate.isObject(value) ? Object.keys(value) : [];
};

/** The fields of its issue a call changes, by `body.fields` or `body.update`, and `others`. */
export const fieldsNow =
  (...others: readonly string[]) =>
  (given: Given, at: Site) =>
    issueFields(at, textAt(given, "issueIdOrKey") ?? "", [
      ...new Set([
        ...others,
        ...keysAt(given, "body", "fields"),
        ...keysAt(given, "body", "update"),
      ]),
    ]);

/** Each of the call's `issues` as the call names it, with `fields` as they are. */
export const issuesNow =
  (issues: (given: Given) => readonly string[], fields: readonly string[]) =>
  (given: Given, at: Site) =>
    Effect.forEach(issues(given), (issue) =>
      issueFields(at, issue, fields).pipe(
        Effect.map((now): readonly [string, Schema.Json] => [issue, now])
      )
    ).pipe(Effect.map((found) => Object.fromEntries(found)));

/** The same with Jira Software's own fields: the sprint and the epic an issue is in. */
export const plannedNow =
  (issues: (given: Given) => readonly string[], fields: readonly string[]) =>
  (given: Given, at: Site) =>
    Effect.forEach(issues(given), (issue) =>
      at
        .send({
          method: "GET",
          params: { issue },
          path: `${AGILE}/issue/{issue}`,
          query: { fields: fields.join(",") },
        })
        .pipe(
          service.as(Schema.Struct({ fields: Thing })),
          Effect.map((found): readonly [string, Schema.Json] => [
            issue,
            picked(found.fields, fields),
          ])
        )
    ).pipe(Effect.map((found) => Object.fromEntries(found)));
