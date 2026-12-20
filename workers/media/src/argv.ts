// Kept dependency-free so an operator can inspect a job's plan with Node alone.
// The guard ships beside src/ here and beside dist/ in the worker bundle.
import { fileURLToPath } from "node:url";

import { commands } from "../../../packages/container-job/src/argv.ts";
import { PROXY_URL } from "../container/guard/proxy.ts";

export {
  GUARD_OUTLIVES,
  guardName,
  probeArgv,
  removeArgv,
  SHARED,
  SOCKET,
  START_SECONDS,
} from "../../../packages/container-job/src/argv.ts";
export type { RunPlan } from "../../../packages/container-job/src/argv.ts";

export const guardFiles = {
  directory: fileURLToPath(new URL("../container/guard", import.meta.url)),
  proxyUrl: PROXY_URL,
};

export const { execArgv, forwardArgv, guardArgv, guardRunArgv, runArgv } =
  commands("media", guardFiles);
