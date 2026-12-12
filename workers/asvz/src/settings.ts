// What a person can change in iii while the worker runs. The pace itself is not here: it is a
// constant in pace.ts, so no setting and no caller can make the worker faster than a person.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const withDefault = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

const between = (minimum: number, maximum: number, description: string) =>
  Schema.Int.check(Schema.isBetween({ maximum, minimum })).annotate({
    description,
  });

export const settings = defineSettings({
  description:
    "How followed lessons are watched. Where ASVZ traffic leaves is the machine's ASVZ_EGRESS_ROUTE, not a setting.",
  schema: Schema.Struct({
    checkEveryMinutes: withDefault(
      between(
        2,
        120,
        "How often each followed lesson is looked at again for a freed place, a cancellation or a move."
      ),
      10
    ),
    leadSeconds: withDefault(
      between(
        60,
        86_400,
        "How long before enrolment opens asvz::on-enrolment-opening is raised for a followed lesson. Followed lessons are looked at once a minute, so it comes up to a minute later than this, and at least 60 keeps it before the opening."
      ),
      120
    ),
    lookAheadDays: withDefault(
      between(
        1,
        28,
        "How far ahead a followed class's coming lessons are looked for."
      ),
      14
    ),
  }),
});

export type Settings = typeof settings.schema.Type;
