// What a worker that runs vendors' command-line tools as connected accounts tells connect, so an
// account's line on the Connections page names the tools that use it. Connect owns the contract; the
// worker implements `workerTools(<its name>)` and starts the handler with `yield* fromConnect`
// (worker-steps.ts). Connect asks only a running worker that whoever runs the engine lists in
// CONNECT_SENDERS, each time the page reads its list, and waits 3 seconds.
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

import { ToolsInUse } from "./tool-shapes.ts";
import { NotConnect } from "./worker-steps.ts";

export { MOST_TOOLS, ToolInUse } from "./tool-shapes.ts";
export type { Tool } from "./tool-shapes.ts";
export { fromConnect, NotConnect } from "./worker-steps.ts";

/** The one function of such a worker that connect calls: `<worker>::tools::in-use`. */
export const workerTools = (worker: string) =>
  defineFunction({
    description:
      "The command-line tools that use a connected account, for connect alone, asked when its page reads the list: each tool once per account, and whether it last answered as that account. It answers from what is known already, since connect waits 3 seconds, and lists no tool that has not run as the account yet.",
    error: NotConnect,
    id: `${worker}::tools::in-use`,
    input: Schema.Struct({}),
    internal: true,
    observable: false,
    output: Schema.Struct({ tools: ToolsInUse }),
    readOnly: true,
  });
