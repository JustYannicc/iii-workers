import { HttpReply, HttpRequest } from "iii-effect-adapters/http-api";
// What the door offers on the engine: the MCP endpoint, reached through iii's http worker at
// POST /mcp/:app. A worker that calls it imports this file
// (`import { mcp } from "mcp-apps/contracts"`); a person points an MCP host at the address.
import { defineFunction } from "iii-effect/contract";

/** The path iii's http worker routes to the door; `:app` is the app's worker name. */
export const MCP_PATH = "/mcp/:app";

export const mcp = defineFunction({
  callerBound: true,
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
  // It changes nothing itself: the guard and the approval gate are asked first about each app
  // function or view reader it calls (src/admit.ts).
  onBehalf: "nobody_else",
  // The http worker's route target: default listings leave it out.
  internal: true,
  input: HttpRequest,
  output: HttpReply,
});
