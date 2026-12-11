// Changing what the index holds: an import through a source, what a person can do to a
// conversation in the assistant's app, the seam a source writes through, the event that
// says conversations arrived, and the background embedder.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import {
  ActionFailed,
  ImportFailed,
  ImportGone,
  MeaningUnavailable,
  NoSource,
  NotFound,
  NeedsAnotherRoute,
  NeedsPersonApproval,
  NotPossible,
} from "./failures.ts";
import {
  Count,
  ImportResult,
  Incoming,
  optional,
  SourceName,
} from "./shapes.ts";
import { ActionResult, ImportInput } from "./source.ts";

export const importConversations = defineFunction({
  description:
    "Brings in an assistant's conversations through its source (ChatGPT: the newest data export in its storage bucket): new and changed ones go in, and those the assistant no longer has come out. Run again on each new export.",
  error: Schema.Union([NoSource, ImportFailed]),
  id: "chat-history::import",
  input: Schema.Struct({
    ...ImportInput.fields,
    source: optional(SourceName, "chatgpt unless given."),
  }),
  output: ImportResult,
});

const Target = {
  conversationId: Schema.NonEmptyString,
  source: optional(
    SourceName,
    "The assistant; whichever holds the id unless given."
  ),
};
const OnAccount = {
  source: optional(SourceName, "The assistant; chatgpt unless given."),
};
const actionError = Schema.Union([
  NotFound,
  NoSource,
  NeedsAnotherRoute,
  NotPossible,
  ActionFailed,
]);
const IN_ASSISTANT =
  "in the assistant itself, through its source. Where the source cannot, it fails with NeedsAnotherRoute, naming the route that could (ChatGPT's export cannot change ChatGPT), or NotPossible.";
/** Every action changes something in the assistant: a write for the rules. */
const write = { facts: () => ({ effect: "write" as const }) };

export const continueConversation = defineFunction({
  description: `Sends the person's next message in a conversation, ${IN_ASSISTANT}`,
  error: actionError,
  guard: write,
  id: "chat-history::continue",
  input: Schema.Struct({ ...Target, message: Schema.NonEmptyString }),
  output: ActionResult,
});

export const rename = defineFunction({
  description: `Renames a conversation ${IN_ASSISTANT} The index follows when it does.`,
  error: actionError,
  guard: write,
  id: "chat-history::rename",
  input: Schema.Struct({ ...Target, title: Schema.NonEmptyString }),
  output: ActionResult,
});

export const move = defineFunction({
  description: `Moves a conversation into a project ${IN_ASSISTANT}`,
  error: actionError,
  guard: write,
  id: "chat-history::move",
  input: Schema.Struct({ ...Target, project: Schema.NonEmptyString }),
  output: ActionResult,
});

export const archive = defineFunction({
  description: `Archives a conversation ${IN_ASSISTANT} The index marks it when it does.`,
  error: actionError,
  guard: write,
  id: "chat-history::archive",
  input: Schema.Struct(Target),
  output: ActionResult,
});

export const unarchive = defineFunction({
  description: `Takes a conversation out of the archive ${IN_ASSISTANT}`,
  error: actionError,
  guard: write,
  id: "chat-history::unarchive",
  input: Schema.Struct(Target),
  output: ActionResult,
});

export const remove = defineFunction({
  description: `Deletes a conversation ${IN_ASSISTANT} To remove it from this index only, use chat-history::forget.`,
  error: actionError,
  guard: write,
  id: "chat-history::delete",
  input: Schema.Struct(Target),
  output: ActionResult,
});

export const share = defineFunction({
  description: `Makes a share link for a conversation, which anyone holding the link can open, ${IN_ASSISTANT} It also needs the person to allow exactly this call: NeedsPersonApproval until that approval is available here.`,
  error: Schema.Union([
    NotFound,
    NoSource,
    NeedsAnotherRoute,
    NotPossible,
    ActionFailed,
    NeedsPersonApproval,
  ]),
  guard: write,
  id: "chat-history::share",
  input: Schema.Struct(Target),
  output: ActionResult,
});

export const unshare = defineFunction({
  description: `Removes a conversation's share link ${IN_ASSISTANT}`,
  error: actionError,
  guard: write,
  id: "chat-history::unshare",
  input: Schema.Struct(Target),
  output: ActionResult,
});

export const sharedLinks = defineFunction({
  description: `Lists every shared link of the account, with its conversation, ${IN_ASSISTANT}`,
  error: actionError,
  id: "chat-history::shared-links",
  input: Schema.Struct(OnAccount),
  output: ActionResult,
  readOnly: true,
});

export const archiveAll = defineFunction({
  description: `Archives every conversation of the account ${IN_ASSISTANT}`,
  error: actionError,
  guard: write,
  id: "chat-history::archive-all",
  input: Schema.Struct(OnAccount),
  output: ActionResult,
});

export const deleteAll = defineFunction({
  description: `Deletes every conversation of the account ${IN_ASSISTANT} To empty this index only, use chat-history::forget-all.`,
  error: actionError,
  guard: write,
  id: "chat-history::delete-all",
  input: Schema.Struct(OnAccount),
  output: ActionResult,
});

// Forgetting: the index here, never the assistant.

export const forget = defineFunction({
  description:
    "Removes one conversation from this index: its messages, its words in the full-text index and its passages for search by meaning, overwritten on disk. The assistant keeps it; the next import of an export that still has it brings it back.",
  error: NotFound,
  guard: write,
  id: "chat-history::forget",
  input: Schema.Struct(Target),
  output: Schema.Struct({ forgotten: Count }),
});

export const forgetAll = defineFunction({
  description:
    "Empties this index of a source's conversations, or of every source's: messages, full-text index, passages and import records, overwritten on disk; stops any import of them still running; and has each source delete the exports it holds. The assistant keeps its conversations. A source it could not reach is named in `notReached`: its exports are still there.",
  guard: write,
  id: "chat-history::forget-all",
  input: Schema.Struct({
    source: optional(
      SourceName,
      "Only this source's; every source unless given."
    ),
  }),
  output: Schema.Struct({
    conversations: Count.annotate({
      description: "Conversations removed from the index.",
    }),
    exports: Count.annotate({
      description: "Export files the sources deleted.",
    }),
    notReached: Schema.Array(
      Schema.Struct({ reason: Schema.String, source: SourceName })
    ).annotate({
      description:
        "Sources whose exports were not deleted (not running, or failing): delete them when the source is back.",
    }),
  }),
});

// The seam a source writes through: begin, add in batches, finish. Sources call it; agents do not.

export const ingestBegin = defineFunction({
  description:
    "Opens an import for a source. Sources call it, then ingest::add in batches, then ingest::finish.",
  id: "chat-history::ingest::begin",
  input: Schema.Struct({ file: Schema.String, source: SourceName }),
  internal: true,
  output: Schema.Struct({ importId: Schema.String }),
});

export const ingestAdd = defineFunction({
  description:
    "Puts a batch of a source's conversations in the index: new ones added, changed ones replaced.",
  error: ImportGone,
  id: "chat-history::ingest::add",
  input: Schema.Struct({
    conversations: Schema.Array(Incoming),
    importId: Schema.String,
  }),
  internal: true,
  output: Schema.Struct({ received: Count }),
});

export const ingestFinish = defineFunction({
  description:
    "Closes an import: removes what a whole import no longer has, records it, raises chat-history::on-conversations-changed and starts embedding.",
  error: ImportGone,
  id: "chat-history::ingest::finish",
  input: Schema.Struct({
    importId: Schema.String,
    keepMissing: Schema.Boolean,
    skipped: Count,
  }),
  internal: true,
  output: ImportResult,
});

export const ConversationsChanged = Schema.Struct({
  added: Count,
  changed: Count,
  conversationIds: Schema.Array(Schema.String).annotate({
    description:
      "The added and changed conversations, at most 500; read them by id.",
  }),
  file: Schema.String,
  removed: Count,
  source: SourceName,
});

export const onConversationsChanged = defineFunction({
  description:
    "Raised when an import adds, changes or removes conversations. Observe it to act on new chats; it names them by id, never by title or text.",
  id: "chat-history::on-conversations-changed",
  input: ConversationsChanged,
  output: ConversationsChanged,
  private: true,
});

export const embed = defineFunction({
  description:
    "Embeds the next passages that have no vector, for search by meaning. The worker calls it in the background after an import and when meaning is turned on.",
  error: MeaningUnavailable,
  id: "chat-history::embed",
  input: Schema.Struct({}),
  internal: true,
  output: Schema.Struct({
    embedded: Count,
    model: Schema.NullOr(Schema.String),
    remaining: Count,
  }),
});
