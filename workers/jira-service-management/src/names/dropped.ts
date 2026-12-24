// What a call's new list no longer holds of the one there is now. Atlassian puts the new list in the
// old one's place, so whoever is left out of it is no longer called, and the person has to read
// whom. Each stands with its id, since the new list can name another of the same name.
import { listAt, several, shownId, textAt, textsAt, valueAt } from "atlassian";
import type { Given } from "atlassian";
import { Effect, Schema } from "effect";

import { service } from "../service.ts";
import { OPS } from "../site.ts";
import { Party, partyName } from "./ops.ts";
import { all, idAt, idsAt, known, Named, text } from "./reads.ts";
import type { Fails, Needs, Reads, Site } from "./reads.ts";

type Dropped = Effect.Effect<readonly string[] | undefined, Fails, Needs>;
type Refs = readonly (typeof Party.Type)[];

/** A name that is there only when something is dropped by a call that has one of `fields`. */
export const droppedOf = (
  fields: readonly string[],
  what: string,
  read: (given: Given, at: Site) => Dropped
): Reads => {
  const found = several<Site, Fails, Needs>({
    description: `${what} Left out when nothing is.`,
    of: [],
    read,
  });
  return {
    ...found,
    needs: (given) =>
      fields.some((field) => valueAt(given, ...field.split(".")) !== undefined)
        ? undefined
        : 0,
  };
};

/** `schedule Nights (id …1e9b42)`, and a person by their name: `Ada Lovelace (id …7d4ef5)`. */
const REF =
  "a schedule, a team or an escalation as in: schedule Nights (id …1e9b42); a person as in: Ada Lovelace (id …7d4ef5); the last six characters of the id, or all of a short one";
const refCalled = (at: Site, given: Given, ref: typeof Party.Type) =>
  partyName(at, ref, idAt(given, "teamId")).pipe(
    Effect.map((name) =>
      name === undefined
        ? undefined
        : `${ref.type === "user" ? "" : `${ref.type} `}${name} (id ${shownId(ref.id ?? "")})`
    )
  );
/** Those of `now` that `next` has not, each once; nobody at all is nothing to drop. */
const without = (now: Refs, next: Refs) =>
  now.filter(
    ({ id, type }, place) =>
      (id ?? "") !== "" &&
      !next.some((each) => each.id === id && each.type === type) &&
      now.findIndex((each) => each.id === id && each.type === type) === place
  );
const partyIn = (value: Schema.Json | undefined): typeof Party.Type => ({
  id: textAt(value, "id") ?? null,
  type: textAt(value, "type") ?? null,
});
const calledNoMore = (
  field: string,
  now: (given: Given, at: Site) => Effect.Effect<Refs, Fails, Needs>,
  next: (given: Given) => Refs
) =>
  droppedOf(
    [field],
    `Whom it calls now and no longer calls after this, each once: ${REF}.`,
    (given, at) =>
      now(given, at).pipe(
        Effect.flatMap((refs) =>
          Effect.all(
            without(refs, next(given)).map((ref) => refCalled(at, given, ref))
          )
        ),
        Effect.map(all)
      )
  );

const thingAt = (
  at: Site,
  given: Given,
  path: string,
  ids: Readonly<Record<string, string>>
) =>
  at.send({ method: "GET", params: idsAt(given, ids), path: `${OPS}${path}` });

/** Whom the steps of an escalation call now and the new ones do not. */
export const stepsDropped = calledNoMore(
  "body.rules",
  (given, at) =>
    thingAt(at, given, "/teams/{team}/escalations/{escalation}", {
      escalation: "id",
      team: "teamId",
    }).pipe(
      service.as(
        Schema.Struct({
          rules: Schema.Array(Schema.Struct({ recipient: Party })),
        })
      ),
      Effect.map(({ rules }) => rules.map(({ recipient }) => recipient))
    ),
  (given) =>
    listAt(given, "body", "rules").map((rule) =>
      partyIn(valueAt(rule, "recipient"))
    )
);

/** What a routing rule calls now, when it calls something else after this. */
export const notifyDropped = calledNoMore(
  "body.notify",
  (given, at) =>
    thingAt(at, given, "/teams/{team}/routing-rules/{rule}", {
      rule: "id",
      team: "teamId",
    }).pipe(
      service.as(Schema.Struct({ notify: Party })),
      Effect.map(({ notify }) => [notify])
    ),
  (given) => [partyIn(valueAt(given, "body", "notify"))]
);

/** Said of an override that was for every rotation, and now is for some. */
export const EVERY_OTHER = "every other rotation";
/** The rotations an override changes now and no longer changes after this. */
export const rotationsDropped = droppedOf(
  ["body.rotationIds"],
  `Each rotation it is for now and no longer is after this, as in: Weekends (id …1e9b42); "${EVERY_OTHER}" alone when it was for every one (rotationIds null) and now is for some.`,
  (given, at) =>
    thingAt(at, given, "/schedules/{schedule}/overrides/{alias}", {
      alias: "alias",
      schedule: "scheduleId",
    }).pipe(
      service.as(
        Schema.Struct({
          rotationIds: Schema.optionalKey(
            Schema.NullOr(Schema.Array(Schema.String))
          ),
        })
      ),
      Effect.flatMap(({ rotationIds }) => {
        const next = valueAt(given, "body", "rotationIds");
        if (!Array.isArray(next)) {
          return Effect.succeed<readonly string[]>([]);
        }
        if ((rotationIds ?? undefined) === undefined) {
          return Effect.succeed<readonly string[]>([EVERY_OTHER]);
        }
        const gone = (rotationIds ?? []).filter((id) => !next.includes(id));
        return Effect.all(
          gone.map((rotation) =>
            at
              .send({
                method: "GET",
                params: { rotation, schedule: idAt(given, "scheduleId") },
                path: `${OPS}/schedules/{schedule}/rotations/{rotation}`,
              })
              .pipe(
                service.as(Named),
                Effect.map(({ name }) =>
                  known(name) === undefined
                    ? undefined
                    : `${name} (id ${shownId(rotation)})`
                )
              )
          )
        ).pipe(Effect.map(all));
      })
    )
);

/** The tags of a heartbeat's alarm that go. */
export const tagsDropped = droppedOf(
  ["body.alertTags"],
  "Each tag its alarm has now and no longer has after this.",
  (given, at) =>
    at
      .send({
        method: "GET",
        params: { team: idAt(given, "teamId") },
        path: `${OPS}/teams/{team}/heartbeats`,
        query: { name: textAt(given, "name") },
      })
      .pipe(
        service.as(
          Schema.Struct({
            values: Schema.Array(
              Schema.Struct({
                alertTags: Schema.optionalKey(
                  Schema.NullOr(Schema.Array(Schema.String))
                ),
                name: text,
              })
            ),
          })
        ),
        Effect.map(({ values }) => {
          const beat = values.find(({ name }) => name === given.name);
          const next = textsAt(given, "body", "alertTags");
          return (
            beat && (beat.alertTags ?? []).filter((tag) => !next.includes(tag))
          );
        })
      )
);

const Rule = Schema.Struct({
  notificationTime: Schema.optionalKey(
    Schema.NullOr(Schema.Array(Schema.String))
  ),
  schedules: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
  steps: Schema.optionalKey(
    Schema.NullOr(
      Schema.Array(
        Schema.Struct({ contact: Schema.Struct({ method: text, to: text }) })
      )
    )
  ),
});
/** How the account is told now, of which schedules and when, that a changed rule leaves out. */
export const rulePartsDropped = droppedOf(
  ["body.notificationTime", "body.schedules", "body.steps"],
  "Each part the rule has now and no longer has after this, of the lists the call gives: a step by how and where it tells, as in: sms +1 555 010 0000; a schedule as in: schedule Nights (id …1e9b42); a time as Atlassian has it, as in: just-before.",
  (given, at) =>
    thingAt(at, given, "/notification-rules/{rule}", { rule: "id" }).pipe(
      service.as(Rule),
      Effect.flatMap(({ notificationTime, schedules, steps }) => {
        const gone = (
          field: string,
          now: readonly (string | undefined)[] | null | undefined,
          next: readonly (string | undefined)[]
        ) =>
          valueAt(given, "body", field) === undefined
            ? []
            : [...new Set(now)].filter((each) => !next.includes(each));
        const told = gone(
          "steps",
          steps?.map(({ contact }) =>
            all([known(contact.method), known(contact.to)])?.join(" ")
          ),
          listAt(given, "body", "steps").map((step) =>
            ["method", "to"]
              .map((part) => textAt(step, "contact", part) ?? "")
              .join(" ")
          )
        );
        const times = gone(
          "notificationTime",
          notificationTime,
          textsAt(given, "body", "notificationTime")
        );
        return Effect.all(
          gone("schedules", schedules, textsAt(given, "body", "schedules")).map(
            (id) => refCalled(at, given, { id: id ?? null, type: "schedule" })
          )
        ).pipe(Effect.map((others) => all([...told, ...others, ...times])));
      })
    )
);
