// What a person can change in iii while the worker runs, with `configuration::set`.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description:
    "Which Plex server the worker uses, which plays it follows and how often it looks.",
  schema: Schema.Struct({
    account: Schema.String.annotate({
      description:
        "The connected Plex account whose server is followed for plays; empty for the default account.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    server: Schema.String.annotate({
      title: "Server",
      description:
        "Which of the servers the Plex account reaches the worker uses, by name or by id (plex::servers::list shows them); empty for the only one, or the one the account owns when it reaches several.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    catch_up_hours: Schema.Int.check(
      Schema.isBetween({ maximum: 8760, minimum: 0 })
    )
      .annotate({
        description:
          "At start, how far back the server's own history is read into the watch history, to catch plays made while the worker was away.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(24))),
    poll_seconds: Schema.Int.check(
      Schema.isBetween({ maximum: 3600, minimum: 0 })
    )
      .annotate({
        description:
          "How often the server is asked what plays now and what was finished, in seconds; 0 turns following off. A Plex webhook pointed at /plex/webhook makes it look at once.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(30))),
    users: Schema.Array(Schema.String)
      .annotate({
        description:
          "Whose plays on the server are followed, by Plex user id or name; empty for the server's owner (user id 1) only.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  }),
});
