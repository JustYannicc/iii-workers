// What a person can change in iii while the worker runs, with `configuration::set`.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description:
    "Which Plex server the worker uses, which plays it follows and how often it looks.",
  schema: Schema.Struct({
    account: Schema.String.annotate({
      title: "Account to watch",
      description:
        "The account used to check Plex for plays, or empty for the default account.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    server: Schema.String.annotate({
      title: "Server",
      description:
        "The Plex server to use, by name or ID, or empty for the only one your account reaches or else the one it owns.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    catch_up_hours: Schema.Int.check(
      Schema.isBetween({ maximum: 8760, minimum: 0 })
    )
      .annotate({
        title: "Catch-up at start (hours)",
        description:
          "How many hours of finished plays are read into your watch history when the worker starts, to cover the time it was away.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(24))),
    poll_seconds: Schema.Int.check(
      Schema.isBetween({ maximum: 3600, minimum: 0 })
    )
      .annotate({
        title: "Check interval (seconds)",
        description:
          "How often to check Plex for plays, with 0 leaving only the checks a Plex webhook asks for.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(30))),
    users: Schema.Array(Schema.String)
      .annotate({
        title: "People to follow",
        description:
          "The Plex users whose plays on your server go into the watch history, by exact name or user id, or empty for only the server's owner.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  }),
});
