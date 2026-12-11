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
    "Where ASVZ traffic leaves (an exit-node route of the tailscale worker), and how followed lessons are watched.",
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
    egressRoute: withDefault(
      Schema.String.check(
        Schema.isPattern(/^(?:|[a-z0-9][a-z0-9-]{0,62})$/u)
      ).annotate({
        description:
          "The tailscale worker's egress route every request to ASVZ leaves through, such as home: a route whose exit node is fixed, so its traffic leaves there or not at all. Empty: the worker sends nothing to ASVZ and every call says so.",
      }),
      ""
    ),
  }),
});

export type Settings = typeof settings.schema.Type;
