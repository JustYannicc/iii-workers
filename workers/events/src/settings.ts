// What a person can change in iii while the worker runs. Every field has a default and a
// description; the recorder and the search read the current value each time they need it.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

// Credentials a handler may have put on its event by mistake. `*token` ends with it, so
// `access_token` and `refreshToken` go and `usage.tokens` stays.
const NEVER_STORED = [
  "*password*",
  "*passwd*",
  "*secret*",
  "*authorization*",
  "*cookie*",
  "*token",
  "*api_key*",
  "*apikey*",
  "*private_key*",
];

const Settings = Schema.Struct({
  catchUp: Schema.Boolean.annotate({
    description:
      "After a start, a reconnect, or when the engine reports it dropped records, read the engine's recent logs for wide events that did not arrive. The engine keeps only its newest records (1000, for an hour, by default).",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
  maxMegabytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(16))
    .annotate({
      description:
        "How much disk the stored events and their index may take. At the limit the oldest events are removed to make room for new ones.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(2048))),
  neverStore: Schema.Array(Schema.String)
    .annotate({
      description:
        "Fields that are taken out of every event before it is stored, with everything under them. A dotted path; * stands for any run of characters; case is ignored. user.email is that field only, *password* any field with password in its path.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(NEVER_STORED))),
  record: Schema.Boolean.annotate({
    description:
      "Store wide events as they arrive. false stops storing; what is stored stays searchable until it ages out.",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
  retentionDays: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
    .annotate({
      description: "Events older than this many days are removed.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(30))),
  searchSeconds: Schema.Finite.check(
    Schema.isBetween({ maximum: 20, minimum: 0.05 })
  )
    .annotate({
      description:
        "How long one search may look before it returns what it found, with where to continue.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(2))),
});

export type EventsSettings = typeof Settings.Type;

export const settings = defineSettings({
  description:
    "What the events worker stores, for how long, and how long a search may take.",
  schema: Settings,
});
