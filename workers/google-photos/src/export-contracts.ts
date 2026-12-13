// The contracts of a person's whole library as an export: Google Takeout can send a Google Photos export to their
// Drive every two months for a year, originals with JSON metadata beside each
// (https://support.google.com/accounts/answer/3024190). Finding those archives works today,
// through google-drive; reading inside one (each part up to 50 GB) waits on ranged reads.
import { Id } from "connect/service";
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import {
  libraryAccount as account,
  LibraryFailure as Failure,
} from "./library-shapes.ts";
import { NotOffered } from "./planned-contracts.ts";

const Archive = Schema.Struct({
  id: Schema.String.annotate({ description: "The archive's Drive file id." }),
  link: Schema.NullOr(Schema.String),
  mime_type: Schema.String,
  modified_at: Schema.String,
  name: Schema.String.annotate({
    description:
      "As Takeout names it, such as takeout-20261201T080000Z-001.zip.",
  }),
});

export const listExports = defineFunction({
  ...reads,
  description:
    "Finds the person's Google Takeout archives in their Google Drive, newest first: a scheduled Google Photos export lands there every two months. Needs Google Drive turned on for the account. `limit` is how many Drive files a page looks at, so a page can hold fewer archives, or none, with more to come in next_cursor.",
  error: Failure,
  id: "google-photos::exports::list",
  input: Schema.Struct({
    account,
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 }))
    ),
    cursor: Schema.optionalKey(
      Schema.String.annotate({
        description: "next_cursor of the page before, as it was, to read on.",
      })
    ),
  }),
  output: Schema.Struct({
    archives: Schema.Array(Archive),
    incomplete: Schema.Boolean.annotate({
      description:
        "Drive could not search every drive, so archives may be missing.",
    }),
    next_cursor: Schema.NullOr(Schema.String),
  }),
});

const Entry = Schema.Struct({
  album: Schema.NullOr(Schema.String),
  bytes: Schema.Int,
  path: Schema.String,
  taken_at: Schema.NullOr(Schema.String),
  type: Schema.Literals(["PHOTO", "VIDEO", "METADATA", "OTHER"]),
});

export const readExport = defineFunction({
  // Given a path, it writes a copy into iii's storage.
  ...writes,
  description:
    "Lists what is inside one Takeout archive (photos, videos and their JSON metadata, by album), or puts one entry into iii's storage worker. Not built yet: fails with NotOffered, which names the planned route.",
  error: Schema.Union([Failure, NotOffered]),
  id: "google-photos::exports::read",
  // Copies an entry of the person's own archive into iii's storage: it reaches nobody else.
  onBehalf: "nobody_else",
  refuses:
    "A Takeout part is up to 50 GB and connect answers only a few megabytes, with no Range header, so it fails with NotOffered naming the ranged reads it waits on.",
  input: Schema.Struct({
    account,
    archive_id: Id.annotate({
      description: "As google-photos::exports::list answers it.",
    }),
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 1000, minimum: 1 }))
    ),
    cursor: Schema.optionalKey(
      Schema.String.annotate({
        description: "next_cursor of the page before, as it was, to read on.",
      })
    ),
    path: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "One entry to put into storage; left out, list the entries.",
      })
    ),
  }),
  output: Schema.Struct({
    entries: Schema.Array(Entry),
    file: Schema.NullOr(
      Schema.Struct({ bucket: Schema.String, key: Schema.String })
    ),
    next_cursor: Schema.NullOr(Schema.String),
  }),
});
