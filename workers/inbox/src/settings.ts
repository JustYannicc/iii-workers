// What a person may choose about Inbox's messages. That a call waits for their approval is always
// told: no setting turns that off, since any caller of configuration::set can change one.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description: "Choose which waiting items Inbox sends a message about.",
  schema: Schema.Struct({
    questionMessages: Schema.Boolean.annotate({
      title: "Messages about questions",
      description:
        "Send a message when an agent or an automation asks a question, while requests for approval always send one.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
    // Under a minute: notify's own notice about a chat gives Inbox that long before it rings itself.
    waitSeconds: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 45 }))
      .annotate({
        title: "Wait before a message (seconds)",
        description:
          "How long something must have waited for you before a message about it is sent, since you may be looking at it in iii already.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(30))),
    reminderMinutes: Schema.Int.check(
      Schema.isBetween({ minimum: 2, maximum: 30 })
    )
      .annotate({
        title: "Approval reminder (minutes)",
        description:
          "How long to wait before one reminder, when a call still needs your approval and its message may not have reached you.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(5))),
    ownClickMinutes: Schema.Int.check(
      Schema.isBetween({ minimum: 0, maximum: 10 })
    )
      .annotate({
        title: "Wait after your own click (minutes)",
        description:
          "How long something you clicked on a page in iii may wait for your approval before a message is sent, since that page already leads you to it.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(3))),
  }),
});
