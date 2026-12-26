// What the worker offers: one function, which puts a file of the calling agent's own chat where
// a worker that sends files can fetch it.
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

/** Why nothing was put. */
export const Reason = Schema.Literals([
  "no_chat",
  "not_found",
  "too_large",
  "chat_full",
  "bucket_full",
  "changed",
  "unavailable",
]);

export class NotPut extends Schema.TaggedError<NotPut>()("NotPut", {
  explanation: Schema.String,
  reason: Reason,
}) {
  override get message() {
    return this.explanation;
  }
}

/** A session-manager attachment id. */
const AttachmentId = Schema.String.check(
  Schema.isPattern(/^a_[0-9A-Za-z-]{1,64}$/u)
).annotate({
  description:
    'The id of a file in this chat, as in <attachment id="a_…"> or @attachment(id="a_…")',
});

export const put = defineFunction({
  // The file is the calling chat's, so nobody can make this call in an agent's place.
  callerBound: true,
  description:
    "Puts a file of this chat where a function that sends files can fetch it, and answers its key, SHA-256, size in bytes and name to hand to that function. Takes an attachment of the calling chat only, and works in iii's own chats. The file is deleted after about a day.",
  error: NotPut,
  id: "outgoing::put",
  input: Schema.Struct({
    from: Schema.Struct({ attachment: AttachmentId }).annotate({
      description: "Which file: an attachment of this chat",
    }),
  }),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    filename: Schema.String.annotate({ description: "The file's name" }),
    key: Schema.String.annotate({
      description: "Where the file lies in the bucket for outgoing files",
    }),
    sha256: Schema.String.annotate({
      description: "SHA-256 of the file's bytes, 64 lowercase hex digits",
    }),
    size: Schema.Int.annotate({ description: "Size in bytes" }),
  }),
});
