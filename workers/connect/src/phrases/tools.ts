// What connect::call-tool, its kit and registration say of a service's tools, by phrase id:
// connect's own words, rendered by said.ts. Never the tool a caller named, an argument or an answer.
import type { Phrases } from "../said-spec.ts";

export const toolsPhrases = {
  "tools.no-sign-in":
    "it has no sign-in for agents, and connect cannot make one yet, so nothing was sent.",
  "tools.not-made": "it has no sign-in for agents, so nothing was sent.",
  "tools.ended": "its sign-in for agents has ended, so nothing was sent.",
  "tools.not-covered":
    "its sign-in for agents was made before {{service}}'s tools were part of it, so nothing was sent.",
  "tools.no-token":
    "its sign-in for agents could not be read or renewed just now, so nothing was sent.",
  "tools.agents-ended":
    "{{suite}} refused the sign-in for agents. Everything else of this account still works.",
  "tools.sign-in-ended":
    "{{service}} refused a sign-in for agents that had just been renewed, so nothing was done.",
  "tools.sign-in-replaced":
    "another sign-in took the place of the one the call started with, so it was not sent again and nothing was done",
  "tools.only-tools":
    "agents use {{service}}'s own tools on this account, and this does not go through them, so nothing was sent. Trying again does not help.",
  "tools.way-unread":
    "what was chosen for agents on this {{service}} account could not be read just now, so nothing was sent. Try again in a moment.",
  "tools.way-unsure":
    "what was chosen for agents on another {{service}} account, which is gone, may be meant for this one, so nothing was sent. Choose again how agents use this account, in Connections.",
  "tools.redirected": "sent connect somewhere else, which it does not follow",
  "tools.nowhere": "its address for tools does not know the call",
  "tools.cut": "{{service}} got the call, and no whole answer came back",
  "tools.unclear": "{{kind}}.",
  "tools.done-before":
    "this step was sent before the person was asked about the next one, and what came of it is not known any more, so it was not sent again. Look first.",
  "tools.too-late": "it took too long, and this was not done",
  "tools.description":
    "api.tools takes the MCP server of a service people sign in to with OAuth: one https address without a query (or plain http on this machine), tools and scopes named once each, errors.at and status_at as JSON pointers, codes that errors.codes holds, day.counts for named tools, a real time zone, no field api.withhold removes from every answer, and none of site, api.secret_answers and api.discovered",
} as const satisfies Phrases<"tools">;
