// A worker with durable workflows serves `<worker>::workflow::sweep` for its cron tick, which
// iii-effect-workflow registers outside src/contracts.ts. Only the tick and the worker's own clocks
// call it, so its worker denies it to agents, as agent-guard's default does.
import { sweepFunction } from "../packages/iii-effect-workflow/src/sweep.ts";

/** The sweep the worker serves, if its source uses iii-effect-workflow. */
export const workflowSweeps = (
  name: string,
  sources: readonly { readonly text: string }[]
): string[] =>
  sources.some((file) => /from ["']iii-effect-workflow["']/u.test(file.text))
    ? [sweepFunction(name).id]
    : [];

/** Each sweep iii-permissions.yaml does not deny. */
export const sweepProblems = (
  sweeps: readonly string[],
  permissions: string
): string[] =>
  sweeps.flatMap((id) =>
    permissions.includes(`"!${id}"`)
      ? []
      : [
          `iii-permissions.yaml does not deny ${id}, which iii-effect-workflow serves for its cron tick. Fix: add \`- "!${id}"\``,
        ]
  );
