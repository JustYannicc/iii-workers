// What a person can change in iii while the worker runs: which accounts report their deployments,
// how often. Every field has a default and a description.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const withDefault = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

export const settings = defineSettings({
  description: "Which Vercel accounts report their deployments, and how often.",
  schema: Schema.Struct({
    pollSeconds: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 3600, minimum: 30 })
      ).annotate({
        description:
          "How often to check Vercel for new, finished and promoted deployments while something is listening for them.",
        title: "Check interval (seconds)",
      }),
      60
    ),
    eventAccounts: withDefault(
      Schema.Array(Schema.String.check(Schema.isMinLength(1))).annotate({
        description:
          "The accounts whose deployments are checked for changes, or empty for every connected Vercel account.",
        title: "Accounts to watch",
      }),
      []
    ),
    dueLimit: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 100_000, minimum: 1 })
      ).annotate({
        description:
          "Hold back new changes while this many are waiting for delivery.",
        title: "Waiting changes",
      }),
      1000
    ),
    eventAttempts: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate(
        {
          description:
            "Stop retrying a change after this many attempts with an uncertain result.",
          title: "Delivery attempts",
        }
      ),
      5
    ),
  }),
});
