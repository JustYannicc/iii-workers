// The name the engine knows this process by. Wide events carry it as `iii.worker`, so a search by
// the name the engine shows (engine::workers::list, the console, `iii.caller.worker` on the
// callee's events) finds the worker's own events; `service` keeps the package name.
import { Config, Effect } from "effect";

import type { IIIWorker } from "./service.ts";

/**
 * A non-empty `III_WORKER_NAME` overrides the worker's own name, as it does in the SDK: Compose
 * sets it to the container's name, and a second copy run beside the first is named by hand.
 */
export const engineName = (worker: IIIWorker["Service"]) =>
  Config.String("III_WORKER_NAME").pipe(
    Config.withDefault(""),
    Effect.map((named) => (named.trim() === "" ? worker.name : named.trim())),
    Effect.orElseSucceed(() => worker.name)
  );
