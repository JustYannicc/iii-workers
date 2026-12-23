// Every setting has a default, a label and a sentence for the console.
import { Effect, Schema } from "effect";
import { defineSettings, SecretRef } from "iii-effect";

export const settings = defineSettings({
  description: "Choose how iii works with T3 Code.",
  operator: [
    {
      env: "T3_CODE_URL",
      title: "T3 Code's address",
      description:
        "Only the operator can choose where the token goes: a web address, or unix:/path for a socket.",
    },
    {
      env: "T3_CODE_DOOR",
      title: "Socket for calls from T3 Code",
      description:
        "Only the operator can open the way from T3 Code's machine to iii; without it there is none.",
    },
  ],
  schema: Schema.Struct({
    token: SecretRef.annotate({
      title: "T3 Code token",
      description:
        "The secret holding the token T3 Code issued for reading and operating threads.",
    }).pipe(
      Schema.withDecodingDefaultKey(Effect.succeed("secret://T3_CODE_TOKEN"))
    ),
    project: Schema.String.annotate({
      title: "Project for new chats",
      description:
        "The T3 Code project a chat begun in the console works in: its name, folder or id. Not needed while there is only one.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    provider: Schema.String.annotate({
      title: "Agent for new threads",
      description:
        "The agent a thread started from iii uses when neither the caller nor the project names one, such as codex.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    model: Schema.String.annotate({
      title: "Model for new threads",
      description: "The model that agent uses, as T3 Code names it.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    agent_threads_running: Schema.Int.check(
      Schema.isBetween({ minimum: 0, maximum: 50 })
    )
      .annotate({
        title: "Threads iii's agents may run at once",
        description:
          "How many threads that iii's agents started may be at work at the same time. 0 stops them from starting any.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(5))),
    agent_threads_daily: Schema.Int.check(
      Schema.isBetween({ minimum: 0, maximum: 500 })
    )
      .annotate({
        title: "Threads iii's agents may start in 24 hours",
        description:
          "Threads that scripts, workflows and other workers start count too. What you start in the console or on the command line, and iii's schedules, does not. An agent that may use a terminal can get around it.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(20))),
    shown_threads: Schema.Int.check(
      Schema.isBetween({ minimum: 0, maximum: 100 })
    )
      .annotate({
        title: "Threads shown in the console",
        description:
          "How many of T3 Code's latest threads stand among iii's chats. One that is being worked on is always shown.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(40))),
    shown_days: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 365 }))
      .annotate({
        title: "Show threads used in the last (days)",
        description:
          "Older threads stay in T3 Code only, until you open or continue one there.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(7))),
  }),
});

export type Settings = typeof settings.schema.Type;
