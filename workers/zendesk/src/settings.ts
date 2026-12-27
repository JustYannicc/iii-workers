// What a person can change in iii while the worker runs.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

import { PageSize } from "./shapes.ts";

export const settings = defineSettings({
  description:
    "How the zendesk worker reads lists, and which accounts report new and changed tickets, how often.",
  schema: Schema.Struct({
    reportTicketChanges: Schema.Boolean.annotate({
      title: "Report ticket changes",
      description:
        "Tell whatever listens that a ticket arrived or changed, which the owner of the Zendesk account has to agree to first, also to tickets reaching an outside AI model, since Zendesk's Developer Terms, 3.6 (v), speak against background data collection and a check every minute may count as that.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
    pollSeconds: Schema.Int.check(
      Schema.isBetween({ maximum: 3600, minimum: 30 })
    )
      .annotate({
        title: "Check interval (seconds)",
        description:
          "How often to check Zendesk for new and changed tickets while something is listening for them.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(60))),
    eventAccounts: Schema.Array(Schema.String.check(Schema.isMinLength(1)))
      .annotate({
        title: "Accounts to watch",
        description:
          "The accounts whose tickets are checked for changes, or empty for every connected Zendesk account.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
    dueLimit: Schema.Int.check(
      Schema.isBetween({ maximum: 100_000, minimum: 1 })
    )
      .annotate({
        title: "Waiting changes",
        description:
          "Hold back new changes while this many are waiting for delivery.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(1000))),
    eventAttempts: Schema.Int.check(
      Schema.isBetween({ maximum: 100, minimum: 1 })
    )
      .annotate({
        title: "Delivery attempts",
        description:
          "Stop retrying a change after this many attempts with an uncertain result.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(5))),
    pageSize: PageSize.annotate({
      title: "Results per page",
      description:
        "How many tickets, comments or search results a list returns when a call does not say.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(25))),
  }),
});
