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

/** What a person can do to a conversation in the assistant's own app, beyond reading it. */
export const CONVERSATION_ACTIONS = [
  "continue",
  "rename",
  "move",
  "archive",
  "unarchive",
  "delete",
  "share",
  "unshare",
] as const;
export const ACCOUNT_ACTIONS = [
  "shared-links",
  "archive-all",
  "delete-all",
] as const;
export const Action = Schema.Literals([
  ...CONVERSATION_ACTIONS,
  ...ACCOUNT_ACTIONS,
]);
export type Action = typeof Action.Type;

/**
 * What a source can do about one action: do it through the route it has (`done`), only through
 * another route it names (`another-route`), or not at all (`not-possible`).
 */
export const ActionState = Schema.Literals([
  "done",
  "another-route",
  "not-possible",
]);
export type ActionState = typeof ActionState.Type;

/** What a source says of itself: how it reaches the assistant, and what it can do there. */
export const SourceDescription = Schema.Struct({
  actions: Schema.Array(
    Schema.Struct({
      action: Action,
      route: Schema.NullOr(Schema.String).annotate({
        description:
          "For another-route: the route that would do it, such as a live source in the person's signed-in session.",
      }),
      state: ActionState,
      why: Schema.NullOr(Schema.String).annotate({
        description: "Why not through this source.",
      }),
    })
  ),
  name: Schema.String.annotate({
    description: "The assistant, as people say it.",
  }),
  route: Schema.Literals(["export", "live"]).annotate({
    description:
      "export: the assistant's data export, as fresh as the last one imported. live: the assistant itself.",
  }),
  waiting: Schema.Array(Schema.String).annotate({
    description:
      "The exports the source holds, newest first: import takes the first unless told otherwise. Compare with the last import's file to see whether a newer one waits.",
  }),
});
export type SourceDescription = typeof SourceDescription.Type;

export const ImportResult = Schema.Struct({
  conversations: Schema.Struct({
    added: Count,
    changed: Count,
    removed: Count,
    unchanged: Count,
  }),
  file: Schema.String,
  meaning: Schema.Literals(["embedding", "off"]).annotate({
    description:
      "embedding: new passages are being embedded in the background.",
  }),
  messages: Count,
  skipped: Count.annotate({
    description: "Entries of the export that were not conversations.",
  }),
  source: SourceName,
});
export type ImportResult = typeof ImportResult.Type;
