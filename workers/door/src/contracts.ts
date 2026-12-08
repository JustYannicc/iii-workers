// What the door offers on the engine: one function, the MCP endpoint, reached through iii's http
// worker at POST /mcp/:app. A worker that calls it imports this file
// (`import { mcp } from "signalbox-door/contracts"`); a person points an MCP host at the address.
import { defineFunction } from "iii-effect";
import { HttpReply, HttpRequest } from "iii-effect-adapters/http-api";

/** The path iii's http worker routes to the door; `:app` is the app's worker name. */
export const MCP_PATH = "/mcp/:app";

export const mcp = defineFunction({
  description:
    "The MCP endpoint of one app (POST /mcp/<app>): its functions that have a view as tools, its views as ui:// resources. Called by iii's http worker.",
  id: "door::mcp",
  // The http worker's route target: default listings leave it out.
  internal: true,
  input: HttpRequest,
  output: HttpReply,
});
