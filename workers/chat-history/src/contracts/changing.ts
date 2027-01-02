// Changing what the index holds: an import through a source, forgetting, the seam a source writes
// through, the event that says conversations arrived, and the background embedder.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import {
  ImportFailed,
  ImportGone,
  MeaningUnavailable,
  NoSource,
  NotFound,
  OlderExport,
} from "./failures.ts";
import {
  Count,
  ImportResult,
  Incoming,
  NotKept,
  optional,
  SourceName,
} from "./shapes.ts";
import { ExportFile } from "./source.ts";

export const importConversations = defineFunction({
  title: "Import past conversations",
  description:
    "Brings in an assistant's conversations through its source (ChatGPT: the newest data export in its storage bucket): new and changed ones go in, and those a whole export no longer has come out. It takes an export uploaded no earlier than the one last imported, as an upload does by itself; an older one fails with OlderExport, since it could bring back conversations deleted since. An import deletes no export.",
  error: Schema.Union([NoSource, ImportFailed, OlderExport]),
  id: "chat-history::import",
  input: takesOnly(
    Schema.Struct({
      file: ExportFile,
      keepMissing: optional(
        Schema.Literal(true),
        "true keeps the conversations the export no longer has. Unless given, a whole export removes them, and one part of a split export, or one of which something could not be read, removes nothing."
      ),
      source: optional(SourceName, "chatgpt unless given."),
    })
  ),
  // What an upload does by itself; nothing newer in the index is lost.
  onBehalf: "nobody_else",
  output: ImportResult,
});

const Target = {
  conversationId: Schema.NonEmptyString,
  source: optional(
    SourceName,
    "The assistant; whichever holds the id unless given."
  ),
};
/** They change what the index holds: writes for the rules. */
const write = { facts: () => ({ effect: "write" as const }) };

// Forgetting: the index here, never the assistant.

export const forget = defineFunction({
  title: "Remove a conversation from the index",
  description:
    "Removes one conversation from this index: its messages, its words in the full-text index and its passages for search by meaning, overwritten on disk. It stays in the assistant, and in the exports the source stores (`exports` says how many): importing one that has it brings it back. The person deletes those with chat-history-<source>::forget-exports.",
  error: NotFound,
  guard: write,
  id: "chat-history::forget",
  input: takesOnly(Schema.Struct(Target)),
  output: Schema.Struct({
    exports: Schema.NullOr(Count).annotate({
      description:
        "Export files the source stores, which can hold the conversation: tell the person. Null when the source does not answer or could not list them: they may be there.",
    }),
    forgotten: Count,
  }),
});

export const forgetAll = defineFunction({
  title: "Empty the index",
  description:
    "Empties this index of a source's conversations, or of every source's: messages, full-text index, passages and import records, overwritten on disk; has each source delete the exports it holds; and stops every import of them that started before, whether or not the exports could be deleted. The assistant keeps its conversations. A source that did not delete all its exports is named in `notReached`: some or all of them are still there.",
  guard: write,
  id: "chat-history::forget-all",
  input: takesOnly(
    Schema.Struct({
      source: optional(
        SourceName,
        "Only this source's; every source unless given."
      ),
    })
  ),
  output: Schema.Struct({
    conversations: Count.annotate({
      description: "Conversations removed from the index.",
    }),
    exports: Count.annotate({
      description:
        "Export files the sources deleted; what one named in `notReached` deleted before it failed is not counted.",
    }),
    notReached: Schema.Array(
      Schema.Struct({ reason: Schema.String, source: SourceName })
    ).annotate({
      description:
        "Sources that did not delete all their exports (not running, or failing): delete the rest when the source is back.",
    }),
  }),
});

// The seam a source writes through: begin, add in batches, finish. Sources call it; agents do not.

export const ingestBegin = defineFunction({
  description:
    "Opens an import for a source. An export uploaded before the one last imported, or before one being imported, is refused (OlderExport), and so is an import that started before forget-all emptied the source (ImportGone). Sources call it, then ingest::add in batches, then ingest::finish.",
  error: Schema.Union([ImportGone, OlderExport]),
  id: "chat-history::ingest::begin",
  input: takesOnly(
    Schema.Struct({
      file: Schema.String,
      source: SourceName,
      startedAt: Count.annotate({
        description:
          "When this import started (Unix milliseconds), before the source looked for what to read.",
      }),
      uploadedAt: optional(
        Schema.NullOr(Count),
        "When the export was uploaded (Unix milliseconds). Null, when the source cannot tell, is taken only while nothing of the source was imported; a source that reads the assistant itself gives when it began to read."
      ),
    })
  ),
  internal: true,
  onBehalf: "nobody_else",
  output: Schema.Struct({ importId: Schema.String }),
});

export const ingestAdd = defineFunction({
  description:
    "Puts a batch of a source's conversations in the index: new ones added, changed ones replaced, but never by a worse copy: one that is older, incomplete, or has fewer messages than its other versions account for.",
  error: ImportGone,
  id: "chat-history::ingest::add",
  input: takesOnly(
    Schema.Struct({
      conversations: Schema.Array(Incoming),
      importId: Schema.String,
    })
  ),
  internal: true,
  onBehalf: "nobody_else",
  output: Schema.Struct({ received: Count }),
});

export const ingestFinish = defineFunction({
  description:
    "Closes an import: removes what a whole import no longer has, unless that is more than the removeAtMostPercent setting allows or the index holds newer conversations, records it, raises chat-history::on-conversations-changed and starts embedding.",
  error: ImportGone,
  id: "chat-history::ingest::finish",
  input: takesOnly(
    Schema.Struct({
      importId: Schema.String,
      keepMissing: Schema.Boolean,
      notKept: optional(
        NotKept,
        "What the export held that the index does not keep; nothing unless given."
      ),
      skipped: Count,
    })
  ),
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
  input: takesOnly(Schema.Struct({})),
  internal: true,
  onBehalf: "nobody_else",
  output: Schema.Struct({
    embedded: Count,
    model: Schema.NullOr(Schema.String),
    remaining: Count,
  }),
});
