// What a service serves to sit behind the watching layer: up to twelve functions under
// `<service>::watching::…`, marked internal, which the layer finds by id the way iii's `judge`
// finds its providers, and `<service>::watching::version`, which says which version of this
// contract it speaks. A service serves the operations it does, and may serve one it does not,
// failing with NotOffered and the route that operation needs (or NotPossible), so a caller learns why.
//
//   import { providerContracts, versionLive } from "watching/backend";
//   const watching = providerContracts("example");
//   export const listsLive = implement(watching.lists, ...);
//   serve(listsLive, versionLive("example"), ...);
//
// Versions: an addition a backend may ignore (a new optional input field, a new optional output
// field, a new operation) keeps CONTRACT_VERSION; anything else raises it. The layer calls only
// services on its own version; one on an older version (or none) is reported as `backend_outdated`,
// one on a newer version as `layer_outdated`, and neither is called.
// Nothing here needs Node, so a backend with a page of its own imports its contracts from
// `watching/backend-contracts`.
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

import {
  Entry,
  Instant,
  ItemId,
  List,
  NextCursor,
  optional,
  Play,
  ProblemCode,
  Progress,
  ProviderFailure,
  Seconds,
  Subscription,
  Item,
  ServiceId,
} from "./shapes.ts";

const account = optional(
  Schema.NonEmptyString,
  "The connected account's name; the service's default account unless given."
);
const cursor = optional(Schema.String, "next_cursor from the previous page.");
const limit = optional(
  Schema.Int.check(Schema.isBetween({ maximum: 200, minimum: 1 })),
  "Most to return, 50 unless given."
);
const listId = Schema.NonEmptyString.annotate({
  description: "The list's id, from lists.",
});
const Done = Schema.Struct({});

/** Which item is meant, on a list holding those of several services: an id alone does not say. */
export const whoseItem = {
  item_account: optional(
    Schema.NonEmptyString,
    "The item's own account, as the list gives it; leave it out for an item that has none."
  ),
  item_service: optional(
    ServiceId,
    "The item's own service, as the list gives it, with item_account. Needed only on the lists the watching layer keeps itself, where several items share an id; a service's own lists do not read it."
  ),
};

/** The account a backend actually read through: the one asked for, or the service's default. */
const used = Schema.String.annotate({
  description:
    "The connected account the service read through: the one named, or the name of the service's default. With service and id, it says which thing each answer is.",
});

/** The version of this contract the layer speaks. */
export const CONTRACT_VERSION = 1;

/** The operations, by the last part of their id. */
export const OPERATIONS = [
  "lists::list",
  "list-items::list",
  "list-items::add",
  "list-items::remove",
  "subscriptions::list",
  "releases::list",
  "progress::get",
  "progress::set",
  "watched::set",
  "history::list",
] as const;

/** Extra operations the layer uses only where a service offers them. */
export const MAY_SERVE = ["items::find", "accounts::list"] as const;
export type Operation = (typeof MAY_SERVE | typeof OPERATIONS)[number];

/** How a service looked for a thing, so that finding nothing is not taken for more than it is. */
export const howLooked = {
  looked_in: Schema.NonEmptyString.annotate({
    description:
      "What was looked through, in words a person reads, such as the one server used of several.",
  }),
  looked_up: Schema.Boolean.annotate({
    description:
      "True when it was looked up by an id the service knows things by; false when only its title was searched, which misses it under another title.",
  }),
  more: optional(
    Schema.Literal(true),
    "The search reached a limit, so there may be copies it did not look at."
  ),
} as const;

/** Why a part of what was asked for is missing, when the service gave the rest. */
const incomplete = (what: string) =>
  optional(Schema.Struct({ code: ProblemCode, reason: Schema.String }), what);

const make = (service: string) => {
  const id = (operation: Operation) => `${service}::watching::${operation}`;
  const shared = { error: ProviderFailure, internal: true } as const;
  return {
    accounts: defineFunction({
      ...shared,
      description: `The connected ${service} accounts to read when a call names none, the default first.`,
      id: id("accounts::list"),
      input: Schema.Struct({}),
      output: Schema.Struct({ accounts: Schema.Array(Schema.NonEmptyString) }),
      readOnly: true,
    }),
    addToList: defineFunction({
      ...shared,
      description: `Puts an item on one of the person's ${service} lists. The watching layer calls it.`,
      id: id("list-items::add"),
      input: Schema.Struct({
        account,
        ...whoseItem,
        item_id: ItemId,
        list: listId,
      }),
      onBehalf: "nobody_else",
      output: Done,
    }),
    history: defineFunction({
      ...shared,
      description: `The plays ${service} remembers for the person, for watching::history::import.`,
      id: id("history::list"),
      input: Schema.Struct({
        account,
        cursor,
        limit,
        since: optional(Instant, "Only plays at or after this time."),
      }),
      output: Schema.Struct({
        account: used,
        incomplete: incomplete(
          "Why some of the person's plays are missing from this answer, when only a part of the service could be read."
        ),
        next_cursor: NextCursor,
        plays: Schema.Array(Play),
        skipped: optional(
          Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
          "Plays left out of this answer because the service gives too little to keep them, such as no time."
        ),
      }),
      readOnly: true,
    }),
    listItems: defineFunction({
      ...shared,
      description: `The items on one of the person's ${service} lists, in the list's order.`,
      id: id("list-items::list"),
      input: Schema.Struct({ account, cursor, limit, list: listId }),
      output: Schema.Struct({
        account: used,
        entries: Schema.Array(Entry),
        incomplete: incomplete(
          "Why some of the list's items are missing from this answer, when only a part of it could be read."
        ),
        next_cursor: NextCursor,
      }),
      readOnly: true,
    }),
    lists: defineFunction({
      ...shared,
      description: `The person's lists on ${service}: watch later, watchlist, playlists, what to continue.`,
      id: id("lists::list"),
      input: Schema.Struct({ account, cursor, limit }),
      output: Schema.Struct({
        account: used,
        incomplete: incomplete(
          "Why some of the person's lists are missing from this answer, when only a part of the service could be read."
        ),
        lists: Schema.Array(List),
        next_cursor: NextCursor,
      }),
      readOnly: true,
    }),
    progress: defineFunction({
      ...shared,
      description: `How far the person got in each of these ${service} items.`,
      id: id("progress::get"),
      input: Schema.Struct({
        account,
        item_ids: Schema.Array(ItemId).check(
          Schema.isMinLength(1),
          Schema.isMaxLength(100)
        ),
      }),
      output: Schema.Struct({
        account: used,
        progress: Schema.Array(Progress),
      }),
      readOnly: true,
    }),
    find: defineFunction({
      ...shared,
      description: `Whether ${service} has a thing another service or a catalogue names, taken only for an exact id and never for its name alone.`,
      id: id("items::find"),
      input: Schema.Struct({
        account,
        item: Item.annotate({
          description:
            "The thing looked for, of any service; its external_ids say which it is.",
        }),
      }),
      output: Schema.Struct({
        account: used,
        items: Schema.Array(Item).annotate({
          description: "The thing as the service has it, once per copy.",
        }),
        ...howLooked,
      }),
      readOnly: true,
    }),
    releases: defineFunction({
      ...shared,
      description: `What came out on ${service} since a moment, from what the person follows or subscribes to.`,
      id: id("releases::list"),
      input: Schema.Struct({ account, cursor, limit, since: Instant }),
      output: Schema.Struct({
        account: used,
        incomplete: incomplete(
          "Why some releases may be missing even after the last page."
        ),
        items: Schema.Array(Item),
        next_cursor: NextCursor,
        skipped: optional(
          Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
          "Sources the service would not show, left out of this answer."
        ),
      }),
      readOnly: true,
    }),
    removeFromList: defineFunction({
      ...shared,
      description: `Takes an item off one of the person's ${service} lists. The watching layer calls it.`,
      id: id("list-items::remove"),
      input: Schema.Struct({
        account,
        ...whoseItem,
        item_id: ItemId,
        list: listId,
      }),
      keeps:
        "The item can be put on the list again; a list the service fills itself fills again as the person watches.",
      onBehalf: "nobody_else",
      output: Done,
    }),
    setProgress: defineFunction({
      ...shared,
      description: `Sets where the person stands in a ${service} item.`,
      id: id("progress::set"),
      input: Schema.Struct({
        account,
        item_id: ItemId,
        position_seconds: Seconds,
      }),
      onBehalf: "nobody_else",
      output: Done,
    }),
    setWatched: defineFunction({
      ...shared,
      description: `Marks a ${service} item watched or not watched in the service itself.`,
      id: id("watched::set"),
      input: Schema.Struct({
        account,
        item_id: ItemId,
        watched: Schema.Boolean,
      }),
      onBehalf: "nobody_else",
      output: Done,
    }),
    version: defineFunction({
      description: `Which version of the watching layer's contract ${service} speaks.`,
      id: `${service}::watching::version`,
      input: Schema.Struct({}),
      internal: true,
      output: Schema.Struct({ version: Schema.Int }),
      readOnly: true,
    }),
    subscriptions: defineFunction({
      ...shared,
      description: `What the person follows, subscribes to or pays for on ${service}.`,
      id: id("subscriptions::list"),
      input: Schema.Struct({ account, cursor, limit }),
      output: Schema.Struct({
        account: used,
        incomplete: incomplete(
          "Why some of the subscriptions are missing from this answer, when only a part of the service could be read."
        ),
        next_cursor: NextCursor,
        subscriptions: Schema.Array(Subscription),
      }),
      readOnly: true,
    }),
  };
};

export type ProviderContracts = ReturnType<typeof make>;

const made = new Map<string, ProviderContracts>();

/** The contracts a service serves behind the layer, and the layer calls. */
export const providerContracts = (service: string): ProviderContracts => {
  const known = made.get(service);
  if (known !== undefined) {
    return known;
  }
  const contracts = make(service);
  made.set(service, contracts);
  return contracts;
};

/** Which operation a function id is, and whose: `plex::watching::lists::list` → plex, lists::list. */
export const parseProviderId = (
  functionId: string
): { service: string; operation: Operation } | undefined => {
  const { operation, service } =
    /^(?<service>[a-z][a-z0-9-]*)::watching::(?<operation>.+)$/u.exec(
      functionId
    )?.groups ?? {};
  const known = [...OPERATIONS, ...MAY_SERVE].find(
    (each) => each === operation
  );
  return service === undefined || known === undefined
    ? undefined
    : { operation: known, service };
};

/**
 * The contracts every backend serves, by the name `check:worker` reads for every layer:
 * providerContracts without what a service only may serve (`MAY_SERVE`).
 */
export const backendContracts = (service: string) => {
  const {
    accounts: _accounts,
    find: _find,
    ...served
  } = providerContracts(service);
  return served;
};
