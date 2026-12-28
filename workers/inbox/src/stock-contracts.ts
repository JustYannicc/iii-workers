import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

const optionalString = Schema.optionalKey(Schema.String);
const optionalInt = Schema.optionalKey(Schema.Int);

// The harness adds kinds and states between its releases. Those Inbox only shows, or compares with
// the ones it knows, are text here, so a new one never fails the answer it comes in.
export const needYouItem = Schema.Struct({
  id: Schema.String,
  /** "question" and "approval" are read further. Any other is opened in its conversation. */
  kind: Schema.String,
  session_id: Schema.String,
  root_session_id: Schema.String,
  parent_session_id: optionalString,
  ref: Schema.Struct({
    question_id: optionalString,
    function_call_id: optionalString,
    /** What an action hangs on: an observer, a timer, a command. */
    entry_ids: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
  since_ms: Schema.Int,
  harness: Schema.String,
  subagent: Schema.optionalKey(Schema.Struct({ name: Schema.String })),
  title: optionalString,
  summary: Schema.String,
});
export type NeedYouItem = typeof needYouItem.Type;

export const needsYouList = defineFunction({
  id: "harness::needs-you::list",
  description:
    "Lists open questions and held calls across the harness sessions.",
  input: Schema.Struct({
    root_session_id: optionalString,
    session_id: optionalString,
  }),
  output: Schema.Struct({
    // Read one by one as `needYouItem` (stock-lookup.ts): one bad row must not cost the others.
    items: Schema.Array(Schema.Unknown),
    revision: Schema.Int,
  }),
});

export const askQuestion = Schema.Struct({
  header: Schema.String,
  question: Schema.String,
  multi_select: Schema.Boolean,
  options: Schema.Array(
    Schema.Struct({
      label: Schema.String,
      description: optionalString,
      recommended: Schema.optionalKey(Schema.Boolean),
    })
  ),
});

export const askEntry = Schema.Struct({
  session_id: Schema.String,
  question_id: Schema.String,
  asked_by: optionalString,
  questions: Schema.Array(askQuestion),
  about: Schema.Struct({
    class: Schema.String,
    why: optionalString,
  }),
  asked_at: Schema.Int,
  expires_at: optionalInt,
  /** Only "open" takes an answer. */
  state: Schema.String,
  /** Only "answered" says that an answer arrived. */
  outcome: optionalString,
  deliver_to: optionalString,
  permission: Schema.optionalKey(Schema.Unknown),
  trust: Schema.optionalKey(Schema.Unknown),
  terminal: Schema.optionalKey(Schema.Unknown),
  relay: Schema.optionalKey(Schema.Unknown),
  withdraw: Schema.optionalKey(Schema.Unknown),
});
export type AskEntry = typeof askEntry.Type;

export const askList = defineFunction({
  id: "harness::ask::list",
  description: "Lists durable question entries, including open asks.",
  input: Schema.Struct({
    session_id: optionalString,
    state: Schema.optionalKey(
      Schema.Literals([
        "open",
        "answering",
        "answered",
        "dismissed",
        "withdrawn",
        "expired",
      ])
    ),
    limit: optionalInt,
    cursor: optionalString,
  }),
  output: Schema.Struct({
    entries: Schema.Array(askEntry),
    cursor: optionalString,
  }),
});

export const askAnswer = defineFunction({
  id: "harness::ask::answer",
  description: "Answers one open harness question card.",
  input: Schema.Struct({
    session_id: Schema.String,
    question_id: Schema.String,
    answers: Schema.Array(
      Schema.Struct({
        header: Schema.String,
        choice: optionalString,
        choices: Schema.optionalKey(Schema.Array(Schema.String)),
        other: optionalString,
      })
    ),
    by: Schema.Struct({
      channel: Schema.Literals([
        "chat",
        "control-plane",
        "kanban",
        "expiry",
        "notification",
        "message",
      ]),
      user: optionalString,
    }),
  }),
  output: askEntry,
});

export const pendingRecord = Schema.Struct({
  session_id: Schema.String,
  turn_id: optionalString,
  function_call_id: Schema.String,
  function_id: Schema.String,
  namespace: optionalString,
  implicit_namespace: optionalString,
  // The approval gate redacts and clips this before retaining or returning it.
  arguments_excerpt: Schema.optionalKey(Schema.Json),
  /** Who asks: the chat's title or, for a call from outside iii's chats, a name nobody checked. */
  asked_by: optionalString,
  /** The worker that handed the call to the gate, as the engine names it: no proof, see the README. */
  held_by: optionalString,
  outside_chat: Schema.optionalKey(Schema.Boolean),
  pending_at: Schema.Int,
  session_title: optionalString,
  summary: optionalString,
  session_description: optionalString,
  depth: optionalInt,
  assistant_excerpt: optionalString,
  kind: Schema.Literals(["function", "filesystem_access"]),
  approved: Schema.optionalKey(Schema.Boolean),
  access_request: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ requested_root: optionalString }))
  ),
});
export type PendingRecord = typeof pendingRecord.Type;

export const getPending = defineFunction({
  id: "approval::get-pending",
  description: "Reads one pending approval record by session and call id.",
  input: Schema.Struct({
    session_id: Schema.String,
    function_call_id: Schema.String,
  }),
  output: Schema.NullOr(Schema.Struct({ pending: pendingRecord })),
});
