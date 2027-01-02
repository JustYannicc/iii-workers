/* oxlint-disable max-classes-per-file, no-redeclare -- the layer's failures are one-line tagged classes callers import from one place; a schema and its type share a name. */
// What the watching layer offers. Two halves:
//  - the router: the person's lists, subscriptions, what is new and progress, across every
//    service that serves `<service>::watching::…` (provider.ts), in one shape;
//  - the history: plays kept in the engine's database, written by every service, read and
//    corrected here, and raised as watching::on-watch.
// A service worker imports `providerContracts` from here to sit behind it.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import { NoProvider } from "./errors.ts";
import { whoseItem } from "./provider-contracts.ts";
import { MAY_SERVE, OPERATIONS } from "./provider.ts";
import {
  Entry,
  Instant,
  Item,
  ItemId,
  List,
  NextCursor,
  NotOffered,
  NotPossible,
  optional,
  Problem,
  Progress,
  Seconds,
  ServiceFailed,
  ServiceId,
  Subscription,
} from "./shapes.ts";

export {
  Began,
  Entry,
  Fraction,
  Instant,
  Intent,
  Item,
  ItemId,
  ItemKind,
  List,
  ListKind,
  NextCursor,
  NotOffered,
  NotPossible,
  Play,
  Problem,
  ProblemCode,
  Progress,
  ProviderFailure,
  Seconds,
  ServiceFailed,
  ServiceId,
  Subscription,
  SubscriptionKind,
  optional,
} from "./shapes.ts";

export {
  HistoryUnavailable,
  NoProvider,
  NoSuchPlay,
  NotThatPlay,
} from "./errors.ts";
export { NeedsPersonApproval } from "person-approval/contract";
export { asServiceFailed, providerFailures } from "./failures.ts";
export {
  Change,
  correct,
  Correctable,
  describeForget,
  forget,
  getPlay,
  importHistory,
  listHistory,
  onWatch,
  record,
  Source,
  WatchChange,
  WatchEvent,
} from "./history.contracts.ts";
export {
  Archive,
  ArchiveName,
  importArchive,
  listArchives,
  listRatings,
  Rating,
  removeArchive,
} from "./archive.contracts.ts";
export {
  addToOwnList,
  ownListItems,
  ownLists,
  ownVersion,
  removeFromOwnList,
} from "./own-lists.contracts.ts";
export {
  listLater,
  playNext,
  removeFromLater,
  saveForLater,
  Suggestion,
  Waiting,
} from "./later.contracts.ts";
export {
  getAvailability,
  listRequests,
  recordRequest,
  Release,
  Request,
  withdrawRequest,
} from "./standing.contracts.ts";
export type { ConnectLike } from "./failures.ts";
export {
  CONTRACT_VERSION,
  OPERATIONS,
  parseProviderId,
  providerContracts,
  versionLive,
} from "./provider.ts";
export type { Operation, ProviderContracts } from "./provider.ts";

const One = Schema.Union([NotOffered, NotPossible, ServiceFailed, NoProvider]);

const account = optional(
  Schema.NonEmptyString,
  "The connected account's name; the service's default account unless given."
);
const accounts = optional(
  Schema.Record(
    Schema.String,
    Schema.Array(Schema.NonEmptyString).check(Schema.isMinLength(1))
  ),
  'Which connected accounts to ask per service, such as {"plex": ["home", "parents"]}; otherwise the accounts each service suggests, or its default account.'
);
/** Where a page of a call to several services came from: the service, or service/account. */
const sourceName = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9-]*(?:\/.+)?$/u, {
    message:
      "this key names no service: write service or service/account, as next_cursors has it",
  })
);
const cursors = optional(
  // Checked on every key, not by the record's own keys: those would leave another out without a word.
  Schema.Record(Schema.String, Schema.String).check(
    Schema.isMinProperties(1, {
      message:
        "nothing to read on from: an answer with empty next_cursors was the last page; leave cursors out for the first",
    }),
    Schema.isPropertyNames(sourceName)
  ),
  "next_cursors from the previous answer, to read on where each service stopped. With cursors, only the sources they name are asked, whatever services and accounts say; a call with a key that cannot name a service (service or service/account) is refused, and so is one without any: leave cursors out for the first page."
);
const nextCursors = Schema.Record(Schema.String, Schema.String).annotate({
  description:
    'Where each source stopped, keyed by service or service/account, such as {"plex/parents": "…"}; pass it back as cursors to read on; empty means that no source that answered has more. A source with more has a cut_short problem; an entry without one is a cursor given that its source did not answer this time (see problems): read on from it later, or drop it.',
});
const services = optional(
  Schema.Array(ServiceId),
  "Only these services; every service on the engine that offers it unless given."
);
const cursor = optional(Schema.String, "next_cursor from the previous page.");
const limit = optional(
  Schema.Int.check(Schema.isBetween({ maximum: 200, minimum: 1 })),
  "Most to return, 50 unless given."
);
const problems = Schema.Array(Problem).annotate({
  description:
    "Services that could not answer, and why; the rest of the answer is still good.",
});

/** In an answer from one service, which fails as a whole when it gives nothing. */
const leftOut = Schema.Array(Problem).annotate({
  description:
    "What the service could not give of this, and why; the rest of the answer is still good.",
});

/** What the service says once it was asked to change something. */
export const WriteCheck = Schema.Struct({
  holds: Schema.Literals(["yes", "no", "unknown"]).annotate({
    description:
      "Whether the service has it as asked: yes, no (it answered something else, see progress), or unknown when it could not be read back, see why.",
  }),
  progress: optional(Progress, "What the service answered."),
  why: optional(Schema.String, "Why it could not be read back."),
});
export type WriteCheck = typeof WriteCheck.Type;

export const listServices = defineFunction({
  title: "List watching services",
  description:
    "The watching services on this engine and what each can do through this layer.",
  id: "watching::services::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    services: Schema.Array(
      Schema.Struct({
        operations: Schema.Array(
          Schema.Literals([...OPERATIONS, ...MAY_SERVE])
        ),
        version: Schema.NullOr(Schema.Int).annotate({
          description:
            "The contract version the service speaks; null when it does not say. Only those on the layer's own version are called.",
        }),
        service: ServiceId,
      })
    ),
  }),
  readOnly: true,
});

export const listLists = defineFunction({
  title: "List your lists",
  description:
    "The person's lists on every watching service: Watch Later, watchlists, playlists, On Deck and continue watching.",
  id: "watching::lists::list",
  input: Schema.Struct({ accounts, cursors, limit, services }),
  output: Schema.Struct({
    lists: Schema.Array(List),
    next_cursors: nextCursors,
    problems,
  }),
  readOnly: true,
});

export const listListItems = defineFunction({
  title: "Show what's on a list",
  description: "The items on one of the person's lists, in the list's order.",
  error: One,
  id: "watching::list-items::list",
  input: Schema.Struct({
    account,
    cursor,
    limit,
    list: Schema.NonEmptyString.annotate({
      description: "The list's id from watching::lists::list.",
    }),
    service: ServiceId,
  }),
  output: Schema.Struct({
    account: Schema.String.annotate({
      description: "The connected account read through.",
    }),
    entries: Schema.Array(Entry),
    next_cursor: NextCursor,
    problems: leftOut,
  }),
  readOnly: true,
});

const listChange = {
  account,
  ...whoseItem,
  item_id: ItemId,
  list: Schema.NonEmptyString.annotate({
    description: "The list's id from watching::lists::list.",
  }),
  service: ServiceId,
};

export const addToList = defineFunction({
  title: "Add to a list",
  description:
    "Puts an item on one of the person's lists in the service itself.",
  error: One,
  id: "watching::list-items::add",
  input: takesOnly(Schema.Struct(listChange)),
  onBehalf: "nobody_else",
  output: Schema.Struct({}),
});

export const removeFromList = defineFunction({
  title: "Remove from a list",
  description:
    "Takes an item off one of the person's lists in the service itself.",
  error: One,
  id: "watching::list-items::remove",
  input: takesOnly(Schema.Struct(listChange)),
  keeps:
    "The item can be put on the list again; a list the service fills itself fills again as the person watches.",
  onBehalf: "nobody_else",
  output: Schema.Struct({}),
});

export const listSubscriptions = defineFunction({
  title: "List what you follow or pay for",
  description:
    "What the person follows, subscribes to or pays for, on every watching service: channels, streamers, creators, memberships.",
  id: "watching::subscriptions::list",
  input: Schema.Struct({ accounts, cursors, limit, services }),
  output: Schema.Struct({
    next_cursors: nextCursors,
    problems,
    subscriptions: Schema.Array(Subscription),
  }),
  readOnly: true,
});

export const listReleases = defineFunction({
  title: "List what's new",
  description:
    "What came out since a moment from everything the person follows, newest first, across every watching service.",
  id: "watching::releases::list",
  input: Schema.Struct({ accounts, cursors, limit, services, since: Instant }),
  output: Schema.Struct({
    items: Schema.Array(Item),
    next_cursors: nextCursors,
    problems,
  }),
  readOnly: true,
});

export const getProgress = defineFunction({
  title: "Show how far you got",
  description:
    "How far the person got in these items, as the service keeps it.",
  error: One,
  id: "watching::progress::get",
  input: Schema.Struct({
    account,
    item_ids: Schema.Array(ItemId).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(100)
    ),
    service: ServiceId,
  }),
  output: Schema.Struct({
    account: Schema.String.annotate({
      description: "The connected account read through.",
    }),
    progress: Schema.Array(Progress),
  }),
  readOnly: true,
});

export const setProgress = defineFunction({
  title: "Set how far you got",
  description:
    "Sets where the person stands in an item, in the service itself, and reads it back to say whether the service has it so.",
  error: One,
  id: "watching::progress::set",
  input: takesOnly(
    Schema.Struct({
      account,
      item_id: ItemId,
      position_seconds: Seconds,
      service: ServiceId,
    })
  ),
  onBehalf: "nobody_else",
  output: Schema.Struct({ check: WriteCheck }),
});

export const setWatched = defineFunction({
  title: "Mark as watched or not watched",
  description:
    "Marks an item watched or not watched in the service itself, and reads it back to say whether the service has it so. The history here is changed with watching::history::record or correct.",
  error: One,
  id: "watching::watched::set",
  input: takesOnly(
    Schema.Struct({
      account,
      item_id: ItemId,
      service: ServiceId,
      watched: Schema.Boolean,
    })
  ),
  onBehalf: "nobody_else",
  output: Schema.Struct({ check: WriteCheck }),
});
