/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What waits to be watched or heard, across every service, and what to play next. Nothing here
// plays anything, and nothing here changes a service's own lists.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { HistoryUnavailable } from "./errors.ts";
import {
  Fraction,
  Instant,
  Item,
  ItemKind,
  optional,
  Problem,
  Seconds,
  ServiceId,
} from "./shapes.ts";

const Place = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

/** One thing that waits, however many lists it is on. */
export const Waiting = Schema.Struct({
  item: Item,
  on: Schema.Array(
    Schema.Struct({
      account: Schema.optionalKey(Schema.String),
      item_account: Schema.optionalKey(Schema.String),
      item_id: Schema.String,
      item_service: Schema.optionalKey(ServiceId),
      list: Schema.String,
      name: Schema.String,
      service: ServiceId,
    })
  ).annotate({
    description:
      "Every list it is on, each with what watching::list-items::remove takes for it; the service watching is the lists kept here. A save answers with that one only.",
  }),
  place: optional(
    Place,
    "Its place in the queue, 1 for the first; absent when it is not queued."
  ),
  saved_at: optional(
    Instant,
    "When it was saved here, or else when it was first put on one of the services' lists."
  ),
  why: optional(Schema.String, "Why the person saved it."),
});
export type Waiting = typeof Waiting.Type;

const accounts = optional(
  Schema.Record(
    Schema.String,
    Schema.Array(Schema.NonEmptyString).check(Schema.isMinLength(1))
  ),
  'Which connected accounts to ask per service, such as {"plex": ["home", "parents"]}; otherwise the accounts each service suggests, or its default account.'
);
const services = optional(
  Schema.Array(ServiceId),
  "Only take in the lists of these services; every service's unless given, and none for an empty list. What is kept here always shows, an archive's watchlists too."
);
const problems = Schema.Array(Problem).annotate({
  description:
    "Lists that could not be read, or were longer than what was read (cut_short: read the rest with watching::list-items::list), and why; the rest of the answer is still good.",
});
const leftOut = {
  finished: Schema.Int.annotate({
    description:
      "Finished since they were saved, says the history, or at any time when their service does not say when that was.",
  }),
  taken_off: Schema.Int.annotate({
    description:
      "Taken off here with watching::later::remove, and still on a service's own list.",
  }),
};

export const saveForLater = defineFunction({
  title: "Save for later",
  description:
    "Keeps a thing for later, of any service, with why and a place in the queue when given. Saving it again changes only what is given; one that was finished or taken off waits again.",
  error: HistoryUnavailable,
  id: "watching::later::save",
  input: Schema.Struct({
    item: Item.annotate({
      description: "The whole item, as a function of its service gave it.",
    }),
    place: optional(
      Schema.NullOr(Place),
      "Where in the queue, 1 for the next one to play and a number past the end for the last; null takes it out of the queue and leaves it on Later."
    ),
    why: optional(
      Schema.NullOr(Schema.NonEmptyString.check(Schema.isMaxLength(500))),
      "Why it is saved, in the person's words; null removes what was there."
    ),
  }),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    change: Schema.Literals(["saved", "changed", "unchanged"]),
    waiting: Waiting,
  }),
});

export const removeFromLater = defineFunction({
  title: "Remove from Later",
  description:
    "Takes a thing off Later and the queue. A service's own list keeps it, and it no longer shows here because of that.",
  error: HistoryUnavailable,
  id: "watching::later::remove",
  input: Schema.Struct({
    item: Item.annotate({
      description: "The whole item, as watching::later::list gave it.",
    }),
  }),
  keeps:
    "The line stays with its reason, and watching::later::save puts it back.",
  onBehalf: "nobody_else",
  output: Schema.Struct({
    was_kept_here: Schema.Boolean.annotate({
      description: "False when only a service's own list had it.",
    }),
  }),
});

export const listLater = defineFunction({
  title: "Show what's saved for later",
  description:
    "Everything that waits, each thing once: the queue in its order, then Later with the newest first, taking in every service's Watch Later and watchlists. What was finished since is left out. A whole show leaves only by hand.",
  error: HistoryUnavailable,
  id: "watching::later::list",
  input: Schema.Struct({
    accounts,
    limit: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 200, minimum: 1 })),
      "Most to return, 50 unless given."
    ),
    offset: optional(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      "How many to pass over, to read on; start again from 0 after changing anything."
    ),
    services,
  }),
  output: Schema.Struct({
    left_out: Schema.Struct(leftOut),
    problems,
    total: Schema.Int,
    waiting: Schema.Array(Waiting),
  }),
  readOnly: true,
});

/** One thing to play next, with what is known for choosing. */
export const Suggestion = Schema.Struct({
  ...Waiting.fields,
  progress: optional(
    Schema.Struct({
      at: Instant,
      fraction: Schema.optionalKey(Fraction),
      position_seconds: Schema.optionalKey(Seconds),
    }),
    "How far the last play of it got, when it was begun and not finished."
  ),
  show_so_far: optional(
    Schema.Struct({
      follows: Schema.Boolean.annotate({
        description:
          "True when it is the episode right after the last finished one, or the first of the next season.",
      }),
      last: Schema.Struct({
        at: Instant,
        episode: Schema.optionalKey(Schema.Int),
        season: Schema.optionalKey(Schema.Int),
        title: Schema.String,
      }),
    }),
    "For an episode of a show, told by the show's title, the person has finished episodes of: the last one, and whether this follows it."
  ),
  service_here: Schema.Boolean.annotate({
    description:
      "Whether a worker for its service runs on this engine; without one nothing here can open it.",
  }),
  not_out: optional(
    Schema.Boolean,
    "True when its service gives a release that is still to come. Only a queued one is given then; whether a stream is live now is not known here."
  ),
});
export type Suggestion = typeof Suggestion.Type;

export const playNext = defineFunction({
  title: "Suggest what to watch next",
  description:
    "A few things to play next, with what is known for choosing: the queue in its order, then Later with the newest first. It scores nothing and plays nothing.",
  error: HistoryUnavailable,
  id: "watching::next::list",
  input: Schema.Struct({
    accounts,
    item_kinds: optional(
      Schema.Array(ItemKind).check(Schema.isMinLength(1)),
      "Only these kinds, such as episode and movie."
    ),
    limit: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 50, minimum: 1 })),
      "Most to return, 10 unless given."
    ),
    most_seconds: optional(
      Seconds,
      "Only what can be finished in this time, counting what was played already; one of unknown length stays in."
    ),
    services,
  }),
  output: Schema.Struct({
    left_out: Schema.Struct({
      ...leftOut,
      not_out: Schema.Int.annotate({
        description: "On Later, with a release still to come.",
      }),
      other_kind: Schema.Int,
      too_long: Schema.Int,
    }),
    problems,
    suggestions: Schema.Array(Suggestion),
    total: Schema.Int.annotate({
      description: "How many there were to choose from before limit.",
    }),
  }),
  readOnly: true,
});
