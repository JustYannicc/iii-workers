// What a command-line tool on an account looks like, shared by the contract a worker implements
// (worker-tools.ts) and the list connect's page reads (contracts.ts). Schemas only, so a page that
// bundles connect's contracts carries nothing that runs.
import * as Schema from "effect/Schema";

import { AccountLabel, slug } from "./service-contract.ts";

/** The most tools one worker lists. */
export const MOST_TOOLS = 100;

/** One command-line tool, and the connected account it acts as. */
export const ToolInUse = Schema.Struct({
  account: AccountLabel,
  name: Schema.String.check(
    Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/u)
  ).annotate({ description: "The tool's own name, as people type it." }),
  service: slug("The id of the service whose account it is."),
  works: Schema.Boolean.annotate({
    description: "Whether the tool itself last answered as that account.",
  }),
});
export type Tool = typeof ToolInUse.Type;

/** Every tool a worker lists. */
export const ToolsInUse = Schema.Array(ToolInUse).check(
  Schema.isMaxLength(MOST_TOOLS)
);
