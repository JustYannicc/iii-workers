/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a Drive reports by itself: one file or folder that was made, shared, changed, trashed,
// brought back or is gone. Ids, times and a type only: no name, link, folder or person.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { accountRemoved } from "removed-accounts/contract";

/** `google-drive::on-file-changed`: one file or folder, as it stands after its latest change. */
export const FileChanged = Schema.Struct({
  account: Schema.String.annotate({
    description: "The connected Google account that sees the file.",
  }),
  at: Schema.String.annotate({
    description: "When Google recorded the change (RFC 3339).",
  }),
  drive_id: Schema.optionalKey(
    Schema.String.annotate({
      description: "The shared drive the file is in; left out in My Drive.",
    })
  ),
  event_id: Schema.String.annotate({
    description:
      "The same for the same change: one can come twice, so act once per event_id. The account, the file and the time of the change.",
  }),
  file_id: Schema.String.annotate({
    description:
      "The file or folder; read it with google-drive::files::get. One that is removed can no longer be read.",
  }),
  kind: Schema.Literals([
    "created",
    "shared",
    "changed",
    "trashed",
    "restored",
    "removed",
  ]).annotate({
    description:
      "created: made since the watch began. shared: newly shared with the account. trashed: it is in the trash. restored: back from the trash. removed: deleted for good, or the account lost access; Google does not say which. changed: anything else, such as an edit, a new name, a move, a star or who it is shared with; Google does not say what.",
  }),
  mime_type: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Its type, such as application/vnd.google-apps.document, .spreadsheet, .presentation or .folder, or application/pdf. Filter on it. Left out when removed.",
    })
  ),
  modified_at: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "When anyone last modified the file (RFC 3339). Well before at, the change was probably not an edit. Left out when removed.",
    })
  ),
  modified_by_me: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Whether the account itself made the file's last modification. It does not say who shared, trashed or starred it. Left out when Google does not say.",
    })
  ),
});
export type FileChanged = typeof FileChanged.Type;

// An event of iii's kind: only this worker calls it, others observe it. Google pushes changes only
// to a public HTTPS address, so the worker asks for them, while something observes.
export const fileChanged = defineFunction({
  description:
    "Called by google-drive once per file or folder created, shared with the person, changed, trashed, brought back or removed in a connected Google Drive, Docs, Sheets and Slides included. Observe it and filter on input.kind, input.mime_type and input.account. Only google-drive calls it. Read it with `google-drive::files::get` { id: file_id, account }.",
  id: "google-drive::on-file-changed",
  input: FileChanged,
  output: FileChanged,
  private: true,
});

/** Deletes what the event keeps about removed accounts. */
export const onAccountRemoved = accountRemoved("google-drive");
