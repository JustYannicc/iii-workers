// What the worker offers: one function, which puts a file of the calling agent's own chat where
// a worker that sends files can fetch it.
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

/** Why nothing was put. */
export const Reason = Schema.Literals([
  "no_chat",
  "not_found",
  "not_its_tab",
  "no_page",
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

const TabId = Schema.String.check(Schema.isPattern(/^b[0-9]{1,15}$/u)).annotate(
  {
    description:
      "The session_id of a browser tab this chat's agent opened with browser::sessions::start",
  }
);
const DownloadId = Schema.String.check(
  Schema.isPattern(/^[0-9A-Za-z-]{1,64}$/u)
).annotate({
  description: "The guid of a download, from browser::downloads::list",
});

const Attachment = Schema.Struct({ attachment: AttachmentId });
const Screenshot = Schema.Struct({ screenshot: Schema.Struct({ tab: TabId }) });
const Download = Schema.Struct({
  download: Schema.Struct({ guid: DownloadId, tab: TabId }),
});
export const FileOf = Schema.Union([Attachment, Screenshot, Download]);
/** Which file a call is about. */
export type From = typeof FileOf.Type;

export const put = defineFunction({
  title: "Get a file ready to send",
  // The file is the calling chat's, so nobody can make this call in an agent's place.
  callerBound: true,
  description:
    "Puts a file of this chat where a function that sends files can fetch it, and answers its key, SHA-256, size in bytes and name to hand to that function. Takes an attachment of the calling chat, a new screenshot of a browser tab this chat's agent opened itself, or a file downloaded in such a tab. Works in iii's own chats. The file is deleted after about a day.",
  error: NotPut,
  id: "outgoing::put",
  input: takesOnly(
    Schema.Struct({
      from: FileOf.annotate({
        description:
          'Which file, one of { "attachment": "a_…" }, { "screenshot": { "tab": "b7" } } and { "download": { "tab": "b7", "guid": "…" } }',
      }),
    })
  ),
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
