// A file's earlier versions.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import {
  account,
  Deleted,
  Failure,
  FileId,
  Id,
  NextPage,
  PageInput,
  Person,
} from "./common.ts";

export const Revision = Schema.Struct({
  id: Schema.String,
  keep_forever: Schema.NullOr(Schema.Boolean).annotate({
    description:
      "For a file that is not a Google Doc, Sheet or Slides: kept even after Drive would prune it.",
  }),
  mime_type: Schema.String,
  modified_at: Schema.String,
  modified_by: Schema.NullOr(Person),
  original_filename: Schema.NullOr(Schema.String),
  published: Schema.NullOr(Schema.Boolean).annotate({
    description: "For a Google Doc, Sheet or Slides: published to the web.",
  }),
  size: Schema.NullOr(Schema.String).annotate({
    description: "In bytes, as text; null for Google's own formats.",
  }),
});

export const listRevisions = defineFunction({
  ...reads,
  description:
    "Lists the versions of a file of a Google Drive account, oldest first. Their content is bytes and is not read here.",
  error: Failure,
  id: "google-drive::revisions::list",
  input: Schema.Struct({ account, file_id: FileId, ...PageInput(1000, "200") }),
  output: Schema.Struct({
    next_page_token: NextPage,
    revisions: Schema.Array(Revision),
  }),
});

export const getRevision = defineFunction({
  ...reads,
  description: "Reads what is known about one version of a file.",
  error: Failure,
  id: "google-drive::revisions::get",
  input: Schema.Struct({ account, file_id: FileId, id: Id }),
  output: Revision,
});

export const updateRevision = defineFunction({
  ...writes,
  description:
    "Keeps a version of a file forever, or publishes a version of a Google Doc, Sheet or Slides to the web, or stops either.",
  error: Failure,
  id: "google-drive::revisions::update",
  input: Schema.Struct({
    account,
    file_id: FileId,
    id: Id,
    keep_forever: Schema.optionalKey(Schema.Boolean),
    publish_auto: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Later versions are published too.",
      })
    ),
    published: Schema.optionalKey(Schema.Boolean),
    published_outside_domain: Schema.optionalKey(Schema.Boolean),
  }),
  output: Revision,
});

export const deleteRevision = defineFunction({
  ...writes,
  description:
    "Deletes a version of a file for good. Only versions of files with bytes (not Google Docs, Sheets or Slides), and never the last one.",
  error: Failure,
  id: "google-drive::revisions::delete",
  input: Schema.Struct({ account, file_id: FileId, id: Id }),
  output: Deleted,
});
