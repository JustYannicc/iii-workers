/* oxlint-disable max-classes-per-file, no-redeclare -- the worker's failures are tagged classes callers import from one place; a schema and its type share a name. */
// What the worker offers: the books in the feeds, adding and removing one, bringing in files that
// are already in storage, and the feeds' addresses. The feeds themselves are http routes
// (src/routes.ts), read by podcast apps, not functions.

import { Marketplace, Purchase } from "audible/purchased-book";
import { serviceContract } from "connect/service-contract";
import * as Schema from "effect/Schema";
import { CallFailed, defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

/** What a call of Audible can fail with, from modules a console page can load too. */
const { Failure: AudibleFailure } = serviceContract({
  id: "audible",
  name: "Audible",
});

export const Asin = Schema.String.check(
  Schema.isPattern(/^[A-Z0-9]{10}$/u)
).annotate({
  description: "A book's ASIN, Audible's ten-character id, such as B0EXAMPLE1.",
});

/** An object in iii's storage worker. */
export const StoredFile = Schema.Struct({
  bucket: Schema.NonEmptyString,
  key: Schema.NonEmptyString,
});
export type StoredFile = typeof StoredFile.Type;

export const AudioFile = Schema.Struct({
  ...StoredFile.fields,
  bytes: Schema.Int,
  content_type: Schema.String.annotate({
    description: "Such as audio/mp4 or audio/mpeg.",
  }),
  duration_ms: Schema.optionalKey(Schema.Int),
  title: Schema.optionalKey(
    Schema.String.annotate({
      description: "A part's title, such as a chapter's.",
    })
  ),
});
export type AudioFile = typeof AudioFile.Type;

export const Chapter = Schema.Struct({
  length_ms: Schema.Int,
  start_ms: Schema.Int,
  title: Schema.String,
});

export const Book = Schema.Struct({
  added_at: Schema.String.annotate({
    description: "When it joined the feeds, ISO 8601.",
  }),
  asin: Asin,
  authors: Schema.Array(Schema.String),
  chapters: Schema.Array(Chapter).annotate({
    description: "Chapters inside a one-file book; empty for a book in parts.",
  }),
  cover: Schema.optionalKey(StoredFile),
  files: Schema.Array(AudioFile).annotate({
    description: "One episode each, in order: the whole book, or its parts.",
  }),
  narrators: Schema.Array(Schema.String),
  summary: Schema.optionalKey(Schema.String),
  title: Schema.String,
});
export type Book = typeof Book.Type;

/** A book as the feeds had it last, and whose copy it was: an imported one is nobody's. */
export const Kept = Schema.Struct({
  account: Schema.optionalKey(Schema.String),
  account_id: Schema.optionalKey(Schema.String),
  book: Book,
  marketplace: Schema.optionalKey(Marketplace),
});
export type Kept = typeof Kept.Type;

/** A book this worker knows of: in the feeds, being copied, or failed. */
export const Entry = Schema.Struct({
  account: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The Audible account the copy was made for, by its name in connect when it was made.",
    })
  ),
  account_id: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Connect's id of that account, which a rename keeps: a ready book is reused only for the same id and marketplace.",
    })
  ),
  asin: Asin,
  book: Schema.optionalKey(
    Book.annotate({
      description:
        "The book as the feeds have it, or had it last: one taken out keeps it, so that it can be put in again as it was.",
    })
  ),
  feed: Schema.optionalKey(
    Schema.String.annotate({
      description: "The book's own feed address, once ready.",
    })
  ),
  kept: Schema.optionalKey(
    Kept.annotate({
      description:
        "While another copy is under way or has failed: the book as the feeds had it before. After a failure audiobook-feed::books::add without an account puts it back; while the copy is under way, take the book out and add it again.",
    })
  ),
  marketplace: Schema.optionalKey(
    Marketplace.annotate({
      description:
        "The Audible marketplace the book is owned in; us unless saved.",
    })
  ),
  reason: Schema.optionalKey(
    Schema.String.annotate({ description: "Why the last copy failed." })
  ),
  status: Schema.Literals(["copying", "ready", "failed", "skipped"]).annotate({
    description:
      "copying: a copy is under way. ready: in the feeds. failed: the last copy failed, tried again at the next sync. skipped: taken out by a person, never copied again by the sync.",
  }),
  title: Schema.String,
  tried_at: Schema.optionalKey(Schema.String),
});
export type Entry = typeof Entry.Type;

const TokenId = Schema.String.annotate({
  description:
    "Which token the feed has: another with every token minted. It opens nothing and is not made from the token.",
});

/** Whether a feed has a token now, and which. */
export const FeedToken = Schema.Struct({
  has_token: Schema.Boolean.annotate({
    description:
      "Whether the feed has a token now. Minting another ends that one, for every app that uses it.",
  }),
  token_id: Schema.optionalKey(TokenId),
});

const { book: _book, kept: _kept, ...shortFields } = Entry.fields;

/**
 * A book as `audiobook-feed::books::list` answers it, with its own feed's token: without its files
 * and chapters, which make the answer for a whole library larger than an agent is given.
 */
export const ListedEntry = Schema.Struct({
  ...shortFields,
  ...FeedToken.fields,
  added_at: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "When it joined the feeds, ISO 8601. This, the authors, chapters and length are not there while a copy is under way or has failed.",
    })
  ),
  authors: Schema.optionalKey(Schema.Array(Schema.String)),
  chapters: Schema.optionalKey(
    Schema.Int.annotate({
      description:
        "How many chapters a one-file book has inside, or how many parts one in parts.",
    })
  ),
  length_ms: Schema.optionalKey(
    Schema.Int.annotate({ description: "How long it plays, when known." })
  ),
});
export type ListedEntry = typeof ListedEntry.Type;

const { feed: _feed, ...wholeFields } = Entry.fields;

/** A book as `audiobook-feed::books::get` answers it: its whole record, no address and no token. */
export const WholeEntry = Schema.Struct(wholeFields);
export type WholeEntry = typeof WholeEntry.Type;

/** From where the feeds' addresses open, by the privateAddress setting. */
export const Reach = Schema.Literals([
  "private_network",
  "this_machine",
  "nowhere",
]).annotate({
  description:
    "private_network: at the address the privateAddress setting names. this_machine: none is set, so only on the engine's own machine. nowhere: the one set is public, so nothing is served.",
});
export type Reach = typeof Reach.Type;

/** An Audible marketplace a book is owned in. */
export type BookMarketplace = typeof Marketplace.Type;

export class NotInFeed extends Schema.TaggedError<NotInFeed>()("NotInFeed", {
  asin: Schema.String,
}) {
  override get message() {
    return `${this.asin} is not in the feeds: add it with audiobook-feed::books::add`;
  }
}

export class CopyFailed extends Schema.TaggedError<CopyFailed>()("CopyFailed", {
  asin: Schema.String,
  reason: Schema.String,
}) {
  override get message() {
    return `${this.asin} could not be copied: ${this.reason}`;
  }
}

/** A file named for import that storage does not hold, or not readable. */
export class MissingFile extends Schema.TaggedError<MissingFile>()(
  "MissingFile",
  {
    bucket: Schema.String,
    key: Schema.String,
  }
) {
  override get message() {
    return `storage has no ${this.bucket}/${this.key}`;
  }
}

/** Storage did not say whether it has a file named for import: nothing was changed. */
export class StorageSilent extends Schema.TaggedError<StorageSilent>()(
  "StorageSilent",
  { bucket: Schema.String, code: Schema.String, key: Schema.String }
) {
  override get message() {
    return `storage did not say whether it has ${this.bucket}/${this.key} (${this.code}), so nothing was changed`;
  }
}

/** A bucket the person has not named for imports: nothing in it was looked at. */
export class OtherBucket extends Schema.TaggedError<OtherBucket>()(
  "OtherBucket",
  { bucket: Schema.String, setting: Schema.Literal("importBuckets") }
) {
  override get message() {
    return `books are not imported from the bucket ${this.bucket}: only the person can add it, to the ${this.setting} setting`;
  }
}

/** The book is in the feeds, or a copy of it is under way: nothing was changed. */
export class AlreadyInFeed extends Schema.TaggedError<AlreadyInFeed>()(
  "AlreadyInFeed",
  { asin: Schema.String }
) {
  override get message() {
    return `${this.asin} is in the feeds or being copied, and importing it again would lose what is kept of it: take it out with audiobook-feed::books::remove first`;
  }
}

/** A stored file named for import that is not what a feed serves: nothing was changed. */
export class WrongFile extends Schema.TaggedError<WrongFile>()("WrongFile", {
  bucket: Schema.String,
  content_type: Schema.String,
  key: Schema.String,
  wanted: Schema.Literals(["audio", "image"]),
}) {
  override get message() {
    return `${this.bucket}/${this.key} is ${this.content_type}, not ${this.wanted === "audio" ? "audio" : "an image"}: a feed serves nothing else`;
  }
}

export const listBooks = defineFunction({
  title: "List books in the feeds",
  description:
    "Lists the books in the audiobook feeds and those being copied, failed or taken out, in the order of their ASINs, with each ready book's feed address. Answers 50 at a time unless limit is given: while next_cursor is not null there are more. audiobook-feed::books::get has one book's files, chapters, narrators and summary.",
  id: "audiobook-feed::books::list",
  input: Schema.Struct({
    cursor: Schema.optionalKey(
      Asin.annotate({
        description: "next_cursor of the last answer, for the books after it.",
      })
    ),
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate(
        { description: "Most books to return, 50 unless given." }
      )
    ),
  }),
  output: Schema.Struct({
    books: Schema.Array(ListedEntry),
    library_feed: Schema.String.annotate({
      description:
        "The feed with every ready book. A podcast app adds it with the library feed's token (audiobook-feed::feeds::mint).",
    }),
    library_token: FeedToken,
    next_cursor: Schema.NullOr(Asin).annotate({
      description: "Pass it as cursor for the next books; null on the last.",
    }),
    reach: Reach,
    total: Schema.Int.annotate({
      description: "How many books there are in all, on every page together.",
    }),
  }),
  readOnly: true,
});

export const getBook = defineFunction({
  title: "Show a book in the feeds",
  description:
    "Reads one book of the feeds whole: its files, the chapters inside, its cover, narrators and summary, and the book kept beside a copy under way or failed. Its feed's address is in audiobook-feed::books::list.",
  error: NotInFeed,
  id: "audiobook-feed::books::get",
  input: Schema.Struct({ asin: Asin }),
  output: WholeEntry,
  readOnly: true,
});

export const addBook = defineFunction({
  title: "Add a book to the feeds",
  description:
    "Copies one book the person owns on Audible into storage and puts it in the feeds. One that was taken out comes back as it was, without a new copy, while its files are in storage and no other copy or import has replaced it; naming another account copies it from there instead. Takes minutes for a long book: it answers status copying after wait_seconds, and the same call again joins the copy under way. Don't repeat it for an imported book that is in the feeds: that copies it from Audible and replaces the import.",
  error: Schema.Union([CopyFailed, CallFailed]),
  id: "audiobook-feed::books::add",
  // Copies the person's own book into their own storage and feeds: it costs nothing and reaches
  // nobody. An agent's call still waits for the person where the gate puts it in always_ask.
  onBehalf: "nobody_else",
  input: takesOnly(
    Schema.Struct({
      account: Schema.optionalKey(
        Schema.String.annotate({
          description:
            "The Audible account. Unless given: for a book that was taken out or failed, the one it was copied for; else the account setting.",
        })
      ),
      asin: Asin,
      marketplace: Schema.optionalKey(
        Marketplace.annotate({
          description:
            "The marketplace the book is owned in, from its library item; the one saved with the book for that account, else the book's, else us.",
        })
      ),
      wait_seconds: Schema.optionalKey(
        Schema.Int.check(Schema.isBetween({ maximum: 600, minimum: 0 }))
      ),
    })
  ),
  output: Entry,
});

export const removeBook = defineFunction({
  title: "Take a book out of the feeds",
  description:
    "Takes a book out of the feeds, and the sync does not copy it again. Its files stay in storage, and what the feeds had of it stays on its record, which the answer hands back: audiobook-feed::books::add puts it in again as it was, an imported one too, until another copy or import replaces it. A copy under way ends without putting it back.",
  error: Schema.Union([NotInFeed, CallFailed]),
  id: "audiobook-feed::books::remove",
  keeps:
    "Its files stay in storage and the book on its record, and audiobook-feed::books::add puts it in again as it was.",
  onBehalf: "nobody_else",
  input: takesOnly(
    Schema.Struct({
      asin: Asin,
    })
  ),
  output: Entry,
});

export const importBook = defineFunction({
  title: "Add a book from storage",
  description:
    "Puts a book whose audio is already in storage into the feeds, without Audible: for files brought over from another server, one file per book or one per chapter. Takes audio of any type, video/mp4, and a file stored without a type whose name ends as audio does (.mp3, .m4b, …); the cover is an image. Refuses a book that is in the feeds already or being copied, any other file, and any bucket but those the importBuckets setting names. A book that was taken out, or kept beside a copy that failed, is replaced, and handed back as before.",
  error: Schema.Union([
    AlreadyInFeed,
    MissingFile,
    OtherBucket,
    StorageSilent,
    WrongFile,
    CallFailed,
  ]),
  id: "audiobook-feed::books::import",
  onBehalf: "nobody_else",
  input: takesOnly(
    Schema.Struct({
      added_at: Schema.optionalKey(
        Schema.String.check(
          Schema.isPattern(
            // Days that exist, 29 February in leap years only: what reads a date turns any other
            // into another day, or into none.
            /^(?:\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\d|30)|02-(?:0[1-9]|1\d|2[0-8]))|(?:\d{2}(?:0[48]|[2468][048]|[13579][26])|(?:[02468][048]|[13579][26])00)-02-29)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?Z$/u
          )
        ).annotate({
          description:
            "When the book joined the feeds it comes from, in UTC such as 2026-01-31T00:00:00Z: its episodes keep those dates, so an old book is not listed as new. Unless given, the date it had if it was in these feeds before, else now.",
        })
      ),
      asin: Asin,
      authors: Schema.optionalKey(Schema.Array(Schema.String)),
      chapters: Schema.optionalKey(Schema.Array(Chapter)),
      cover: Schema.optionalKey(StoredFile),
      files: Schema.NonEmptyArray(
        Schema.Struct({
          ...StoredFile.fields,
          duration_ms: Schema.optionalKey(Schema.Int),
          title: Schema.optionalKey(Schema.String),
        })
      ),
      narrators: Schema.optionalKey(Schema.Array(Schema.String)),
      summary: Schema.optionalKey(Schema.String),
      title: Schema.NonEmptyString,
    })
  ),
  output: Schema.Struct({
    ...Entry.fields,
    before: Schema.optionalKey(
      Book.annotate({
        description:
          "The book as the feeds had it before under this ASIN, taken out or kept beside a copy that failed, which this one replaces. To import it again, leave out bytes and content_type of each file.",
      })
    ),
  }),
});

export const sync = defineFunction({
  title: "Copy new books now",
  description:
    "Copies what is due now: books whose copy is under way and failed ones after an hour, each only for the account and marketplace it was started for, and, when the copy setting is all, every book in the account's Audible library not yet copied for that account and marketplace. What the schedule runs. Answers when every copy has started, not finished.",
  error: Schema.Union([CallFailed, AudibleFailure]),
  id: "audiobook-feed::sync",
  // The person's copy setting is the standing yes for what it copies; an agent's call still
  // waits for the person where the gate puts it in always_ask.
  onBehalf: "nobody_else",
  input: takesOnly(Schema.Struct({})),
  output: Schema.Struct({
    started: Schema.Array(Asin),
    already: Schema.Int.annotate({
      description: "Books ready in the feeds.",
    }),
    skipped: Schema.Int,
  }),
});

/** The observation `audible::on-purchase` hands this worker: the event as its `input`. */
export const onNewBook = defineFunction({
  title: "Copy a book just bought",
  callerBound: true,
  description:
    "Copies a book Audible says was just bought into the feeds, when the copy setting is new or all. Observes audible::on-purchase; agents do not call it.",
  id: "audiobook-feed::on-new-book",
  onBehalf: "nobody_else",
  // Left open, unlike the writes above: audible's event may grow a field this worker does not know.
  input: Schema.Struct({ input: Purchase }),
  output: Schema.Struct({ started: Schema.Boolean }),
  // Not private: the engine refuses to deliver an observation to a private function. Its handler
  // acts only on an activation of the feed's own observer (src/books.ts), so a direct call copies
  // nothing; denying it to agents is a second lock.
});

const feed = Schema.Struct({
  asin: Schema.optionalKey(
    Asin.annotate({
      description: "One book's feed; the library's unless given.",
    })
  ),
});

/** The feed has a token and `replace` was not asked for: nothing was changed. */
export class FeedHasToken extends Schema.TaggedError<FeedHasToken>()(
  "FeedHasToken",
  { feed: Schema.String }
) {
  override get message() {
    return `the feed ${this.feed} has a token already, and a new one ends it for every app that uses it: pass replace: true to replace it`;
  }
}

export const mintToken = defineFunction({
  title: "Make a new feed address",
  description:
    "Mints a token for one feed, the library's unless a book is named, and returns it this once: the person adds the feed in their podcast app with it. Only its hash is kept, so it is never shown again. A feed that has a token refuses with FeedHasToken unless replace is true, which ends the one before. For a person to call: agents are denied it.",
  error: FeedHasToken,
  id: "audiobook-feed::feeds::mint",
  input: takesOnly(
    Schema.Struct({
      ...feed.fields,
      replace: Schema.optionalKey(
        Schema.Boolean.annotate({
          description:
            "true: end the token the feed has, for every app that uses it, and mint another.",
        })
      ),
    })
  ),
  // An observer is handed what the call returned, and this returns a token.
  observable: false,
  returnsCredential:
    "The person adding a feed to their podcast app: the token opens their books.",
  output: Schema.Struct({
    address: Schema.String.annotate({
      description:
        "The feed's address, to add with the token as the password (any username).",
    }),
    feed: Schema.String.annotate({
      description: "library, or the book's ASIN.",
    }),
    token: Schema.String,
    token_id: TokenId,
    with_token: Schema.String.annotate({
      description:
        "The address with the token in it, for an app that takes only an address.",
    }),
  }),
});

export const revokeToken = defineFunction({
  title: "Revoke a feed address",
  description:
    "Revokes one feed's token, the library's unless a book is named: that feed opens for nobody until a new token is minted. Other feeds keep theirs.",
  id: "audiobook-feed::feeds::revoke",
  input: takesOnly(feed),
  output: Schema.Struct({
    feed: Schema.String,
    revoked: Schema.Boolean.annotate({
      description: "Whether the feed had a token.",
    }),
  }),
});
