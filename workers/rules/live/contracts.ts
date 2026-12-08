// The functions the live proof calls: the throwaway probe's, and the engine's and its workers' it
// drives (iii 0.27, harness 1.14), each with only the fields the proof reads.
import { Effect, Schema } from "effect";
import { CallFailed, defineFunction } from "iii-effect";

const Account = Schema.Struct({
  account: Schema.String.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("probe-work"))
  ),
});
const Done = Schema.Struct({ account: Schema.String, did: Schema.String });

/** One of the probe's guarded functions; the facts are its own, the effect fixed per verb. */
const probeFunction = (verb: "read" | "send" | "purge", readOnly = false) =>
  defineFunction({
    description: `Throwaway: says it would ${verb} for an account. Guarded.`,
    guard: {
      facts: ({ account }) => ({
        account,
        effect: verb === "read" ? "read" : "write",
      }),
    },
    id: `probe-rules::${verb}`,
    input: Account,
    output: Done,
    readOnly,
  });

// The engine lists it as read-only, which is how approval-gate's policy learns it only reads.
export const probeRead = probeFunction("read", true);
export const probeSend = probeFunction("send");
export const probePurge = probeFunction("purge");

export const probePing = defineFunction({
  description: "Throwaway: answers, without asking the rules.",
  guard: { unguarded: "A throwaway health check for the cost measurement." },
  id: "probe-rules::ping",
  input: Account,
  output: Done,
});

/** A function of the callers' connection that calls the guarded purge: another worker's call. */
export const relay = defineFunction({
  description: "Throwaway: calls probe-rules::purge from another worker.",
  error: CallFailed,
  guard: { unguarded: "Throwaway: it only passes the call on." },
  id: "probe-rules-caller::relay",
  input: Schema.Struct({}),
  output: Done,
});

export const configurationSet = defineFunction({
  description: "Replace a configuration entry's value.",
  id: "configuration::set",
  input: Schema.Struct({ id: Schema.String, value: Schema.Unknown }),
  output: Schema.Unknown,
});

export const configurationGet = defineFunction({
  description: "Read a configuration entry's value, placeholders as written.",
  id: "configuration::get",
  input: Schema.Struct({ id: Schema.String, raw: Schema.Boolean }),
  output: Schema.Struct({ value: Schema.Unknown }),
});

export const logsList = defineFunction({
  description: "The engine's stored log records since a time.",
  id: "engine::logs::list",
  input: Schema.Struct({ limit: Schema.Int, start_time: Schema.Int }),
  output: Schema.Struct({
    logs: Schema.Array(Schema.Struct({ body: Schema.Unknown })),
  }),
});

export const publish = defineFunction({
  description: "Publish a message to a queue topic.",
  id: "iii::durable::publish",
  input: Schema.Struct({ data: Schema.Unknown, topic: Schema.String }),
  output: Schema.Unknown,
});

export const deadLetters = defineFunction({
  description: "A topic's dead-lettered messages.",
  id: "engine::queue::dlq_messages",
  input: Schema.Struct({ topic: Schema.String }),
  output: Schema.Array(Schema.Struct({ id: Schema.String })),
});

export const discardDeadLetter = defineFunction({
  description: "Discard one dead-lettered message.",
  id: "iii::queue::discard_message",
  input: Schema.Struct({ message_id: Schema.String, queue: Schema.String }),
  output: Schema.Unknown,
});

export const harnessSend = defineFunction({
  description: "Send a message to an agent session, starting a turn.",
  id: "harness::send",
  input: Schema.Struct({
    message: Schema.String,
    model: Schema.String,
    options: Schema.Struct({
      functions: Schema.Struct({ allow: Schema.Array(Schema.String) }),
      max_turns: Schema.Int,
    }),
    provider: Schema.String,
    session_id: Schema.String,
  }),
  output: Schema.Unknown,
});

export const harnessCall = defineFunction({
  description:
    "Call one function for an agent session, through the harness's policy and hooks.",
  id: "harness::function::call",
  input: Schema.Struct({
    call: Schema.Struct({
      arguments: Schema.Unknown,
      function_id: Schema.String,
      id: Schema.String,
    }),
    session_id: Schema.String,
  }),
  output: Schema.Struct({
    content: Schema.Array(
      Schema.Struct({ text: Schema.optional(Schema.String) })
    ),
    is_error: Schema.Boolean,
  }),
});

export const deleteSessionTree = defineFunction({
  description: "Cancel and delete a session and its children.",
  id: "harness::delete-session-tree",
  input: Schema.Struct({ session_id: Schema.String }),
  output: Schema.Unknown,
});
