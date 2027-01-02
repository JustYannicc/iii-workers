/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Archives: what another tracker kept, brought into the watch history once and named after it, so
// it can be told apart, brought in again without doubling, and taken out again exactly.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import { HistoryUnavailable } from "./errors.ts";
import { Instant, Item, ListKind, optional, Play } from "./shapes.ts";

/** The most of each kind one call takes. */
export const ARCHIVE_BATCH = 500;

export const ArchiveName = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9-]*$/u)
).annotate({
  description:
    "The archive's name, usually the tracker it came from, in lowercase letters, digits and hyphens.",
});

const Key = Schema.NonEmptyString.check(Schema.isPattern(/^[^|]+$/u));
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const batchOf = <S extends Schema.Top>(schema: S, description: string) =>
  optional(
    Schema.Array(schema).check(Schema.isMaxLength(ARCHIVE_BATCH)),
    description
  );

/** One play of an archive: a play that must carry the archive's own id for it. */
export const ArchivePlay = Schema.Struct({
  ...Play.fields,
  key: Key.annotate({
    description:
      "The archive's own id for this play. The same key brought in again is the same play.",
  }),
});
export type ArchivePlay = typeof ArchivePlay.Type;

export const Rating = Schema.Struct({
  item: Item,
  rated_at: optional(Instant, "When it was rated."),
  rating: Schema.Finite.check(
    Schema.isBetween({ maximum: 10, minimum: 0 })
  ).annotate({ description: "From 0 to 10, 10 the best." }),
});
export type Rating = typeof Rating.Type;

const ArchiveRating = Schema.Struct({
  ...Rating.fields,
  key: Key.annotate({ description: "The archive's own id for this rating." }),
});
export type ArchiveRating = typeof ArchiveRating.Type;

const ArchiveList = Schema.Struct({
  description: optional(Schema.String, "What the list is, in its words."),
  key: Key.annotate({ description: "The archive's own id for this list." }),
  kind: ListKind,
  name: Schema.NonEmptyString,
});
export type ArchiveList = typeof ArchiveList.Type;

const ArchiveEntry = Schema.Struct({
  added_at: optional(Instant, "When it was put on the list."),
  item: Item,
  list: Key.annotate({
    description: "The key of its list, given in this call or an earlier one.",
  }),
  position: Count.annotate({
    description: "Where it stands on the list, the first lowest.",
  }),
});
export type ArchiveEntry = typeof ArchiveEntry.Type;

const Brought = {
  already: Count.annotate({
    description: "Brought in before under the same key, and unchanged.",
  }),
  added: Count.annotate({ description: "Brought in now." }),
  updated: Count.annotate({
    description:
      "Brought in before, and changed in the archive since. What the person changed here is left alone and counts as already.",
  }),
};

export const PlaysBrought = Schema.Struct({
  ...Brought,
  conflicts: Count.annotate({
    description:
      "Of those matched, how many the archive and the history disagree on: finished in one and not in the other. The history's stands.",
  }),
  matched: Count.annotate({
    description:
      "Of those added, how many are a play the history already had from elsewhere: kept behind it and not shown, so it is there once.",
  }),
  repeated: Count.annotate({
    description:
      "Of those added, how many the archive itself holds twice: they end closer together than the item runs. Kept behind the first and not shown.",
  }),
});
export type PlaysBrought = typeof PlaysBrought.Type;

export const importArchive = defineFunction({
  title: "Import history from another tracker",
  description:
    "Brings what another tracker kept into the watch history: plays, ratings and lists, up to 500 of each a call, under the archive's name. The same call again adds nothing. A play the history already has from a service is not doubled. dry_run answers the same counts and writes nothing. Raises no watching::on-watch.",
  error: HistoryUnavailable,
  id: "watching::archives::import",
  input: Schema.Struct({
    archive: ArchiveName,
    dry_run: optional(Schema.Boolean, "Only count; nothing is written."),
    entries: batchOf(
      ArchiveEntry,
      "Items on the archive's lists. An entry of a list not brought in is counted as orphaned and left out."
    ),
    lists: batchOf(ArchiveList, "The archive's lists, without their items."),
    plays: batchOf(
      ArchivePlay,
      "The archive's plays. Give all plays of one item in one call, so a dry run sees the repeats among them."
    ),
    ratings: batchOf(ArchiveRating, "The archive's ratings."),
  }),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    entries: Schema.Struct({
      ...Brought,
      orphaned: Count.annotate({
        description: "Left out: their list was not brought in.",
      }),
    }),
    lists: Schema.Struct(Brought),
    plays: PlaysBrought,
    ratings: Schema.Struct(Brought),
  }),
});

export const Archive = Schema.Struct({
  archive: ArchiveName,
  entries: Count,
  hidden: Count.annotate({
    description:
      "Of its plays, how many are not shown because the history has the same play already.",
  }),
  lists: Count,
  plays: Count,
  ratings: Count,
});
export type Archive = typeof Archive.Type;

export const listArchives = defineFunction({
  title: "List imported histories",
  description:
    "The archives of other trackers in the watch history, and how much each brought.",
  error: HistoryUnavailable,
  id: "watching::archives::list",
  input: Schema.Struct({}),
  output: Schema.Struct({ archives: Schema.Array(Archive) }),
  readOnly: true,
});

export const removeArchive = defineFunction({
  title: "Remove an imported history",
  calledBy:
    "A person at the engine, who undoes an import with archives/bring.ts: it takes a whole archive at once, so it is no agent's to call.",
  description:
    "Takes an archive out again: deletes for good exactly what importing it added, and nothing a service recorded. Plays the person corrected, noted or forgot since stay unless even_changed. dry_run only counts. A person runs it; no agent can.",
  error: HistoryUnavailable,
  id: "watching::archives::remove",
  input: takesOnly(
    Schema.Struct({
      archive: ArchiveName,
      dry_run: optional(Schema.Boolean, "Only count; nothing is deleted."),
      even_changed: optional(
        Schema.Boolean,
        "Also delete the archive's plays the person corrected, noted or forgot."
      ),
    })
  ),
  onBehalf: "deletes_for_good",
  output: Schema.Struct({
    entries: Count,
    kept: Count.annotate({
      description:
        "Plays left because the person changed them; even_changed deletes them too.",
    }),
    lists: Count,
    plays: Count,
    ratings: Count,
  }),
});

export const listRatings = defineFunction({
  title: "List your ratings",
  description:
    "The person's own ratings kept here, from 0 to 10, newest first; today those an archive brought.",
  error: HistoryUnavailable,
  id: "watching::ratings::list",
  input: Schema.Struct({
    limit: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 200, minimum: 1 })),
      "Most to return, 50 unless given."
    ),
    offset: optional(Count, "How many to skip, for the next page."),
  }),
  output: Schema.Struct({
    next_offset: Schema.NullOr(Count).annotate({
      description:
        "Pass this as offset for the next page of ratings, or stop when it is null.",
    }),
    ratings: Schema.Array(Rating),
  }),
  readOnly: true,
});
