// What a change of a rule takes away: whom a routing rule calls, how and when an own alarm rule
// tells, and the advanced condition of either, which Atlassian clears for other conditions.
import { listAt, textAt, textsAt, valueAt } from "atlassian";
import type { Given } from "atlassian";
import { Effect, Schema } from "effect";

import { service } from "../service.ts";
import { ADVANCED } from "../shows/named.ts";
import { QUERY } from "../shows/ops.ts";
import {
  droppedOf,
  goneOf,
  NO_LONGER_CALLED,
  partyIn,
  refCalled,
  thingAt,
} from "./dropped.ts";
import { Party } from "./ops.ts";
import { all, known, text } from "./reads.ts";

/** What a rule looks at now: Atlassian answers an advanced condition by its query. */
const Criteria = Schema.optionalKey(
  Schema.NullOr(Schema.Struct({ type: text }))
);
const ADVANCED_NOW = ` "${ADVANCED}" when it has one and the call gives basic criteria (any type but advanced-query): Atlassian then clears its query. A query in place of a query takes nothing away, and neither do criteria left out: an empty list.`;
/**
 * Its advanced condition, when the call puts basic ones in its place; undefined when Atlassian has
 * conditions there and does not say of which kind.
 */
const conditionGone = (
  given: Given,
  now: { readonly type?: string | null } | null | undefined
): readonly (string | undefined)[] => {
  const next = textAt(given, "body", "criteria", "type");
  if (
    next === undefined ||
    next === QUERY ||
    (now ?? undefined) === undefined
  ) {
    return [];
  }
  const kind = known(now?.type);
  return kind === undefined || kind === QUERY ? [kind && ADVANCED] : [];
};

/** What a routing rule calls now, when it calls something else after this, and its condition. */
export const routingDropped = droppedOf(
  ["body.criteria", "body.notify"],
  `${NO_LONGER_CALLED}${ADVANCED_NOW}`,
  (given, at) =>
    thingAt(at, given, "/teams/{team}/routing-rules/{rule}", {
      rule: "id",
      team: "teamId",
    }).pipe(
      service.as(
        Schema.Struct({
          criteria: Criteria,
          notify: Schema.optionalKey(Schema.NullOr(Party)),
        })
      ),
      Effect.flatMap(({ criteria, notify }) => {
        const next = valueAt(given, "body", "notify");
        const gone = all(conditionGone(given, criteria));
        if (next === undefined) {
          return Effect.succeed(gone);
        }
        return (notify ?? undefined) === undefined
          ? Effect.succeed(undefined)
          : goneOf(at, given, notify ? [notify] : [], [partyIn(next)]).pipe(
              Effect.map((called) => called && gone && [...called, ...gone])
            );
      })
    )
);

const Rule = Schema.Struct({
  criteria: Criteria,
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
  ["body.criteria", "body.notificationTime", "body.schedules", "body.steps"],
  `Each part the rule has now and no longer has after this, of the lists the call gives: a step by how and where it tells, as in: sms +1 555 010 0000, and when some of several alike go: 1 of 2 sms +1 555 010 0000; a schedule as in: schedule Nights (id …1e9b42); a time as Atlassian has it, as in: just-before.${ADVANCED_NOW}`,
  (given, at) =>
    thingAt(at, given, "/notification-rules/{rule}", { rule: "id" }).pipe(
      service.as(Rule),
      Effect.flatMap(({ criteria, notificationTime, schedules, steps }) => {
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
        ).pipe(
          Effect.map((others) =>
            all([
              ...told,
              ...others,
              ...times,
              ...conditionGone(given, criteria),
            ])
          )
        );
      })
    )
);
