// What a person can change in iii while the worker runs, with `configuration::set`. The
// configuration worker checks every change against this schema.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description:
    "How the messages hub waits for its backends, the pace of writes to people, and the person's own chats.",
  schema: Schema.Struct({
    ownChats: Schema.Array(
      Schema.String.annotate({
        description: "A chat's id, as messages::chats::list gives it.",
      })
    )
      .annotate({
        description:
          "The chats the person has named as their own, one per network they read (Message yourself on WhatsApp, Note to Self on Signal, Saved Messages on Telegram). A write to one of these needs no recorded allow, and notify::send delivers to the first; every other chat needs the allow. messages::chats::own-candidates proposes some.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed([] as string[]))),
    backendSeconds: Schema.Int.check(
      Schema.isBetween({ maximum: 300, minimum: 1 })
    )
      .annotate({
        description:
          "How long the hub waits for a backend's answer before saying it is unavailable. A send that times out may still have gone out.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(30))),
    sendsPerHour: Schema.Int.check(
      Schema.isBetween({ maximum: 600, minimum: 1 })
    )
      .annotate({
        description:
          "The most messages, edits, reactions and other writes to people per network in an hour, whoever calls.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(60))),
    sendsPerMinute: Schema.Int.check(
      Schema.isBetween({ maximum: 60, minimum: 1 })
    )
      .annotate({
        description:
          "The most writes to people per network in a minute, whoever calls: a person's pace.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(6))),
  }),
});
