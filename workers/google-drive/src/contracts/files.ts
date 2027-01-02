/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Finding and reading files.
import { AccountLabel, blanked } from "connect/service-contract";
import { Schema } from "effect";
import { Missed, reads } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { ID, LINK } from "../links.ts";
import { account, FileId, Fingerprint, ReadFailure } from "./common.ts";

/** A file that cannot be read as text, such as an image or a PDF. */
export class NotText extends Schema.TaggedError<NotText>()("NotText", {
  mime_type: Schema.String,
  web_link: Schema.NullOr(Schema.String),
}) {
  override get message() {
    // Folders, Forms, Sites and the like have no content to download at all.
    return this.mime_type.startsWith("application/vnd.google-apps.")
      ? `The file is ${this.mime_type}, which has no content to read as text. A folder's files are listed with query '<id>' in parents.`
      : `The file is ${this.mime_type}, which is not text. Fetch its bytes with google-drive::files::download, or open it at its web_link.`;
  }
}

/** One file, with the fields this worker stands behind. */
export const File = Schema.Struct({
  id: Schema.String,
  mime_type: Schema.String.annotate({
    description:
      "Such as application/vnd.google-apps.document for a Google Doc, or application/pdf.",
  }),
  modified_at: Schema.String,
  name: Schema.String,
  web_link: Schema.NullOr(Schema.String).annotate({
    description: "Where a person opens it in the browser.",
  }),
});
export type File = typeof File.Type;

/** A file with where it is and what a person did to it. */
export const FileDetails = Schema.Struct({
  ...File.fields,
  created_at: Schema.NullOr(Schema.String),
  description: Schema.NullOr(Schema.String),
  drive_id: Schema.NullOr(Schema.String).annotate({
    description: "The shared drive it is in; null in My Drive.",
  }),
  editors_can_share: Schema.NullOr(Schema.Boolean).annotate({
    description:
      "Editors may share it; null in a shared drive, where the drive's restrictions decide.",
  }),
  folder_color: Schema.NullOr(Schema.String),
  locked: Schema.Boolean,
  owned_by_me: Schema.Boolean,
  parents: Schema.Array(Schema.String).annotate({
    description: "The folders it is in, by id.",
  }),
  shared: Schema.Boolean,
  shortcut_to: Schema.NullOr(Schema.String),
  size: Schema.NullOr(Schema.String).annotate({
    description:
      "Bytes, as text; null where Drive gives none, such as for folders and shortcuts.",
  }),
  starred: Schema.Boolean,
  trashed: Schema.Boolean,
  viewed_at: Schema.NullOr(Schema.String).annotate({
    description: "When the account's owner last opened it.",
  }),
  viewers_can_copy: Schema.Boolean,
});
export type FileDetails = typeof FileDetails.Type;

const Limit = Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 }));

const DriveQuery = Schema.String.annotate({
  description:
    "Drive's own search language, such as name contains 'budget' or modifiedTime > '2026-01-01T00:00:00'. Values go in single quotes; a ' or \\ inside one is written \\' or \\\\.",
});

export const listFiles = defineFunction({
  title: "List files in one account",
  ...reads,
  description:
    "Finds files in one Google Drive account, shared drives included, a page at a time: most recently changed first unless order says otherwise, or by relevance when query has a fullText term (Drive cannot sort those). Drive's own views are queries: shared with me is sharedWithMe, starred is starred = true, trash is trashed = true.",
  error: ReadFailure,
  id: "google-drive::files::list",
  input: Schema.Struct({
    account,
    limit: Schema.optionalKey(
      Limit.annotate({ description: "Most files on a page, 20 unless given." })
    ),
    order: Schema.optionalKey(
      Schema.Literals([
        "modified",
        "opened",
        "created",
        "shared",
        "name",
        "largest",
      ]).annotate({
        description:
          "modified (newest first, the default), opened (Recent), created (Google warns it can time out on very large Drives), shared (when shared with me), name, largest (Storage).",
      })
    ),
    page_token: Schema.optionalKey(Schema.String),
    query: Schema.optionalKey(DriveQuery),
  }),
  output: Schema.Struct({
    files: Schema.Array(File),
    incomplete: Schema.Boolean.annotate({
      description:
        "Drive could not search every shared drive, so files may be missing; a narrower query helps.",
    }),
    next_page_token: Schema.NullOr(Schema.String).annotate({
      description:
        "Pass as page_token to read the next page; null on the last page.",
    }),
  }),
});

export const FileType = Schema.Literals([
  "document",
  "spreadsheet",
  "presentation",
  "pdf",
  "image",
  "folder",
]);

// Drive's own token between pages. Within one page, remember where to resume it.
const SearchToken = Schema.Union([
  Schema.NonEmptyString,
  Schema.Struct({
    start_page_token: Schema.NullOr(Schema.String),
    fingerprint: Fingerprint,
    offset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
]);

export const searchFiles = defineFunction({
  title: "Search files",
  ...reads,
  description:
    "Searches Google Drive in every connected Google account at once, or in the one named, shared drives included, and answers the newest files first, each with the account it is in. Give plain words as text, Drive's search language as query, or both. Trashed files are left out. The limit applies to each account. Follow next_pages for the rest.",
  error: ReadFailure,
  id: "google-drive::files::search",
  input: Schema.Struct({
    account: Schema.optionalKey(
      AccountLabel.annotate({
        description:
          "Search only this account. Required with page_token. Leave out to search every connected account with Drive.",
      })
    ),
    limit: Schema.optionalKey(
      Limit.annotate({
        description:
          "Most files per account. The default of 20 can return up to 60 files across three accounts.",
      })
    ),
    page_token: Schema.optionalKey(
      SearchToken.annotate({
        description:
          "Pass the page_token from next_pages unchanged, with its account and the same search and limit.",
      })
    ),
    query: Schema.optionalKey(DriveQuery),
    text: Schema.optionalKey(
      Schema.NonEmptyString.annotate({
        description:
          "Plain words, found in a file's name or content, such as budget 2026. Put a phrase in double quotes to match it exactly.",
      })
    ),
    type: Schema.optionalKey(
      FileType.annotate({ description: "Only files of this kind." })
    ),
  }),
  output: Schema.Struct({
    files: Schema.Array(
      Schema.Struct({
        ...File.fields,
        account: Schema.String.annotate({
          description: "The connected account the file is in.",
        }),
      })
    ),
    oversized_file: Schema.optionalKey(
      Schema.Struct({
        account: Schema.String,
        id: FileId,
      }).annotate({
        description:
          "One file too large to include even by itself. Use its account and id with google-drive::files::get. Follow next_pages for the files after it.",
      })
    ),
    next_pages: Schema.Array(
      Schema.Struct({
        account: Schema.String,
        page_token: SearchToken,
        left_out: Schema.optionalKey(
          Schema.Int.annotate({
            description:
              "Files on this account's current page that did not fit. The token resumes that page first.",
          })
        ),
      })
    ).annotate({
      description:
        "Pass each account and page_token to search again with the same arguments, even if files was empty. Empty when no pages remain.",
    }),
    missed: Schema.Array(Missed).annotate({
      description:
        "Accounts that could not be searched, and why; empty when every account answered.",
    }),
    incomplete: Schema.Boolean.annotate({
      description:
        "In some account, Drive could not search every shared drive, so files may be missing; a narrower query helps. Google's tools never say so.",
    }),
  }),
});

export const getFile = defineFunction({
  title: "Show a file's details",
  ...reads,
  description:
    "Reads what is known about one file of a Google Drive account, not its content: name, type, folders, shared drive, star and trash.",
  error: ReadFailure,
  id: "google-drive::files::get",
  input: Schema.Struct({ account, id: FileId }),
  output: FileDetails,
});

export const fileReaders = defineFunction({
  title: "See who can read a file",
  ...reads,
  description:
    "Says who can read one file of a Google Drive account, as far as Google tells: whether anyone with the link can, whose it is, and whether this account edited it before. For deciding whether writing into it tells strangers something.",
  error: ReadFailure,
  id: "google-drive::files::readers",
  input: Schema.Struct({ account, id: FileId }),
  output: Schema.Struct({
    anyone: Schema.NullOr(Schema.Boolean).annotate({
      description:
        "Whether strangers can read it: anyone with the link, anyone at all, or through Publish to web. Null when Google does not say.",
    }),
    drive_member: Schema.Boolean.annotate({
      description:
        "It is in a shared drive whose content this account can read.",
    }),
    edited_by_me: Schema.Boolean.annotate({
      description:
        "This account changed it before, through an agent or by hand.",
    }),
    name: Schema.String,
    owned_by_me: Schema.Boolean,
  }),
});

/** A file's id, or the link Drive, Docs, Sheets or Slides shows for it. */
export const FileOrLink = Schema.Union([
  Schema.String.check(Schema.isPattern(ID)),
  Schema.String.check(Schema.isPattern(LINK)),
]).annotate({
  description:
    "The file's id, or its link from Drive, Docs, Sheets or Slides, such as https://docs.google.com/document/d/<id>/edit.",
});

export const readFile = defineFunction({
  title: "Read a file",
  ...reads,
  description:
    "Reads a file as text, following a shortcut. The API exports Docs as Markdown and a Sheet's first tab as CSV. Google's tools return text and may omit content. See left_out. PDFs and images fail with NotText.",
  error: Schema.Union([ReadFailure, NotText]),
  id: "google-drive::files::read",
  input: Schema.Struct({
    account,
    id: FileOrLink,
    from_char: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
        description:
          "Where to start: a next_char from the part before; the beginning unless given.",
      })
    ),
    max_chars: Schema.optionalKey(
      Schema.Int.check(
        Schema.isBetween({ maximum: 2_000_000, minimum: 1 })
      ).annotate({
        description:
          "Most characters to return, up to the worker's setting (100,000 unless changed). A part always fits below 80,000 bytes as JSON.",
      })
    ),
  }),
  output: Schema.Struct({
    blanked,
    format: Schema.Literals(["markdown", "csv", "text"]),
    id: Schema.String.annotate({
      description:
        "The file that was read: a shortcut's target, not the shortcut.",
    }),
    left_out: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "What Google may have left out of the text, including later tabs of a spreadsheet.",
      })
    ),
    mime_type: Schema.String,
    name: Schema.String,
    text: Schema.String,
    next_char: Schema.NullOr(Schema.Int).annotate({
      description:
        "Where the rest starts, to pass back as from_char; null when this part ends the file.",
    }),
    truncated: Schema.Boolean.annotate({
      description:
        "The text goes on past this part: read the rest from next_char.",
    }),
  }),
});
