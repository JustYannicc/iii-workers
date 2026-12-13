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
    mostWaiting: Schema.Int.check(
      Schema.isBetween({ maximum: 1000, minimum: 1 })
    )
      .annotate({
        description:
          "How many new messages may wait to be passed on at once; past it a look leaves the rest in Beeper and comes back for them once some went out.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(100))),
    raiseAttempts: Schema.Int.check(
      Schema.isBetween({ maximum: 50, minimum: 1 })
    )
      .annotate({
        description:
          "How many times the same message may be passed on without knowing it arrived (a timeout, a lost answer, a look stopped in the middle) before it is given up and reported as gave_up. A message the engine refused is not counted.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(5))),
    raisesPerLook: Schema.Int.check(
      Schema.isBetween({ maximum: 1000, minimum: 1 })
    )
      .annotate({
        description:
          "How many waiting messages one look passes on at most, oldest first; the rest wait, unclaimed, for the next look.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(25))),
    pollSeconds: Schema.Int.check(
      Schema.isBetween({ maximum: 600, minimum: 5 })
    )
      .annotate({
        description: "How often Beeper Desktop is asked for new messages.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(15))),
  }),
});
