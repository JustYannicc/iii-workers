// The handlers of the capabilities that wait for another route: each fails with
// NeedsAnotherRoute, naming what is missing and the route planned for it.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { NeedsAnotherRoute, PLANNED, ROUTES } from "./contracts.ts";

const refuse = (contract: (typeof ROUTES)[number]) =>
  implement(contract, () =>
    Effect.gen(function* refuseHandler() {
      const log = yield* EvlogLogger;
      const planned = PLANNED.get(contract.id) ?? {
        capability: contract.id,
        route: "none named",
      };
      log.set({ "google-slides": { planned: contract.id } });
      return yield* new NeedsAnotherRoute(planned);
    })
  );

/** Every refusing function, served beside the others. */
export const routesLive = ROUTES.map(refuse);
