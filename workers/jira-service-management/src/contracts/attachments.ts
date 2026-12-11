// A request's files: attaching them, with a comment or without, and downloading one. Both move
// bytes, as base64, which the generated operations leave to two calls (an upload to the desk,
// then attaching it) or answer as Atlassian's JSON.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import {
  account,
  Failure,
  NumericId,
  RequestKey,
  site,
  text,
} from "./shared.ts";

const File = Schema.Struct({
  base64: Schema.String.annotate({ description: "The file's bytes." }),
  content_type: Schema.String.annotate({ description: "Such as image/png." }),
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(255)),
});

export const addAttachments = defineFunction({
  description:
    "Attaches files to a customer request, optionally with a comment: public, as the customer sees it in the portal, or with public false for agents only.",
  error: Failure,
  id: "jira-service-management::attachments::add",
  input: Schema.Struct({
    account,
    comment: Schema.optionalKey(text("Plain text added with the files.")),
    files: Schema.Array(File).check(Schema.isMinLength(1)),
    key: RequestKey,
    public: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Whether the customer sees them; true unless given.",
      })
    ),
    site,
  }),
  output: Schema.Struct({
    attachments: Schema.Array(Schema.Struct({ name: Schema.String })),
  }),
});

export const downloadAttachment = defineFunction({
  description:
    "Downloads an attachment of a customer request, or its thumbnail, as base64, by the id jira-service-management::api::get-attachments-for-request lists.",
  error: Failure,
  id: "jira-service-management::attachments::download",
  input: Schema.Struct({
    account,
    attachment_id: NumericId,
    key: RequestKey,
    site,
    thumbnail: Schema.optionalKey(
      Schema.Boolean.annotate({ description: "The thumbnail instead." })
    ),
  }),
  output: Schema.Struct({
    base64: Schema.String,
    content_type: Schema.NullOr(Schema.String),
  }),
  readOnly: true,
});
