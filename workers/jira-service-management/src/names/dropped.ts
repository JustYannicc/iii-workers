// What a call's new list no longer holds of the one there is now. Atlassian puts the new list in the
// old one's place, so whoever is left out of it is no longer called, and the person has to read
// whom. Each stands with its id, since the new list can name another of the same name.
import { listAt, several, shownId, textAt, textsAt, valueAt } from "atlassian";
import type { Given } from "atlassian";
import { Effect, Schema } from "effect";

import { service } from "../service.ts";
import { EVERY_OTHER } from "../shows/named.ts";
import { OF_THEM } from "../shows/ops.ts";
import { OPS } from "../site.ts";
import { orNameless, Party, partyName } from "./ops.ts";
import { all, idAt, idsAt, known, Named, text } from "./reads.ts";
import type { Fails, Needs, Reads, Site } from "./reads.ts";

type Dropped = Effect.Effect<readonly string[] | undefined, Fails, Needs>;
/** One that is called, and by Atlassian's word whom of a schedule or a team. */
type Ref = typeof Party.Type & { readonly how?: string };

/** What a call that gives one of `fields` a list drops by it; `[]` when that is nothing. */
export const droppedOf = (
  fields: readonly string[],
  what: string,
  read: (given: Given, at: Site) => Dropped
): Reads => ({
  ...several<Site, Fails, Needs>({
    description: `${what} An empty list when nothing is; left out when the call gives no new list.`,
    of: [],
    read,
  }),
  needs: (given) =>
    fields.some(
      (field) => (valueAt(given, ...field.split(".")) ?? null) !== null
    )
      ? undefined
      : 0,
});
/** Refuses, before anyone is asked, a call that drops by `dropped` and does not say what goes. */
export const unsaid = (dropped: Reads) => (given: Given) =>
  dropped.needs(given) === 0 || valueAt(given, "names", "dropped") !== undefined
    ? undefined
    : "names.dropped has to say what the new list leaves out of what is there now: an empty list when nothing";

/** `schedule Nights (id …1e9b42)`, and a person by their name: `Ada Lovelace (id …7d4ef5)`. */
const REF =
  "a schedule, a team or an escalation as in: schedule Nights (id …1e9b42); a person as in: Ada Lovelace (id …7d4ef5); the last six characters of the id, or all of a short one; one Atlassian does not find any more as in: schedule (name unknown) (id …1e9b42)";
const refCalled = (at: Site, given: Given, { how, ...ref }: Ref) =>
  orNameless(partyName(at, ref, idAt(given, "teamId"))).pipe(
    Effect.map((name) => {
      const kind = ref.type === "user" ? "" : `${ref.type} `;
      const whomOf = how === undefined ? "" : whomSaid(how);
      return `${whomOf}${kind}${name} (id ${shownId(ref.id ?? "")})`;
    })
  );

const ALL = "all";
const DEFAULT = "default";
/** Whom of a schedule or a team: `ALL of `, `next in `, `on call in `. */
const whomSaid = (how: string) =>
  how === DEFAULT ? "on call in " : (OF_THEM.get(how) ?? `${how} of `);

const isSame = (one: Ref, other: Ref) =>
  one.id === other.id && one.type === other.type;
/**
 * Those of `now` that `next` has not, each once; nobody at all is nothing to drop. One that is
 * still called, but not all it was called for, stands with whom of it goes: a step for all of a
 * team that becomes one for its admins drops the others.
 */
const without = (now: readonly Ref[], next: readonly Ref[]) =>
  now.flatMap((ref, place): readonly Ref[] => {
    const { how, ...bare } = ref;
    const kept = next.filter((each) => isSame(each, ref));
    const isFirst = (alike: (each: Ref) => boolean) =>
      now.findIndex(alike) === place;
    if ((ref.id ?? "") === "") {
      return [];
    }
    if (kept.length === 0) {
      return isFirst((each) => isSame(each, ref)) ? [bare] : [];
    }
    return ref.type === "user" ||
      kept.some((each) => each.how === ALL || each.how === how) ||
      !isFirst((each) => isSame(each, ref) && each.how === how)
      ? []
      : [ref];
  });
const partyIn = (value: Schema.Json | undefined): Ref => ({
  id: textAt(value, "id") ?? null,
  type: textAt(value, "type") ?? null,
});
const calledNoMore = (
  field: string,
  now: (given: Given, at: Site) => Effect.Effect<readonly Ref[], Fails, Needs>,
  next: (given: Given) => readonly Ref[],
  more = ""
) =>
  droppedOf(
    [field],
    `Whom it calls now and no longer calls after this, each once: ${REF}.${more}`,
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
          rules: Schema.Array(
            Schema.Struct({ notifyType: text, recipient: Party })
          ),
        })
      ),
      Effect.map(({ rules }) =>
        rules.map(({ notifyType, recipient }) => ({
          ...recipient,
          how: notifyType ?? DEFAULT,
        }))
      )
    ),
  (given) =>
    listAt(given, "body", "rules").map((rule) => ({
      ...partyIn(valueAt(rule, "recipient")),
      how: textAt(rule, "notifyType") ?? DEFAULT,
    })),
  " A schedule or a team that is still called, but no longer the same of it (notifyType) nor all of it, as in: ALL of team Roofers (id …8e1b07), users of team …, admins of team …, anybody of team … (random), on call in schedule Nights (id …1e9b42) (default), next in schedule …, the one before in schedule … (previous)."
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
                Effect.map(({ name }) => known(name)),
                orNameless,
                Effect.map((name) => `${name} (id ${shownId(rotation)})`)
              )
          )
        );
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
  "Each part the rule has now and no longer has after this, of the lists the call gives: a step by how and where it tells, as in: sms +1 555 010 0000, and when some of several alike go: 1 of 2 sms +1 555 010 0000; a schedule as in: schedule Nights (id …1e9b42); a time as Atlassian has it, as in: just-before.",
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
        const held = steps?.map(({ contact }) =>
          all([known(contact.method), known(contact.to)])?.join(" ")
        );
        const kept = listAt(given, "body", "steps").map((step) =>
          ["method", "to"]
            .map((part) => textAt(step, "contact", part) ?? "")
            .join(" ")
        );
        // Two steps can tell the same way and place, one after the other.
        const fewer = [...new Set(held)].flatMap((step) => {
          const [had, has] = [held ?? [], kept].map(
            (each) => each.filter((other) => other === step).length
          );
          return has !== undefined && had !== undefined && has > 0 && has < had
            ? [`${had - has} of ${had} ${step}`]
            : [];
        });
        const told = [...gone("steps", held, kept), ...fewer];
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
