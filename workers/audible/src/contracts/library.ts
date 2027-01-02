/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The person's library: what they own, how far they are in each, where they stopped, and the
// places they marked.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";
import {
  approvalLine,
  asked,
  cut,
  cutSized,
  line,
  nothing,
  own,
  takesOnly,
} from "person-approval/line";
import type { Said } from "person-approval/line";

import {
  account,
  Asin,
  Book,
  Failure,
  Marketplace,
  marketplace,
  optional,
  paging,
  Refusal,
} from "./shapes.ts";
import type { Plan } from "./shapes.ts";

export const LibraryItem = Schema.Struct({
  ...Book.fields,
  finished: Schema.Boolean,
  kind: Schema.Literals(["owned", "plus", "free"]).annotate({
    description:
      "owned: bought, with a credit or money. plus: borrowed from the Plus catalogue while the membership lasts. free: a free title or podcast.",
  }),
  marketplace: Marketplace.annotate({
    description:
      "The marketplace it is in the library of: download, return or read it again there.",
  }),
  percent_complete: Schema.optionalKey(Schema.Finite),
  purchased_at: Schema.optionalKey(
    Schema.String.annotate({ description: "ISO 8601." })
  ),
  returnable: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Whether Audible still takes it back for a credit or a refund.",
    })
  ),
  seconds_left: Schema.optionalKey(Schema.Int),
});
export type LibraryItem = typeof LibraryItem.Type;

export const listLibrary = defineFunction({
  title: "List your books",
  description:
    "Lists the books in the person's Audible library, newest purchase first, with how far they are in each and the marketplace each is in. Without a marketplace it reads every marketplace the account reaches and merges them; page and limit then apply in each marketplace, so a page holds up to limit items from each. One page is rarely the whole library: next_page says that more books may follow, cut_off that some may be missing which no page has. Pre-orders are not in it until they are released: audible::orders::list has them.",
  error: Failure,
  id: "audible::library::list",
  input: Schema.Struct({
    account,
    marketplace: optional(
      Marketplace,
      "Only this marketplace's library; every marketplace the account reaches unless given."
    ),
    ...paging,
    status: optional(
      Schema.Literals(["all", "finished", "unfinished"]),
      "Only these, reading on through the library until the page is full; all unless given."
    ),
  }),
  output: Schema.Struct({
    items: Schema.Array(LibraryItem),
    left_out: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          marketplace: Marketplace,
          reason: Schema.String,
          status: Schema.Int.annotate({
            description: "The HTTP status Audible answered with.",
          }),
        })
      ).annotate({
        description:
          "Marketplaces that refused this call, so their books, if there are any, are not in items: say so to the person. The next call asks them again. Not there when none did.",
      })
    ),
    cut_off: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "True when books may be missing that no further page has: status finished or unfinished looks at the newest 2,500 books of a marketplace, and no list goes past page 1000. Another marketplace may still have a next_page. To miss none, read from page 1 without status, with limit 50, and go by each book's finished; else tell the person that some may be missing.",
      })
    ),
    next_page: Schema.optionalKey(
      Schema.Int.annotate({
        description:
          "There when a marketplace's page was full, so more books may follow: ask for this page too, with the same limit, before saying what the person owns or does not. The last one can be empty.",
      })
    ),
    total: Schema.optionalKey(
      Schema.Int.annotate({
        description: "How many the library holds, when Audible says.",
      })
    ),
  }),
  readOnly: true,
});

export const getLibraryItem = defineFunction({
  title: "Show a book you own",
  description:
    "Reads one book in the person's Audible library: whether it is theirs, how far they are, whether it can still be returned.",
  error: Failure,
  id: "audible::library::get",
  input: Schema.Struct({ account, asin: Asin, marketplace }),
  output: LibraryItem,
  readOnly: true,
});

export const Position = Schema.Struct({
  asin: Asin,
  position_ms: Schema.Int.annotate({
    description: "Where listening stopped, from the start of the book.",
  }),
  updated_at: Schema.optionalKey(Schema.String),
});

export const getPositions = defineFunction({
  title: "Show where you stopped listening",
  description:
    "Where the person stopped listening in each of up to 25 books, as their Audible app would resume. missing_positions gives each requested ASIN without a position and why.",
  error: Failure,
  id: "audible::progress::get",
  input: Schema.Struct({
    account,
    asins: Schema.Array(Asin).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(25)
    ),
    marketplace,
  }),
  output: Schema.Struct({
    missing_positions: Schema.Array(
      Schema.Struct({
        asin: Asin,
        reason: Schema.Literals([
          "not_saved",
          "unreadable",
          "not_returned",
        ]).annotate({
          description:
            "not_saved: Audible has no position, as for a book never opened. unreadable: its answer holds no usable position. not_returned: it did not answer for this book. Only the first says something about the person.",
        }),
      })
    ),
    positions: Schema.Array(Position),
  }),
  readOnly: true,
});

export const Mark = Schema.Struct({
  created_at: Schema.optionalKey(Schema.String),
  end_ms: Schema.optionalKey(
    Schema.Int.annotate({ description: "Where a clip ends." })
  ),
  kind: Schema.Literals(["bookmark", "note", "clip"]),
  note: Schema.optionalKey(Schema.String),
  position_ms: Schema.Int,
});

/** Why bookmarks wait: they live on another Amazon address than the API. */
export const BOOKMARKS_PLAN: Plan = {
  capability: "Reading a book's bookmarks, notes and clips",
  reason:
    "Audible keeps them at cde-ta-g7g.amazon.com, a second address that takes the same sign-in, and connect sends an account's token to one address per service.",
  route:
    "connect sending the Audible sign-in to that second address too (Needs from Connect in this worker's pull request); the function's input and output stay as they are.",
};

export const listBookmarks = Object.assign(
  defineFunction({
    title: "List bookmarks (not offered)",
    description: `Lists the bookmarks, notes and clips the person made in one book. Not possible yet: ${BOOKMARKS_PLAN.reason} It fails with NotOffered, naming the route.`,
    error: Refusal,
    id: "audible::bookmarks::list",
    input: Schema.Struct({ account, asin: Asin }),
    output: Schema.Struct({ marks: Schema.Array(Mark) }),
    readOnly: true,
  }),
  { plan: BOOKMARKS_PLAN }
);

export const Order = Schema.Struct({
  asins: Schema.Array(Asin),
  ordered_at: Schema.String,
  preorder: Schema.Boolean.annotate({
    description: "Ordered before release and not released yet.",
  }),
  marketplace: Marketplace.annotate({
    description: "The marketplace it was ordered in.",
  }),
  state: Schema.String.annotate({
    description: "Audible's own state for the order, as given.",
  }),
});

export const listOrders = defineFunction({
  title: "List your orders",
  description:
    "Lists the person's Audible orders in one marketplace (us unless given), including pre-orders before release. history_window says roughly how far back Audible lists orders.",
  error: Failure,
  id: "audible::orders::list",
  input: Schema.Struct({
    account,
    marketplace,
    preorders: optional(Schema.Boolean, "Only pre-orders not released yet."),
  }),
  output: Schema.Struct({
    history_window: Schema.Literal("about the last six months"),
    orders: Schema.Array(Order),
  }),
  readOnly: true,
});

/** Why setting the position waits: Audible wants the book's content reference with it. */
export const POSITION_PLAN: Plan = {
  capability: "Setting where listening stopped in a book",
  reason:
    "Audible's apps send the position with the book's content reference (acr), which only a download licence carries, and licence requests are rationed per account.",
  route:
    "the acr kept with each copy audible::book::download makes, sent with PUT /1.0/lastpositions/{asin}; for a book never copied, one licence request first.",
};

export const setPosition = Object.assign(
  defineFunction({
    title: "Set where you stopped (not offered)",
    description: `Sets where listening stopped in a book, as the person's Audible apps will resume. Not possible yet: ${POSITION_PLAN.reason} It fails with NotOffered, naming the route.`,
    error: Refusal,
    guard: {
      facts: ({ account: named }) => ({
        effect: "write",
        ...(named === undefined ? {} : { account: named }),
      }),
    },
    id: "audible::progress::set",
    onBehalf: "nobody_else",
    refuses: POSITION_PLAN.reason,
    input: takesOnly(
      Schema.Struct({
        account,
        asin: Asin,
        position_ms: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      })
    ),
    output: Position,
  }),
  { plan: POSITION_PLAN }
);

/** Why collections wait: the API has them, and they are not built yet. */
export const COLLECTIONS_PLAN: Plan = {
  capability: "Reading and filling the person's collections",
  reason:
    "Audible's app API has collections (/1.0/collections), and this worker does not read or change them yet.",
  route:
    "GET /1.0/collections and /1.0/collections/{id}/items, POST to add a book, through connect like every other call.",
};

export const Collection = Schema.Struct({
  asins: Schema.Array(Asin),
  id: Schema.String,
  name: Schema.String,
});

export const listCollections = Object.assign(
  defineFunction({
    title: "List collections (not offered)",
    description: `Lists the person's Audible collections with the books in each. Not possible yet: ${COLLECTIONS_PLAN.reason} It fails with NotOffered, naming the route.`,
    error: Refusal,
    id: "audible::collections::list",
    input: Schema.Struct({ account }),
    output: Schema.Struct({ collections: Schema.Array(Collection) }),
    readOnly: true,
  }),
  { plan: COLLECTIONS_PLAN }
);

export const addToCollection = Object.assign(
  defineFunction({
    title: "Add to a collection (not offered)",
    description: `Puts a book into one of the person's Audible collections. Not possible yet: ${COLLECTIONS_PLAN.reason} It fails with NotOffered, naming the route.`,
    error: Refusal,
    id: "audible::collections::add",
    onBehalf: "nobody_else",
    refuses: COLLECTIONS_PLAN.reason,
    input: takesOnly(
      Schema.Struct({
        account,
        asin: Asin,
        collection: Schema.NonEmptyString.annotate({
          description: "The collection's id.",
        }),
      })
    ),
    output: Collection,
  }),
  { plan: COLLECTIONS_PLAN }
);

const writes = {
  facts: ({ account: named }: { readonly account?: string | undefined }) => ({
    effect: "write" as const,
    ...(named === undefined ? {} : { account: named }),
  }),
};

/** Why marking a book finished waits: which request the apps send for it is not known yet. */
export const FINISHED_PLAN: Plan = {
  capability: "Marking a book finished, or not finished",
  reason:
    "Audible's apps do it through their API, and which request they send for it is not documented by any client yet.",
  route:
    "the apps' request, once read from a capture of the app, through connect like every other call.",
};

export const markFinished = Object.assign(
  defineFunction({
    title: "Mark a book as finished (not offered)",
    description: `Marks a book in the person's library finished, or not finished. Not possible yet: ${FINISHED_PLAN.reason} It fails with NotOffered, naming the route.`,
    error: Refusal,
    guard: writes,
    id: "audible::library::mark-finished",
    onBehalf: "nobody_else",
    refuses: FINISHED_PLAN.reason,
    input: takesOnly(
      Schema.Struct({
        account,
        asin: Asin,
        finished: Schema.Boolean,
      })
    ),
    output: Schema.Struct({ asin: Asin, finished: Schema.Boolean }),
  }),
  { plan: FINISHED_PLAN }
);

/** Why rating waits: the API Audible's apps use for it is not known yet. */
export const RATING_PLAN: Plan = {
  capability: "Rating a book, and reviewing it",
  reason:
    "Audible's apps rate through their API, and which request they send for it is not documented by any client yet.",
  route:
    "the apps' request, once read from a capture of the app, through connect like every other call.",
};

const stars = (of: Said, given: number | undefined) =>
  given === undefined ? nothing : line`, ${of} ${given}`;

/** The input of rateBook, and the line the person reads. */
export const rating = asked(
  Schema.Struct({
    account,
    asin: Asin,
    overall: Schema.Int.check(Schema.isBetween({ maximum: 5, minimum: 1 })),
    performance: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 5, minimum: 1 }))
    ),
    review: Schema.optionalKey(Schema.NonEmptyString),
    story: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 5, minimum: 1 }))
    ),
    title: Schema.NonEmptyString.annotate({
      description: "The book's title, from audible::library::get.",
    }),
  }),
  ({ account: named, asin, overall, performance, review, story, title }) =>
    approvalLine(
      line`Rate ${cut(title)} on Audible ${overall} of 5${stars(own("performance"), performance)}${stars(own("story"), story)}${review === undefined ? nothing : line`, with the review ${cutSized(review)}`}: other customers can read it`,
      { account: named, id: asin }
    )
);

export const rateBook = Object.assign(
  defineFunction({
    title: "Rate a book (not offered)",
    description: `Rates a book the person owns, overall, for the performance and for the story, with an optional review. Not possible yet: ${RATING_PLAN.reason} It fails with NotOffered, naming the route.`,
    approvalDescribe: describeId({ id: "audible::book::rate" }),
    error: Schema.Union([...Refusal.members, NeedsPersonApproval]),
    guard: writes,
    id: "audible::book::rate",
    // Other customers read it.
    onBehalf: "sends",
    refuses: RATING_PLAN.reason,
    input: rating.input,
    output: Schema.Struct({ asin: Asin }),
  }),
  { plan: RATING_PLAN }
);
export const describeRating = describeContract({
  ...rateBook,
  input: rating.described,
});

/** Why Plus titles wait: the API has them, and they are not built yet. */
export const PLUS_PLAN: Plan = {
  capability:
    "Adding a title from the Plus catalogue to the library, and removing it",
  reason:
    "Audible's app API adds and removes them (PUT and DELETE /1.0/library/item), and this worker does not yet.",
  route:
    "PUT and DELETE /1.0/library/item through connect, as Libation's client sends them.",
};

export const addPlusTitle = Object.assign(
  defineFunction({
    title: "Add an included title (not offered)",
    description: `Adds a title the person's membership includes (audible::book::get says in_plus_catalog) to their library, while the membership lasts. Not possible yet: ${PLUS_PLAN.reason} It fails with NotOffered, naming the route.`,
    error: Refusal,
    guard: writes,
    id: "audible::plus::add",
    onBehalf: "nobody_else",
    refuses: PLUS_PLAN.reason,
    input: takesOnly(Schema.Struct({ account, asin: Asin })),
    output: Schema.Struct({ asin: Asin, in_library: Schema.Literal(true) }),
  }),
  { plan: PLUS_PLAN }
);

export const removePlusTitle = Object.assign(
  defineFunction({
    title: "Remove an included title (not offered)",
    description: `Takes a title of the Plus catalogue out of the person's library. Not possible yet: ${PLUS_PLAN.reason} It fails with NotOffered, naming the route.`,
    error: Refusal,
    guard: writes,
    id: "audible::plus::remove",
    keeps:
      "Only a title still in the catalogue is to be taken out, and it can be added again.",
    onBehalf: "nobody_else",
    // A title still in the catalogue can be added again; once built, one that left it is refused,
    // since nothing would bring it back.
    refuses: PLUS_PLAN.reason,
    input: takesOnly(Schema.Struct({ account, asin: Asin })),
    output: Schema.Struct({ asin: Asin, in_library: Schema.Literal(false) }),
  }),
  { plan: PLUS_PLAN }
);

export const createCollection = Object.assign(
  defineFunction({
    title: "Create a collection (not offered)",
    description: `Creates a collection in the person's Audible library. Not possible yet: ${COLLECTIONS_PLAN.reason} It fails with NotOffered, naming the route.`,
    error: Refusal,
    guard: writes,
    id: "audible::collections::create",
    onBehalf: "nobody_else",
    refuses: COLLECTIONS_PLAN.reason,
    input: takesOnly(
      Schema.Struct({
        account,
        description: Schema.optionalKey(Schema.String),
        name: Schema.NonEmptyString,
      })
    ),
    output: Collection,
  }),
  { plan: COLLECTIONS_PLAN }
);

export const removeFromCollection = Object.assign(
  defineFunction({
    title: "Remove from a collection (not offered)",
    description: `Takes a book out of one of the person's Audible collections. Not possible yet: ${COLLECTIONS_PLAN.reason} It fails with NotOffered, naming the route.`,
    error: Refusal,
    guard: writes,
    id: "audible::collections::remove",
    keeps:
      "The book stays in the library and can be put in the collection again.",
    onBehalf: "nobody_else",
    refuses: COLLECTIONS_PLAN.reason,
    input: takesOnly(
      Schema.Struct({
        account,
        asin: Asin,
        collection: Schema.NonEmptyString.annotate({
          description: "The collection's id.",
        }),
      })
    ),
    output: Collection,
  }),
  { plan: COLLECTIONS_PLAN }
);

/** Why listening statistics wait: the API has them, and they are not built yet. */
export const STATS_PLAN: Plan = {
  capability: "Reading the person's listening statistics",
  reason:
    "Audible's app API gives listening time by day and month (/1.0/stats/aggregates) and this worker does not read it yet.",
  route: "GET /1.0/stats/aggregates through connect, like every other read.",
};

export const getStats = Object.assign(
  defineFunction({
    title: "Show how long you listened",
    description: `Reads how long the person listened, by day or month, as the Audible app's statistics show. Not possible yet: ${STATS_PLAN.reason} It fails with NotOffered, naming the route.`,
    error: Refusal,
    id: "audible::stats::get",
    input: Schema.Struct({
      account,
      by: Schema.optionalKey(
        Schema.Literals(["day", "month"]).annotate({
          description: "month unless given.",
        })
      ),
    }),
    output: Schema.Struct({
      periods: Schema.Array(
        Schema.Struct({ listened_ms: Schema.Int, period: Schema.String })
      ),
    }),
    readOnly: true,
  }),
  { plan: STATS_PLAN }
);
