// What a person can change in iii while the worker runs, with `configuration::set`. The
// configuration worker checks every change against this schema. Where Beeper Desktop is and its
// token belong to the connected Beeper account, in connect.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description:
    "What messages-beeper passes on, and how often it looks for new messages.",
  schema: Schema.Struct({
    events: Schema.Boolean.annotate({
      description: "Pass new messages on to messages::on-message.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
    mostAttachmentMegabytes: Schema.Int.check(
      Schema.isBetween({ maximum: 25, minimum: 1 })
    )
      .annotate({
        description:
          "The largest attachment messages::attachments::get hands over; connect's own limit applies too.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(10))),
    pollSeconds: Schema.Int.check(
      Schema.isBetween({ maximum: 600, minimum: 5 })
    )
      .annotate({
        description: "How often Beeper Desktop is asked for new messages.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(15))),
  }),
});
