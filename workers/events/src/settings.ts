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
      "Read the engine's recent logs after a restart or a lost connection to store events that did not arrive.",
    title: "Recover missed events",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
  maxMegabytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(16))
    .annotate({
      description:
        "How much disk space stored events can use before the oldest are deleted.",
      title: "Storage limit (MiB)",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(2048))),
  neverStore: Schema.Array(Schema.String)
    .annotate({
      description:
        "The fields removed from each new event before it is stored, such as user.email, with * standing for any text.",
      title: "Fields never stored",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(NEVER_STORED))),
  record: Schema.Boolean.annotate({
    description:
      "Store events as they arrive, with those already stored staying searchable after you turn this off.",
    title: "Store new events",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
  retentionDays: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
    .annotate({
      description: "How long an event is kept before it is deleted.",
      title: "Events kept for (days)",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(30))),
  searchSeconds: Schema.Finite.check(
    Schema.isBetween({ maximum: 20, minimum: 0.05 })
  )
    .annotate({
      description:
        "How long one search runs before it returns what it found so far and where to continue.",
      title: "Longest search (seconds)",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(2))),
});

export type EventsSettings = typeof Settings.Type;

export const settings = defineSettings({
  description:
    "What the events worker stores, for how long, and how long a search may take.",
  schema: Settings,
});
