// What a person can change in iii while the worker runs, with `configuration::set` on the entry
// `photos`: which libraries the layer routes to, which is the default, and how long it waits.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

import { BackendWorker } from "./backend.ts";
import { AccountName, LibraryName } from "./shapes.ts";

export const Library = Schema.Struct({
  account: Schema.optionalKey(
    AccountName.annotate({
      description:
        "The library's account as the backend names it, such as personal (lowercase letters, digits and -); left out, the backend's default account.",
    })
  ),
  backend: BackendWorker.annotate({
    description:
      "The worker that serves the library, such as google-photos: the layer calls <backend>::photos::*.",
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
        description:
          "How long a call waits for a library. With the version check (2 seconds at most) and the 3 seconds photos::add then takes to announce and record a photo, keep it under 20 so an add answers within the 30 seconds a caller waits by default; adding a large video takes longest.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(18))),
    watchSeconds: Schema.Int.check(
      Schema.isBetween({ maximum: 86_400, minimum: 0 })
    )
      .annotate({
        description:
          "How often each library is looked at for photos added elsewhere, while something observes photos::on-added, rounded up to whole minutes; 0 turns it off.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(300))),
    raiseAttempts: Schema.Int.check(
      Schema.isBetween({ maximum: 50, minimum: 1 })
    )
      .annotate({
        description:
          "How many times the same photos::on-added event is raised when each raise may have landed (it timed out, was interrupted, or landed and could not be recorded) before it is given up: taken off the due list for good and reported by its event_id (gave_up). The count is kept in iii's state with the event, so copies of the worker and restarts share it; an event is not given up while one of its raises is still out (10 minutes at most, if the copy that sent it stopped). A raise the engine refused (function_not_found, FORBIDDEN) is not counted: the event stays due.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(5))),
    maxDue: Schema.Int.check(Schema.isBetween({ maximum: 100_000, minimum: 1 }))
      .annotate({
        description:
          "The most photos::on-added events that wait to be raised for one library. A look takes in as many new photos as there is room for, oldest first, and holds its place above the rest, which a later look finds once the list drains (due_full); it never takes a new starting point while the list is full. photos::add never puts its event on a full list: it raises it once, and the first look after the list drains finds the photo if that did not land (unless 1,000 or more came meanwhile). Each due event is one raise per look.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(1000))),
    default: LibraryName.annotate({
      description: "The library a call goes to when it names none.",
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
        description:
          "Each library by name: the worker behind it and, optionally, its account. Two Google accounts are two entries with the same backend.",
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
