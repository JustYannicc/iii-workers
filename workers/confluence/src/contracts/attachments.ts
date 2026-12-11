// A file on a page or blog post, up and down. Everything else about attachments (listing,
// details, versions, renaming, deleting) is a generated function: confluence::api::get-page-
// attachments, confluence::api-v1::update-attachment-properties, confluence::api::delete-attachment
// and the rest.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { account, ContentId, Failure, site, Url } from "./shared.ts";

export const uploadAttachment = defineFunction({
  description:
    "Attaches a file to a Confluence page or blog post, in the person's name; a file of the same name becomes its next version. Watchers are told unless minor_edit is true, the default.",
  error: Failure,
  id: "confluence::attachments::upload",
  input: Schema.Struct({
    account,
    comment: Schema.optionalKey(
      Schema.String.check(Schema.isMaxLength(255)).annotate({
        description: "What the file is, shown beside it.",
      })
    ),
    file: Schema.Struct({
      base64: Schema.String.annotate({ description: "The file's bytes." }),
      content_type: Schema.String.check(Schema.isMaxLength(255)),
      name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(255)),
    }),
    id: ContentId.annotate({ description: "The page's or blog post's id." }),
    minor_edit: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "true (the default) tells no watcher; false notifies them as an edit does.",
      })
    ),
    site,
  }),
  output: Schema.Struct({
    id: Schema.String,
    name: Schema.String,
    url: Url,
    version: Schema.NullOr(Schema.Int),
  }),
});

export const downloadAttachment = defineFunction({
  description:
    "Downloads a file attached to a Confluence page or blog post, or one of its earlier versions: the file as base64, with its name, type and size. confluence::api::get-page-attachments lists a page's files and their ids.",
  error: Failure,
  id: "confluence::attachments::download",
  input: Schema.Struct({
    account,
    id: Schema.String.check(
      Schema.isPattern(/^(?:att)?[0-9]{1,20}$/u)
    ).annotate({
      description: "The attachment's id, such as att123456.",
    }),
    site,
    version: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThan(0)).annotate({
        description: "An earlier version's number; the current one without it.",
      })
    ),
  }),
  output: Schema.Struct({
    base64: Schema.String,
    content_type: Schema.NullOr(Schema.String),
    name: Schema.String,
    size: Schema.Int.annotate({ description: "Bytes." }),
  }),
  readOnly: true,
});
