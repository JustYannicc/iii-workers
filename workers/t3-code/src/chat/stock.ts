// iii's own functions this worker calls to be an agent in the console: the harness (1.22) keeps
// the turns, the session manager (1.7) the chats. Each contract names the fields used here.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

const text = Schema.optionalKey(Schema.String);

export const content = Schema.Struct({
  arguments: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  function_id: text,
  id: text,
  text,
  type: Schema.String,
});
export type Content = typeof content.Type;

/** A message in a chat, whoever wrote it: the fields of its role are set. */
export const message = Schema.Struct({
  agent: text,
  content: Schema.Array(content),
  custom_type: text,
  details: Schema.optionalKey(Schema.Json),
  function_call_id: text,
  function_id: text,
  is_error: Schema.optionalKey(Schema.Boolean),
  model: text,
  provider: text,
  role: Schema.Literals(["assistant", "custom", "function_result", "user"]),
  stop_reason: text,
  streaming: Schema.optionalKey(Schema.Boolean),
  timestamp: Schema.Finite,
});
export type Message = typeof message.Type;

const origin = Schema.optionalKey(Schema.Record(Schema.String, Schema.String));

export const send = defineFunction({
  description: "Sends a message to a chat and starts its turn.",
  id: "harness::send",
  input: Schema.Struct({
    harness: Schema.String,
    idempotency_key: Schema.String,
    message,
    session_id: Schema.String,
  }),
  output: Schema.Struct({
    queued: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
    turn_id: Schema.String,
  }),
});

export const report = defineFunction({
  description: "Reports the end of a turn another worker's agent ran.",
  id: "harness::turn::report",
  input: Schema.Struct({
    kind: Schema.Literal("completed"),
    reason: text,
    session_id: Schema.String,
    status: Schema.Literals(["cancelled", "completed", "failed"]),
    turn_id: Schema.String,
  }),
  output: Schema.Struct({ ok: Schema.Boolean }),
});

export const turnStatus = defineFunction({
  description: "The last turn of a chat and whether it still runs.",
  id: "harness::status",
  input: Schema.Struct({ session_id: Schema.String }),
  // Null for a chat that never had a turn.
  output: Schema.NullOr(
    Schema.Struct({
      status: Schema.String,
      turn_id: Schema.NullOr(Schema.String),
    })
  ),
});

export const cardQuestion = Schema.Struct({
  header: Schema.String,
  multi_select: Schema.Boolean,
  options: Schema.Array(
    Schema.Struct({ description: text, label: Schema.String })
  ),
  question: Schema.String,
});

export const openCard = defineFunction({
  description: "Opens a question card in a chat, for its running turn.",
  id: "harness::ask::open",
  input: Schema.Struct({
    question_id: Schema.String,
    request: Schema.Struct({ questions: Schema.Array(cardQuestion) }),
    session_id: Schema.String,
    turn_id: Schema.String,
  }),
  // The card as the chat draws it, handed on as it is.
  output: Schema.Json,
});

export const openCards = defineFunction({
  description: "The question cards of a chat that wait for an answer.",
  id: "harness::ask::list",
  input: Schema.Struct({
    session_id: Schema.String,
    state: Schema.Literal("open"),
  }),
  output: Schema.Struct({
    entries: Schema.Array(
      Schema.Struct({ question_id: Schema.String, turn_id: Schema.String })
    ),
  }),
});

export const withdrawCard = defineFunction({
  description: "Takes a question card back.",
  id: "harness::ask::withdraw",
  input: Schema.Struct({
    question_id: Schema.String,
    // The harness's word for a card answered on the agent's own side.
    reason: Schema.Literal("answered_in_terminal"),
    session_id: Schema.String,
  }),
  output: Schema.Unknown,
});

const metadata = Schema.optionalKey(
  Schema.NullOr(Schema.Record(Schema.String, Schema.Json))
);

export const ensureChat = defineFunction({
  description: "Creates a chat with a given id unless it is there.",
  id: "session::ensure",
  input: Schema.Struct({
    harness: Schema.String,
    metadata: Schema.Record(Schema.String, Schema.Json),
    session_id: Schema.String,
    title: Schema.String,
  }),
  output: Schema.Struct({
    created: Schema.Boolean,
    meta: Schema.Struct({
      metadata,
      title: Schema.String,
    }),
  }),
});

export const listChats = defineFunction({
  description: "Chats, in pages.",
  id: "session::list",
  input: Schema.Struct({
    cursor: text,
    harnesses: Schema.Array(Schema.String),
    limit: Schema.Int,
  }),
  output: Schema.Struct({
    next_cursor: text,
    sessions: Schema.Array(
      Schema.Struct({ session_id: Schema.String, status: text })
    ),
  }),
});

export const chatAbout = defineFunction({
  description: "One chat's metadata.",
  id: "session::get",
  input: Schema.Struct({ session_id: Schema.String }),
  output: Schema.NullOr(
    Schema.Struct({
      meta: Schema.Struct({
        // What waits in the input box, unsent.
        draft: Schema.optionalKey(Schema.NullOr(Schema.String)),
        draft_attachments: Schema.optionalKey(
          Schema.NullOr(Schema.Array(Schema.Unknown))
        ),
        // The chat this one was copied from.
        forked_from: Schema.optionalKey(Schema.NullOr(Schema.String)),
        // The agent that runs the chat.
        harness: Schema.optionalKey(Schema.NullOr(Schema.String)),
        metadata,
        title: Schema.String,
      }),
    })
  ),
});

export const patchMeta = defineFunction({
  description: "Changes a chat's title and single keys of its metadata.",
  id: "session::patch-meta",
  input: Schema.Struct({
    session_id: Schema.String,
    set: Schema.Record(Schema.String, Schema.Json),
    title: text,
    // False leaves the chat where it stands in the list.
    touch: Schema.Boolean,
  }),
  output: Schema.Unknown,
});

export const append = defineFunction({
  description: "Adds an entry to a chat; one with the same id adds nothing.",
  id: "session::append",
  input: Schema.Struct({
    entry_id: Schema.String,
    message,
    origin,
    session_id: Schema.String,
  }),
  output: Schema.Struct({ entry_id: Schema.String }),
});

export const update = defineFunction({
  description: "Replaces what an entry says.",
  id: "session::update-message",
  input: Schema.Struct({
    content: Schema.Array(content),
    entry_id: Schema.String,
    session_id: Schema.String,
    stop_reason: text,
    streaming: Schema.optionalKey(Schema.Boolean),
  }),
  output: Schema.Struct({ updated: Schema.Boolean }),
});

export const messages = defineFunction({
  description: "A chat's entries, oldest first, in pages.",
  id: "session::messages",
  input: Schema.Struct({
    cursor: text,
    include_custom: Schema.Boolean,
    limit: Schema.Int,
    session_id: Schema.String,
  }),
  output: Schema.Struct({
    messages: Schema.Array(
      Schema.Struct({
        entry_id: Schema.String,
        message: Schema.optionalKey(
          Schema.Struct({
            content: Schema.Array(content),
            role: text,
            streaming: Schema.optionalKey(Schema.Boolean),
          })
        ),
      })
    ),
    next_cursor: text,
  }),
});

export const deleteChat = defineFunction({
  description: "Deletes a chat and its entries.",
  id: "session::delete",
  input: Schema.Struct({ session_id: Schema.String }),
  output: Schema.Struct({ deleted: Schema.Boolean }),
});
