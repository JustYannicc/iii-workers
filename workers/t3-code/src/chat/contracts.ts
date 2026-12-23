// The functions the harness calls to have T3 Code as an agent in iii's console
// (iii's tech-specs/2026-12-chat-harnesses). It finds them by these names.
import { Schema } from "effect";
import { CallFailed, defineFunction } from "iii-effect/contract";

import { NotFromHarness } from "../failures.ts";
import { T3Away, T3Refused } from "../t3/failures.ts";
import { message } from "./stock.ts";

const model = Schema.Struct({
  display_name: Schema.String,
  id: Schema.String,
  provider: Schema.String,
});

const provider = Schema.Struct({
  available: Schema.Boolean,
  configured: Schema.Boolean,
  default_model: Schema.optionalKey(Schema.String),
  display_name: Schema.String,
  id: Schema.String,
});

const ofTurn = { session_id: Schema.String, turn_id: Schema.String };

export const describeAgent = defineFunction({
  description:
    "Called by the harness: how T3 Code stands among the agents of iii's console, and whether it can run a chat now.",
  id: "t3-code::harness::describe",
  input: Schema.Struct({}),
  internal: true,
  output: Schema.Struct({
    capabilities: Schema.Struct({
      model: Schema.Boolean,
      steer: Schema.Boolean,
      stop: Schema.Boolean,
    }),
    description: Schema.String,
    detail: Schema.optionalKey(Schema.String),
    id: Schema.String,
    name: Schema.String,
    state: Schema.Literals(["ready", "sign_in", "soon"]),
    worker: Schema.String,
  }),
  readOnly: true,
});

export const agentModels = defineFunction({
  description:
    "Called by the harness: the coding agents of T3 Code that are ready, and their models.",
  id: "t3-code::harness::models",
  input: Schema.Struct({}),
  internal: true,
  output: Schema.Struct({
    models: Schema.Array(model),
    providers: Schema.Array(provider),
  }),
  readOnly: true,
});

export const takeTurn = defineFunction({
  description:
    "Called by the harness when a chat with T3 Code gets a message: passes it to the thread, or starts one.",
  error: NotFromHarness,
  id: "t3-code::harness::turn",
  input: Schema.Struct({
    ...ofTurn,
    cwd: Schema.optionalKey(Schema.NullOr(Schema.String)),
    message: Schema.optionalKey(message),
    model: Schema.optionalKey(Schema.NullOr(Schema.String)),
    provider: Schema.optionalKey(Schema.NullOr(Schema.String)),
    user_entry_id: Schema.optionalKey(Schema.String),
  }),
  internal: true,
  onBehalf: "nobody_else",
  output: Schema.Struct({ accepted: Schema.Boolean }),
});

export const steerTurn = defineFunction({
  description:
    "Called by the harness when a message comes while the agent works: hands it to the agent when T3 Code's agent takes one in between.",
  error: Schema.Union([NotFromHarness, T3Away, T3Refused]),
  id: "t3-code::harness::steer",
  input: Schema.Struct({
    ...ofTurn,
    message,
    user_entry_id: Schema.String,
  }),
  internal: true,
  onBehalf: "nobody_else",
  output: Schema.Struct({
    accepted: Schema.Boolean,
    reason: Schema.optionalKey(Schema.String),
  }),
});

export const cancelTurn = defineFunction({
  description:
    "Called by the harness on Stop: stops the agent's run in T3 Code.",
  error: Schema.Union([CallFailed, NotFromHarness, T3Away, T3Refused]),
  id: "t3-code::harness::cancel",
  input: Schema.Struct(ofTurn),
  internal: true,
  onBehalf: "nobody_else",
  output: Schema.Struct({ cancelling: Schema.Boolean }),
});

export const answerCard = defineFunction({
  description:
    "Called by the harness when a person answers a question card: gives the answer to the agent in T3 Code.",
  error: Schema.Union([NotFromHarness, T3Away, T3Refused]),
  id: "t3-code::harness::answer",
  input: Schema.Struct({
    ...ofTurn,
    answers: Schema.Array(
      Schema.Struct({
        choice: Schema.optionalKey(Schema.NullOr(Schema.String)),
        choices: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
        header: Schema.String,
        other: Schema.optionalKey(Schema.NullOr(Schema.String)),
      })
    ),
    dismissed: Schema.Boolean,
    question_id: Schema.String,
  }),
  internal: true,
  onBehalf: "nobody_else",
  output: Schema.Struct({ delivered: Schema.Boolean }),
});

export const chatDeleted = defineFunction({
  description:
    "Observes deleted chats: one that showed a thread of T3 Code never comes back. The thread stays in T3 Code.",
  id: "t3-code::on-chat-deleted",
  input: Schema.Struct({
    output: Schema.Struct({ session_id: Schema.String }),
  }),
  internal: true,
  onBehalf: "nobody_else",
  output: Schema.Struct({}),
});

export const turnEnded = defineFunction({
  description:
    "Observes the end of iii's turns: one the harness ended by itself is opened again while the agent still works in T3 Code.",
  id: "t3-code::on-turn-ended",
  input: Schema.Struct({
    input: Schema.Struct({
      session_id: Schema.String,
      turn_id: Schema.String,
    }),
  }),
  internal: true,
  onBehalf: "nobody_else",
  output: Schema.Struct({}),
});
