// The functions of iii's own workers a run goes through, as far as this worker reads them.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { MessageSchema } from "./message.ts";

/** The provider id and the model a run's conversation names: this worker, behind llm-router. */
export const PROVIDER = "apps";
export const MODEL = "automation";

/**
 * Sent to a run whose turn ended before the run did: the harness ends a turn after a number of steps
 * of its own. It is nobody's answer, and a run reads past it.
 */
export const GO_ON = "(This run goes on.)";

/** Who began a run. Nobody says so for an agent, another automation, or where it cannot be told. */
export const BegunBy = Schema.Literals(["person", "schedule", "event"]);
/** How a run began, kept with it. */
export interface Beginning {
  readonly begunBy?: typeof BegunBy.Type;
}

export const harnessSend = defineFunction({
  description: "Starts a turn of a conversation; the same key starts it once.",
  id: "harness::send",
  input: Schema.Struct({
    /** Named each time: no default, no profile and no account sends a run to another one. */
    harness: Schema.Literal("iii"),
    idempotency_key: Schema.String,
    message: Schema.String,
    model: Schema.Literal(MODEL),
    options: Schema.Struct({
      functions: Schema.Struct({
        allow: Schema.Array(Schema.String),
        deny: Schema.Array(Schema.String),
      }),
      max_turns: Schema.Int,
      run_begun_by: Schema.optionalKey(BegunBy),
      system_prompt: Schema.String,
      system_prompt_strategy: Schema.Literal("override"),
    }),
    provider: Schema.Literal(PROVIDER),
    session: Schema.Struct({
      kind: Schema.Literal("automation"),
      metadata: Schema.Struct({
        holds_text_of_others: Schema.Literal(true),
        started_by: Schema.Struct({ id: Schema.String, name: Schema.String }),
      }),
      title: Schema.String,
    }),
    session_id: Schema.String,
  }),
  output: Schema.Struct({ accepted: Schema.Boolean }),
});

/**
 * The same function, for a chat with an agent and a model of its own. Only iii's harness holds a chat to
 * its agent profile and asks `hold.ts`; Claude Code and Codex do neither, and run with the person's own
 * powers. So no other may ever be named here before one of them can be held as well.
 */
export const harnessStart = defineFunction({
  description: "Starts a conversation; the same key starts it once.",
  id: "harness::send",
  input: Schema.Struct({
    harness: Schema.Literal("iii"),
    idempotency_key: Schema.String,
    message: Schema.String,
    model: Schema.String,
    options: Schema.Struct({
      agent: Schema.String,
      functions: Schema.Struct({
        allow: Schema.Array(Schema.String),
        deny: Schema.Array(Schema.String),
      }),
      max_total_tokens: Schema.Int,
      max_turns: Schema.Int,
    }),
    provider: Schema.optionalKey(Schema.String),
    session: Schema.Struct({
      metadata: Schema.Struct({
        agent_profile: Schema.Struct({
          id: Schema.String,
          name: Schema.String,
        }),
        holds_text_of_others: Schema.Literal(true),
        memory_bank: Schema.String,
        started_by: Schema.Struct({ id: Schema.String, name: Schema.String }),
      }),
      title: Schema.String,
    }),
    session_id: Schema.String,
  }),
  output: Schema.Struct({ accepted: Schema.Boolean }),
});

/** A line in a conversation that starts no turn; an id that is there already changes nothing. */
export const appendEntry = defineFunction({
  description: "Adds an entry to a conversation.",
  id: "session::append",
  input: Schema.Struct({
    custom: Schema.Struct({
      custom_type: Schema.Literal("notice"),
      data: Schema.Struct({
        message: Schema.String,
        tone: Schema.Literal("warn"),
      }),
    }),
    entry_id: Schema.String,
    session_id: Schema.String,
  }),
  output: Schema.Struct({ entry_id: Schema.String }),
});

export const harnessStatus = defineFunction({
  description: "Where a conversation stands.",
  id: "harness::status",
  input: Schema.Struct({
    session_id: Schema.String,
    verbose: Schema.optionalKey(Schema.Boolean),
  }),
  // null for a conversation there is none of.
  output: Schema.NullOr(
    Schema.Struct({
      failure: Schema.optionalKey(
        Schema.NullOr(
          Schema.Struct({ code: Schema.String, retryable: Schema.Boolean })
        )
      ),
      open_asks: Schema.optionalKey(Schema.NullOr(Schema.Int)),
      // Only when asked for with `verbose`.
      pending_function_calls: Schema.optionalKey(
        Schema.NullOr(Schema.Array(Schema.String))
      ),
      status: Schema.String,
      turn_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
    })
  ),
});

export const harnessStop = defineFunction({
  description:
    "Stops a conversation's turn, one that waits for the person included.",
  id: "harness::stop",
  input: Schema.Struct({
    quiet_deadlines: Schema.Boolean,
    session_id: Schema.String,
  }),
  output: Schema.Struct({ stopping: Schema.Boolean }),
});

export const harnessDelete = defineFunction({
  description:
    "Deletes a conversation with what belongs to it, for good. Asked again, it goes on or says that it is done.",
  id: "harness::delete-session-tree",
  input: Schema.Struct({ session_id: Schema.String }),
  output: Schema.Struct({
    status: Schema.Literals(["deleting", "completed", "failed"]),
  }),
});

export const approvalsPending = defineFunction({
  description: "The calls of a conversation that wait for the person's yes.",
  id: "approval::list-pending",
  input: Schema.Struct({ session_id: Schema.String }),
  output: Schema.Struct({
    pending: Schema.Array(Schema.Struct({ session_id: Schema.String })),
  }),
});

/** Side chats included, unless it is told not to. */
export const sessionList = defineFunction({
  description: "The conversations whose record holds exactly this.",
  id: "session::list",
  input: Schema.Struct({
    limit: Schema.Int,
    metadata: Schema.Struct({ side_chat_of: Schema.String }),
  }),
  output: Schema.Struct({
    sessions: Schema.Array(Schema.Struct({ session_id: Schema.String })),
  }),
});

/** Null for a conversation that does not exist. */
export const getSession = defineFunction({
  description: "One conversation's record.",
  id: "session::get",
  input: Schema.Struct({ session_id: Schema.String }),
  output: Schema.NullOr(
    Schema.Struct({
      // Which harness runs it. Absent on one that was made without saying so.
      meta: Schema.Struct({
        created_at: Schema.optionalKey(Schema.Finite),
        harness: Schema.optionalKey(Schema.String),
      }),
    })
  ),
});

/** Asked for nothing but its word on whose chat one is: a helper's and a side chat's is the one above. */
export const harnessLinks = defineFunction({
  description: "What is linked to a chat, by the chat that holds the links.",
  id: "harness::links",
  input: Schema.Struct({ session_id: Schema.String }),
  output: Schema.Struct({ session_id: Schema.String }),
});

export const sessionMessages = defineFunction({
  description: "A conversation's messages, oldest first.",
  id: "session::messages",
  input: Schema.Struct({
    cursor: Schema.optionalKey(Schema.String),
    include_image_data: Schema.Boolean,
    limit: Schema.Int,
    session_id: Schema.String,
  }),
  output: Schema.Struct({
    messages: Schema.Array(
      Schema.Struct({
        entry_id: Schema.optionalKey(Schema.String),
        message: Schema.optionalKey(MessageSchema),
        // On what the harness wrote itself; a person's message has none.
        origin: Schema.optionalKey(Schema.Json),
      })
    ),
    next_cursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
});
