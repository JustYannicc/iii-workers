// The handlers of what no route can do for an agent: each fails with NotPossible, saying why and
// what to do instead. Nothing is sent. The wide event names the function.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import {
  IMPOSSIBLE,
  NotPossible,
  updateAccountSecurity,
} from "./contracts/impossible.ts";
import type { Failure } from "./contracts/shared.ts";

const cannot = <I, O>(
  contract: FunctionSpec<I, O, NotPossible | typeof Failure.Type>
) =>
  implement(contract, () =>
    Effect.gen(function* cannotHandler() {
      const log = yield* EvlogLogger;
      log.set({ not_possible: contract.id });
      return yield* new NotPossible(
        IMPOSSIBLE.get(contract.id) ?? {
          capability: contract.id,
          reason: "no reason recorded",
        }
      );
    })
  );

/** Every function that cannot be done, served beside the others. */
export const impossible = [cannot(updateAccountSecurity)] as const;
