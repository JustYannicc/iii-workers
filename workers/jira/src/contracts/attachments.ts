// An attachment's file. Everything else about attachments (its details, uploading, deleting,
// the settings) is a generated function: jira::api::get-attachment, jira::api::add-attachment,
// jira::api::remove-attachment.
import { blanked } from "connect/service-contract";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { account, Failure, NumericId, site } from "./shared.ts";

export const downloadAttachment = defineFunction({
  title: "Download an attachment",
  description:
    "Downloads an attachment of a Jira issue: its file as base64, with its name, type and size. jira::api::get-issue with fields attachment lists an issue's attachments and their ids.",
  error: Failure,
  id: "jira::attachments::download",
  input: Schema.Struct({
    account,
    id: NumericId.annotate({ description: "The attachment's id." }),
    site,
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
