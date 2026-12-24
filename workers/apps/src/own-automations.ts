// The apps this worker adds to the engine's own: automations it keeps itself, which are no worker
// of their own. None yet.
import { Effect } from "effect";
import type { IIIWorker } from "iii-effect";

import type { App } from "./shapes.ts";

/** Every automation kept here, as an app. `apps::list` and `apps::get` show them beside the rest. */
export const ownAutomations: Effect.Effect<readonly App[], never, IIIWorker> =
  Effect.succeed([]);
