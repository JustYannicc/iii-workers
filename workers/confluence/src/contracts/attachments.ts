// A file on a page or blog post, up and down. Everything else about attachments (listing,
// details, versions, renaming, deleting) is a generated function: confluence::api::get-page-
// attachments, confluence::api-v1::update-attachment-properties, confluence::api::delete-attachment
// and the rest.
import { blanked } from "connect/service-contract";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { account, Failure, site } from "./shared.ts";

export const downloadAttachment = defineFunction({
  title: "Download an attachment",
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
    blanked,
    content_type: Schema.NullOr(Schema.String),
    name: Schema.String,
    size: Schema.Int.annotate({ description: "Bytes." }),
  }),
  readOnly: true,
});
