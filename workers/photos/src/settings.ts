// What a person can change in iii while the worker runs, with `configuration::set` on the entry
// `photos`: which libraries the layer routes to, which is the default, and how long it waits.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

import { BackendWorker } from "./backend.ts";
import { AccountName, LibraryName } from "./shapes.ts";

export const Library = Schema.Struct({
  account: Schema.optionalKey(
    AccountName.annotate({
      title: "Account",
      description:
        "The account from the Connections page this library uses, left out for the default account.",
    })
  ),
  backend: BackendWorker.annotate({
    title: "Worker",
    description:
      "The worker that connects to this library, such as google-photos.",
  }),
});

export const settings = defineSettings({
  description: "Which photo libraries photos routes to.",
  // Calls wait for the stored settings rather than go to the default library on the defaults.
  wait: "10 seconds",
  schema: Schema.Struct({
    callSeconds: Schema.Int.check(
      Schema.isBetween({ maximum: 600, minimum: 5 })
    )
      .annotate({
        title: "Library timeout (seconds)",
        description:
          "How long to wait for a photo library before giving up on a request.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(18))),
    watchSeconds: Schema.Int.check(
      Schema.isBetween({ maximum: 86_400, minimum: 0 })
    )
      .annotate({
        title: "Check interval (seconds)",
        description:
          "How often to check your photo libraries for photos added elsewhere, rounded up to whole minutes, with 0 stopping the checks.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(300))),
    raiseAttempts: Schema.Int.check(
      Schema.isBetween({ maximum: 50, minimum: 1 })
    )
      .annotate({
        title: "Delivery attempts",
        description:
          "Stop retrying a change after this many attempts with an uncertain result.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(5))),
    maxDue: Schema.Int.check(Schema.isBetween({ maximum: 100_000, minimum: 1 }))
      .annotate({
        title: "Waiting changes",
        description:
          "Hold back new changes while this many are waiting for delivery.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(1000))),
    default: LibraryName.annotate({
      title: "Default library",
      description:
        "The library to use when a call does not name one, which must be one of those listed here.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed("google-photos"))),
    // A name that is not a library name refuses the settings, rather than drop out unseen.
    libraries: Schema.Record(Schema.String, Library)
      .check(
        Schema.makeFilter(
          (libraries: Readonly<Record<string, typeof Library.Type>>) =>
            Object.keys(libraries).every((name) =>
              /^[a-z0-9][a-z0-9-]{0,62}$/u.test(name)
            ),
          {
            expected:
              "library names of lowercase letters, digits and -, such as google-photos",
          }
        )
      )
      .annotate({
        title: "Photo libraries",
        description:
          "The photo libraries calls can use, each under a name you choose from lowercase letters, digits and hyphens.",
      })
      .pipe(
        Schema.withDecodingDefaultKey(
          Effect.succeed({ "google-photos": { backend: "google-photos" } })
        )
      ),
  }).check(
    Schema.makeFilter(
      (current: {
        readonly default: string;
        readonly libraries: Readonly<Record<string, typeof Library.Type>>;
      }) => Object.hasOwn(current.libraries, current.default),
      { expected: "a default that is one of the libraries" }
    )
  ),
});
