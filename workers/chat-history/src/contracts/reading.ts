// Reading the index: search, read, list, and what it holds.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import {
  InvalidDate,
  MeaningUnavailable,
  NotFound,
  NoWords,
  PageTooLarge,
} from "./failures.ts";
import {
  ConversationInfo,
  Count,
  Hit,
  Message,
  NotKept,
  optional,
  Retrieval,
  SearchMode,
  SourceDescription,
  SourceName,
  Time,
  When,
} from "./shapes.ts";

const Filters = {
  after: optional(When, "Only conversations active on or after this."),
  before: optional(When, "Only conversations started before this."),
  source: optional(
    SourceName,
    "Only this assistant's. Every source unless given."
  ),
};

export const search = defineFunction({
  title: "Search past conversations",
  description:
    "Searches a person's past conversations with AI assistants (ChatGPT) by words in their titles and messages, and by meaning when that is on. Best first; each hit names the message to read from.",
  error: Schema.Union([InvalidDate, NoWords, MeaningUnavailable]),
  id: "chat-history::search",
  input: Schema.Struct({
    ...Filters,
    limit: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 50, minimum: 1 })),
      "How many conversations, the searchLimit setting unless given."
    ),
    mode: optional(
      SearchMode,
      "words: a title or a message holding every word (some of the words when none does). meaning: closest in meaning. both (the default): the two ranked together, words alone while meaning is off."
    ),
    offset: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 500, minimum: 0 })),
      "Skip this many of the best first, for the next page (a previous answer's nextOffset); 0 unless given."
    ),
    query: Schema.NonEmptyString.annotate({
      description: "What to look for, in words.",
    }),
  }),
  output: Schema.Struct({
    asOf: Schema.NullOr(Time).annotate({
      description:
        "When the newest export was imported: nothing said after it is in the index.",
    }),
    hits: Schema.Array(Hit),
    nextOffset: Schema.NullOr(Count).annotate({
      description:
        "The offset of the next page; null when there is none (or past the first 500 hits).",
    }),
    note: Schema.NullOr(Schema.String).annotate({
      description:
        "What was searched differently from what was asked, and why.",
    }),
    retrieval: Retrieval,
    unpreparedPassages: optional(
      Count,
      "Passages in this search still missing from the meaning index. Absent when none or searching only by words."
    ),
  }),
  readOnly: true,
});

export const read = defineFunction({
  title: "Read a past conversation",
  description:
    "Reads one past conversation with an assistant, oldest message first, up to 80000 bytes per page. Continue a long message with offset and nextTextOffset before moving to nextOffset.",
  error: Schema.Union([NotFound, PageTooLarge]),
  id: "chat-history::read",
  input: Schema.Struct({
    conversationId: Schema.NonEmptyString,
    fromMessage: optional(
      Schema.NonEmptyString,
      "Start at this message (a search hit's messageId) instead of at offset."
    ),
    limit: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 200, minimum: 1 })),
      "How many messages, the readLimit setting unless given."
    ),
    offset: optional(Count, "Skip this many messages first; 0 unless given."),
    textOffset: optional(
      Count,
      "For a long message, pass nextTextOffset with the same offset and omit fromMessage."
    ),
    source: optional(
      SourceName,
      "The assistant; whichever holds the id unless given."
    ),
  }),
  output: Schema.Struct({
    conversation: ConversationInfo,
    messages: Schema.Array(Message),
    nextOffset: Schema.NullOr(Count).annotate({
      description: "The next message offset, null after the last message.",
    }),
    nextTextOffset: optional(
      Count,
      "More text in the message at offset. Pass as textOffset with that offset before going to nextOffset."
    ),
    offset: Count,
  }),
  readOnly: true,
});

export const list = defineFunction({
  title: "List past conversations",
  description:
    "Lists past conversations with assistants, most recently active first.",
  error: InvalidDate,
  id: "chat-history::list",
  input: Schema.Struct({
    ...Filters,
    limit: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })),
      "How many, 20 unless given."
    ),
    offset: optional(Count, "Skip this many first; 0 unless given."),
  }),
  output: Schema.Struct({
    conversations: Schema.Array(ConversationInfo),
    nextOffset: Schema.NullOr(Count),
    total: Count,
  }),
  readOnly: true,
});

export const status = defineFunction({
  title: "Check connected assistants",
  description:
    "Says which assistants are connected and how (an export or live), how fresh each one's conversations are, which exports it holds, and whether search by meaning is on.",
  id: "chat-history::status",
  input: Schema.Struct({}),
  output: Schema.Struct({
    meaning: Schema.Struct({
      embedded: Count.annotate({ description: "Passages with a vector." }),
      model: Schema.NullOr(Schema.String),
      on: Schema.Boolean,
      passages: Count,
    }),
    sources: Schema.Array(
      Schema.Struct({
        conversations: Count,
        lastImport: Schema.NullOr(
          Schema.Struct({
            at: Time,
            file: Schema.String,
            kept: Schema.NullOr(Count).annotate({
              description:
                "Stored copies that stayed because the export's was worse.",
            }),
            notKept: Schema.NullOr(NotKept).annotate({
              description:
                "What that export held that the index does not keep. Every count here is null for an import made before it was kept.",
            }),
            notRemoved: Schema.NullOr(Count).annotate({
              description:
                "Conversations of the source that export does not hold that stayed, as chat-history::import says. To let more go at once than removeAtMostPercent, raise it and import the export again.",
            }),
            skipped: Schema.NullOr(Count).annotate({
              description: "What of it could not be read, or not whole.",
            }),
          })
        ),
        messages: Count,
        newest: Schema.NullOr(Time).annotate({
          description: "The latest activity in any of its conversations.",
        }),
        running: Schema.NullOr(SourceDescription).annotate({
          description:
            "What the source's worker says of itself; null when it is not running.",
        }),
        source: SourceName,
      })
    ),
  }),
  readOnly: true,
});
