// Downloading a file of a request: its bytes, as base64. Attaching files is in asked.ts.
import { blanked } from "connect/service-contract";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { account, Failure, NumericId, RequestKey, site } from "./shared.ts";

export const downloadAttachment = defineFunction({
  title: "Download an attachment",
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
    blanked,
    content_type: Schema.NullOr(Schema.String),
  }),
  readOnly: true,
});
