/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The shapes the layer's functions and its sources share.
import { Schema } from "effect";

import { SOURCE_NAME } from "../history.ts";

export const optional = <S extends Schema.Top>(
  schema: S,
  description: string
) => Schema.optionalKey(schema.annotate({ description }));

export const SourceName = Schema.String.check(
  Schema.isPattern(SOURCE_NAME)
).annotate({
  description:
    "Which assistant the conversation was with: a source's name, such as chatgpt.",
});

export const When = Schema.String.annotate({
  description: "A date or time, ISO 8601: 2026-03-01 or 2026-03-01T09:00:00Z.",
});

export const Time = Schema.String.annotate({ description: "ISO 8601, UTC." });

export const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const ConversationInfo = Schema.Struct({
  archived: Schema.Boolean,
  conversationId: Schema.String.annotate({
    description: "The assistant's own id; give it to chat-history::read.",
  }),
  createdAt: Time,
  messages: Count.annotate({ description: "How many messages it holds." }),
  source: SourceName,
  title: Schema.String,
  updatedAt: Time,
  url: Schema.NullOr(Schema.String).annotate({
    description: "Where the person opens it in the assistant's own app.",
  }),
});
export type ConversationInfo = typeof ConversationInfo.Type;

export const Hit = Schema.Struct({
  ...ConversationInfo.fields,
  matchedBy: Schema.Array(Schema.Literals(["title", "words", "meaning"])),
  messageId: Schema.NullOr(Schema.String).annotate({
    description:
      "The message the hit is in; give it to chat-history::read as fromMessage.",
  }),
  snippet: Schema.NullOr(Schema.String).annotate({
    description:
      "Where it matched: a message's words around the match in **bold**, or the passage that matched by meaning.",
  }),
});
export type Hit = typeof Hit.Type;

export const Message = Schema.Struct({
  createdAt: Schema.NullOr(Time),
  id: Schema.String,
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String,
});

/** A conversation as a source hands it to the index. Times are Unix milliseconds. */
export const Incoming = Schema.Struct({
  archived: Schema.Boolean,
  createdAt: Count,
  id: Schema.NonEmptyString,
  messages: Schema.Array(
    Schema.Struct({
      createdAt: Schema.NullOr(Count),
      id: Schema.String,
      role: Schema.Literals(["user", "assistant"]),
      text: Schema.String,
    })
  ),
  title: Schema.String,
  updatedAt: Count,
  url: Schema.NullOr(Schema.String),
  incomplete: optional(
    Schema.Boolean,
    "Part of it could not be read: it goes in only where the index has no copy of it, and never replaces one."
  ),
  otherVersions: optional(
    Count,
    "Messages of versions of it the person did not last see. They say why a copy has fewer messages than the one in the index; without them such a copy does not replace it."
  ),
});
export type Incoming = typeof Incoming.Type;

export const SearchMode = Schema.Literals(["words", "meaning", "both"]);
export type SearchMode = typeof SearchMode.Type;

export const Retrieval = Schema.Literals([
  "words",
  "meaning",
  "words and meaning",
]);
export type Retrieval = typeof Retrieval.Type;

/** The reason a search by meaning gives while the `meaning` setting is off. */
export const MEANING_OFF = "it is off (the meaning setting)";

/** What a person can do in the assistant's own app, beyond reading. */
export const Action = Schema.Literals([
  "continue",
  "rename",
  "move",
  "archive",
  "unarchive",
  "delete",
  "share",
  "unshare",
  "shared-links",
  "archive-all",
  "delete-all",
]);
export type Action = typeof Action.Type;

/** What a source says of itself: how it reaches the assistant, and the exports it holds. */
export const SourceDescription = Schema.Struct({
  exports: Schema.NullOr(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        size: Count.annotate({ description: "Bytes." }),
        uploadedAt: Schema.NullOr(Time).annotate({
          description: "Null when the source cannot tell.",
        }),
      })
    )
  ).annotate({
    description:
      "The exports the source stores, newest first; null when it could not list them. import takes the first unless told otherwise. They stay until the person deletes them, all at once with chat-history-<source>::forget-exports.",
  }),
  name: Schema.String.annotate({
    description: "The assistant, as people say it.",
  }),
  route: Schema.Literals(["export", "live"]).annotate({
    description:
      "export: the assistant's data export, as fresh as the last one imported. live: the assistant itself.",
  }),
});
export type SourceDescription = typeof SourceDescription.Type;

/** What an export held that the index does not keep, although it was read. */
export const NotKept = Schema.Struct({
  files: Count.annotate({ description: "Pictures and other files." }),
  otherVersions: Count.annotate({
    description:
      "Messages of versions the person did not last see: questions they edited, answers they had made again.",
  }),
  toolTexts: Count.annotate({
    description:
      "What the assistant sent to a tool: code it ran, searches, changes to a part of a canvas document. A document it wrote whole is kept.",
  }),
});
export type NotKept = typeof NotKept.Type;

export const ImportResult = Schema.Struct({
  conversations: Schema.Struct({
    added: Count,
    changed: Count,
    kept: Count.annotate({
      description:
        "Stored copies that stayed because the export's was worse: older, not read whole, or with fewer messages and nothing in the export that says why.",
    }),
    notRemoved: Count.annotate({
      description:
        "Conversations of the source this export does not hold that stayed all the same: more than removeAtMostPercent lets one import remove, or the index holds newer ones than the export, or it is only a part, or something in it could not be read, or keepMissing asked for it.",
    }),
    removed: Count,
    repeated: Count.annotate({
      description:
        "Copies of a conversation the export held a second time: the first one counts.",
    }),
    unchanged: Count,
  }),
  file: Schema.String,
  meaning: Schema.Literals(["embedding", "off"]).annotate({
    description:
      "embedding: new passages are being embedded in the background.",
  }),
  messages: Count,
  notKept: NotKept.annotate({
    description:
      "What the export held that the index does not keep. It is in the export only, which the source keeps.",
  }),
  skipped: Count.annotate({
    description:
      "Files, entries and conversations of the export that could not be read, or not whole. When it is not 0, nothing was removed, and no copy in the index was replaced by one that was not read whole.",
  }),
  source: SourceName,
});
export type ImportResult = typeof ImportResult.Type;
