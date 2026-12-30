// What a person may want to change about automations.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  chatModels: { model: "Automatic" },
  description: "Choose how automations run.",
  schema: Schema.Struct({
    chatAgent: Schema.String.annotate({
      description:
        "The agent profile that chats started by automations run as, which must be one that may call no function.",
      title: "Agent for chats of automations",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed("automation-reader"))),
    chatTokens: Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(1000),
      Schema.isLessThanOrEqualTo(10_000_000)
    )
      .annotate({
        description:
          "A chat an automation started stops answering once it used this many tokens.",
        title: "Most tokens of one chat of an automation",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(200_000))),
    keepDays: Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(365)
    )
      .annotate({
        description:
          "Finished runs leave the list of runs after this many days.",
        title: "Keep finished runs (days)",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(30))),
    onlyReads: Schema.Boolean.annotate({
      description:
        "Keep automations to reading and telling you things, while off they may also change, send and open web addresses, some of it without asking you.",
      title: "Automations only read and tell you",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
    model: Schema.String.annotate({
      description:
        "The model for the steps of an automation that need a judgment or a text, or empty for the default model of the first account that is set up.",
      title: "Model for thinking steps",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    mostChatsOfAll: Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(10_000)
    )
      .annotate({
        description:
          "All automations together start at most this many chats within a day, and you are told how many items were left out.",
        title: "Most chats of all automations per day",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(50))),
    mostChatsPerDay: Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(1000)
    )
      .annotate({
        description:
          "One automation starts at most this many chats within a day, and you are told how many items it left out.",
        title: "Most chats of one automation per day",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(20))),
    mostChatsPerRun: Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(100)
    )
      .annotate({
        description:
          "One run of an automation starts at most this many chats, and you are told how many items it left out.",
        title: "Most chats of one run",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(5))),
    mostRunsPerHour: Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(10_000)
    )
      .annotate({
        description:
          "An automation that starts more often than this is paused and you are told, unless it has a limit of its own.",
        title: "Most runs of one automation per hour",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(20))),
    startsChats: Schema.Boolean.annotate({
      description:
        "Let automations start chats with an agent by themselves, such as one about each new mail, which use your model accounts.",
      title: "Automations may start chats",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  }),
});
