// The handler of what no route can do for an agent: it fails with NotPossible, saying why and what to
// do instead. Nothing is sent.
import { implement } from "iii-effect";
import { refusing } from "person-approval";

import {
  IMPOSSIBLE,
  NotPossible,
  updateAccountSecurity,
} from "./contracts/impossible.ts";

/** Every function that cannot be done, served beside the others. */
export const impossible = [
  implement(
    updateAccountSecurity,
    refusing(
      updateAccountSecurity,
      () =>
        new NotPossible(
          IMPOSSIBLE.get(updateAccountSecurity.id) ?? {
            capability: updateAccountSecurity.id,
            reason: "no reason recorded",
          }
        )
    )
  ),
] as const;
