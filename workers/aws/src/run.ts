// One tool call on AWS's managed MCP server as a target, with what it is about on its wide event,
// and its answer with credentials withheld.
import * as Effect from "effect/Effect";
import type { JsonObject } from "effect/Schema";

import type { CallResult } from "./approval-contracts.ts";
import { withhold, withholdText } from "./credentials.ts";
import { callTool } from "./mcp.ts";
import type { Tool, ToolResult } from "./mcp.ts";
import { note } from "./send.ts";
import type { Ran } from "./shapes.ts";

const resultOf = (ran: Ran, result: ToolResult): CallResult => {
  const text = result.content.flatMap((part) =>
    part.type === "text" && part.text !== undefined
      ? [withholdText(part.text)]
      : []
  );
  const answer = {
    is_error: result.isError === true,
    other_content: result.content.length - text.length,
    ran,
    text,
  };
  return result.structuredContent === undefined
    ? answer
    : { ...answer, structured: withhold(result.structuredContent) };
};

/** Call one tool as the target, with what the call is about on its wide event. */
export const runTool = (
  ran: Ran,
  tool: Tool,
  args: JsonObject,
  region?: string
) =>
  // Which account and role stay off the wide event: the mark and the tool say enough.
  note({ production: ran.production, tool }).pipe(
    Effect.andThen(callTool(ran, tool, args, region)),
    Effect.map((result) => resultOf(ran, result))
  );
