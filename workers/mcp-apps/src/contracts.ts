import { Schema } from "effect";
import { HttpReply, HttpRequest } from "iii-effect-adapters/http-api";
// What the door offers on the engine: the MCP endpoint, reached through iii's http worker at
// POST /mcp/:app, and the target of its observer of approval-gate's resolutions. A worker that calls it imports this file
// (`import { mcp } from "mcp-apps/contracts"`); a person points an MCP host at the address.
import { defineFunction } from "iii-effect/contract";

/** The path iii's http worker routes to the door; `:app` is the app's worker name. */
export const MCP_PATH = "/mcp/:app";

export const mcp = defineFunction({
  description:
    "The MCP endpoint of one app (POST /mcp/<app>): its functions that have a view as tools, its views as ui:// resources. Called by iii's http worker.",
  // Under guard(), each call it forwards asks the rules at the app's function, with the door as
  // its caller (an agent, to the rules); asking again here would only shut every MCP host out
  // while the rules are away.
  guard: {
    unguarded:
      "It forwards an MCP host's requests; each function it calls asks the rules itself.",
  },
  id: "mcp-apps::mcp",
  // The http worker's route target: default listings leave it out.
  internal: true,
  input: HttpRequest,
  output: HttpReply,
});

/** What `approval::on-pending-resolved` says of a held call that left approval-gate's pending list. */
export const PendingResolved = Schema.Struct({
  function_call_id: Schema.String,
  outcome: Schema.String,
  reason: Schema.optionalKey(Schema.NullOr(Schema.String)),
  session_id: Schema.String,
});

/**
 * A held call left approval-gate's pending list, as the door's observer hands the event on:
 * `allow` lets the door run the call it was waiting for.
 */
export const approvalResolved = defineFunction({
  description:
    "Releases a tool call the door holds for a person's decision in approval-gate. Run by the door's observer of approval::on-pending-resolved; any other call releases nothing.",
  guard: {
    unguarded:
      "It only wakes a call the door is waiting for, and acts only on the engine's delivery through the door's own observer.",
  },
  id: "mcp-apps::approval-resolved",
  input: Schema.Struct({ input: PendingResolved }),
  // An observer's target: default listings leave it out.
  internal: true,
  // It changes only the door's own state: which held call stops waiting.
  onBehalf: "nobody_else",
  output: Schema.Struct({ released: Schema.Boolean }),
});
