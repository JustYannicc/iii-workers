// What a person can change in iii while the worker runs. The pace itself is not here: it is a
// constant in pace.ts, so no setting and no caller can make the worker faster than a person.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const withDefault = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

const between = (
  minimum: number,
  maximum: number,
  title: string,
  description: string
) =>
  Schema.Int.check(Schema.isBetween({ maximum, minimum })).annotate({
    title,
    description,
  });

export const settings = defineSettings({
  description: "How followed lessons are watched.",
  schema: Schema.Struct({
    checkEveryMinutes: withDefault(
      between(
        2,
        120,
        "Check interval (minutes)",
        "How often to check ASVZ for freed places, cancellations and moves of the lessons you follow."
      ),
      10
    ),
    leadSeconds: withDefault(
      between(
        60,
        86_400,
        "Enrolment notice (seconds)",
        "How long before enrolment opens to report a lesson you follow, which can come up to a minute late."
      ),
      120
    ),
    lookAheadDays: withDefault(
      between(
        1,
        28,
        "Class lessons followed ahead (days)",
        "How far ahead to find and follow the coming lessons of a class you follow."
      ),
      14
    ),
  }),
});

export type Settings = typeof settings.schema.Type;
