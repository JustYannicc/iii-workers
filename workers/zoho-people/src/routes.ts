// The handlers of the capabilities that wait for another route: each fails with
// NeedsAnotherRoute, naming what is missing and the route planned for it. When a route is built,
// its contract stays and only its handler here changes.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import {
  NeedsAnotherRoute,
  PLANNED,
  cancelLeaveDays,
  changeSetting,
  decideRequest,
  endBreak,
  startBreak,
  withdrawTimesheet,
} from "./contracts/routes.ts";
import type { Failure } from "./shapes.ts";

const refuse = <I, O>(
  contract: FunctionSpec<I, O, NeedsAnotherRoute | typeof Failure.Type>
) =>
  implement(contract, () =>
    Effect.gen(function* refused() {
      const log = yield* EvlogLogger;
      log.set({ "zoho-people": { planned: contract.id } });
      return yield* new NeedsAnotherRoute(
        PLANNED.get(contract.id) ?? {
          capability: contract.id,
          route: "none named",
        }
      );
    })
  );

/** Every refusing function, served beside the others. */
export const routesLive = [
  refuse(startBreak),
  refuse(endBreak),
  refuse(decideRequest),
  refuse(withdrawTimesheet),
  refuse(cancelLeaveDays),
  refuse(changeSetting),
] as const;
