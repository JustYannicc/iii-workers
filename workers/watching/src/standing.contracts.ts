/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Where a thing stands: whether it is out, who has it, and whether somebody was asked for it. Three
// facts, each told on its own: a film can be out and nowhere here, or asked for and here already.
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import { HistoryUnavailable } from "./errors.ts";
import { howLooked } from "./provider-contracts.ts";
import { Instant, Item, optional, Problem, ServiceId } from "./shapes.ts";

export const Request = Schema.Struct({
  asked_at: Instant.annotate({ description: "When it was asked for." }),
  id: Schema.String.annotate({
    description:
      "The request's id here; watching::requests::withdraw takes it.",
  }),
  item: Item,
  note: optional(Schema.String, "What else was said about it."),
  state: Schema.Literals(["open", "withdrawn"]),
  where: Schema.String.annotate({
    description: "Where it was asked for, in the words it was recorded with.",
  }),
});
export type Request = typeof Request.Type;

export const Release = Schema.Struct({
  at: optional(Instant, "When it came out or will, when a service says so."),
  state: Schema.Literals(["scheduled", "released", "unknown"]).annotate({
    description:
      "scheduled: its day is still to come. released: it is out, which says nothing of where. unknown: nothing says.",
  }),
});
export type Release = typeof Release.Type;

export const getAvailability = defineFunction({
  title: "Check where something can be watched",
  description:
    "Where one thing stands: whether it is out yet, which of the person's services have it, and whether it was asked for anywhere. What a service has counts only by an exact id, never for its name.",
  error: HistoryUnavailable,
  id: "watching::availability::get",
  input: Schema.Struct({
    accounts: optional(
      Schema.Record(ServiceId, Schema.Array(Schema.NonEmptyString)),
      'The accounts to look in, by service, such as {"plex": ["home"]}; otherwise the accounts each service suggests, or its default account.'
    ),
    item: Item.annotate({
      description: "The whole item, as a function of its service gave it.",
    }),
    services: optional(
      Schema.Array(ServiceId),
      "Only these services; every one that can look a thing up unless given."
    ),
  }),
  output: Schema.Struct({
    here: Schema.Array(Item).annotate({
      description:
        "The thing as each service that has it gives it, ready to be played there.",
    }),
    not_found: Schema.Array(
      Schema.Struct({
        account: Schema.String,
        service: ServiceId,
        ...howLooked,
      })
    ).annotate({
      description:
        "Services that looked and did not find it, and how they looked. With more, there may be copies the search did not look at and availability is unknown. Even a complete search can miss it: unmatched, under another id, or somewhere that was not looked through. A service named nowhere in the answer was not asked: it cannot look things up, or services left it out.",
    }),
    problems: Schema.Array(Problem).annotate({
      description: "Services that could not say, and why.",
    }),
    release: Release,
    requests: Schema.Array(Request).annotate({
      description: "Where it was asked for and not withdrawn, newest first.",
    }),
  }),
  readOnly: true,
});

export const recordRequest = defineFunction({
  title: "Note that something was requested",
  description:
    "Writes down that a thing was asked for somewhere, such as a server its owner fills. It asks nobody itself: ask there first. The same thing and place again changes that line.",
  error: HistoryUnavailable,
  id: "watching::requests::record",
  input: Schema.Struct({
    asked_at: optional(Instant, "When it was asked for; now unless given."),
    item: Item.annotate({
      description: "The whole item, as a function of its service gave it.",
    }),
    note: optional(
      Schema.NullOr(Schema.NonEmptyString.check(Schema.isMaxLength(500))),
      "What else was said about it; null removes what was there."
    ),
    where: Schema.NonEmptyString.check(Schema.isMaxLength(200)).annotate({
      description:
        "Where it was asked for, in words the person knows it by; the same words mean the same place.",
    }),
  }),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    change: Schema.Literals(["recorded", "changed", "unchanged"]),
    request: Request,
  }),
});

export const withdrawRequest = defineFunction({
  title: "Withdraw a request",
  description:
    "Marks a request kept here as withdrawn, so the thing no longer counts as asked for. It tells nobody.",
  error: HistoryUnavailable,
  id: "watching::requests::withdraw",
  input: takesOnly(Schema.Struct({ id: Schema.NonEmptyString })),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    was_open: Schema.Boolean.annotate({
      description:
        "False when it was withdrawn before, or no request has this id: one that became part of another line has that line's id, as watching::requests::list gives it.",
    }),
  }),
});

export const listRequests = defineFunction({
  title: "List requests",
  description:
    "What was asked for and where, newest first. Whether one has arrived is watching::availability::get with its item.",
  error: HistoryUnavailable,
  id: "watching::requests::list",
  input: Schema.Struct({
    limit: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 200, minimum: 1 })),
      "Most to return, 50 unless given."
    ),
    offset: optional(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      "How many to pass over, to read on."
    ),
    state: optional(
      Schema.Literals(["open", "withdrawn"]),
      "open unless given."
    ),
  }),
  output: Schema.Struct({
    requests: Schema.Array(Request),
    total: Schema.Int,
  }),
  readOnly: true,
});
