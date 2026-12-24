// What connect::call-tool, its kit and registration say of a service's tools, by phrase id:
// connect's own words, rendered by said.ts. Never the tool a caller named, an argument or an answer.
import type { Phrases } from "../said-spec.ts";

export const toolsPhrases = {
  "tools.none":
    "{{service}} declares no tools (api.tools): send it a request instead",
  "tools.not-listed":
    "{{service}}'s api.tools does not name the tool it was asked for",
  "tools.no-sign-in":
    "it has no sign-in for agents, and connect cannot make one yet, so nothing was sent.",
  "tools.sign-in-ended":
    "{{service}} refused a sign-in for agents that had just been renewed, so nothing was done.",
  "tools.sign-in-replaced":
    "another sign-in took the place of the one the call started with, so it was not sent again and nothing was done",
  "tools.redirected": "sent connect somewhere else, which it does not follow",
  "tools.cut": "{{service}} got the call, and no whole answer came back",
  "tools.unclear": "{{kind}}.",
  "tools.too-late": "it took too long, and nothing was done",
  "tools.description":
    "api.tools takes the MCP server of a service people sign in to with OAuth: one https address without a query (or plain http on this machine), tools named once each, errors.at and status_at as JSON pointers, codes that errors.codes holds, day.counts for named tools, a real time zone, no field api.withhold removes from every answer, and none of site, api.secret_answers and api.discovered",
} as const satisfies Phrases<"tools">;
