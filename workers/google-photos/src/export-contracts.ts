// The contracts of a person's whole library as an export: Google Takeout can send a Google Photos
// export to their Drive every two months for a year, originals with JSON metadata beside each
// (https://support.google.com/accounts/answer/3024190). Both go through google-drive: finding
// the archives, and reading inside one (each part up to 50 GB) in byte ranges.
import { Id } from "connect/service";
import { Schema } from "effect";
import { ReadFailure } from "google-drive/contracts";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import { libraryAccount as account } from "./library-shapes.ts";
import { UnreadableArchive } from "./unreadable-archive.ts";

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
  title: "Find your Takeout archives",
  ...reads,
  description:
    "Finds the person's Google Takeout archives in their Google Drive, newest first (last modified first through Google's tools): a scheduled Google Photos export lands there every two months. Needs Google Drive turned on for the account. `limit` is how many Drive files a page looks at, so a page can hold fewer archives, or none, with more to come in next_cursor.",
  error: ReadFailure,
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
  folder: Schema.NullOr(Schema.String).annotate({
    description:
      "The folder it is in under the archive's Google Photos folder: an album's name, or a year folder (Photos from 2023), named in the account's language; null outside one.",
  }),
  bytes: Schema.Int.annotate({ description: "Its size once unpacked." }),
  path: Schema.String,
  taken_at: Schema.NullOr(Schema.String).annotate({
    description:
      "Always null here: when a photo was taken is in its METADATA entry beside it (photoTakenTime), which `path` copies into storage like any other.",
  }),
  type: Schema.Literals(["PHOTO", "VIDEO", "METADATA", "OTHER"]),
});

export const readExport = defineFunction({
  title: "List what a Takeout archive holds",
  // Given a path, it writes a copy into iii's storage.
  ...writes,
  description:
    "Lists what is inside one Takeout archive (photos, videos and their JSON metadata, by folder: an album or a year), a page at a time, or with `path` copies one of its files into iii's storage worker (the exportBucket setting, under takeout/<archive id>/). The archive is read in byte ranges through google-drive, so a part of any size is listed without downloading it. A .tgz archive cannot be read in parts and fails with UnreadableArchive; choose .zip in Takeout. A file larger than the exportEntryMaxMegabytes setting is refused. Each 4 MB of a copy is one ranged read, one after another: give the call a timeout of at least a second for each 4 MB.",
  error: Schema.Union([ReadFailure, UnreadableArchive]),
  id: "google-photos::exports::read",
  // Copies an entry of the person's own archive into iii's storage: it reaches nobody else.
  onBehalf: "nobody_else",
  input: takesOnly(
    Schema.Struct({
      account,
      archive_id: Id.annotate({
        description: "As google-photos::exports::list answers it.",
      }),
      limit: Schema.optionalKey(
        Schema.Int.check(
          Schema.isBetween({ maximum: 1000, minimum: 1 })
        ).annotate({ description: "Files in a page; 100 unless given." })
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
    })
  ),
  output: Schema.Struct({
    entries: Schema.Array(Entry),
    file: Schema.NullOr(
      Schema.Struct({ bucket: Schema.String, key: Schema.String })
    ),
    next_cursor: Schema.NullOr(Schema.String),
  }),
});
