// What a person tunes while the worker runs.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const withDefault = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

export const settings = defineSettings({
  description:
    "Which Trello accounts report what happens to cards on their boards, and how often the worker looks.",
  schema: Schema.Struct({
    pollSeconds: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 3600, minimum: 30 })
      ).annotate({
        title: "Check interval (seconds)",
        description:
          "How often to check Trello for changed cards while something is listening for them.",
      }),
      60
    ),
    eventAccounts: withDefault(
      Schema.Array(Schema.String.check(Schema.isMinLength(1))).annotate({
        title: "Accounts to watch",
        description:
          "The accounts whose boards are checked for changed cards, or empty for every connected Trello account.",
      }),
      []
    ),
    dueLimit: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 100_000, minimum: 1 })
      ).annotate({
        title: "Waiting changes",
        description:
          "Hold back new changes while this many are waiting for delivery.",
      }),
      1000
    ),
    eventAttempts: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate(
        {
          title: "Delivery attempts",
          description:
            "Stop retrying a change after this many attempts with an uncertain result.",
        }
      ),
      5
    ),
  }),
});
