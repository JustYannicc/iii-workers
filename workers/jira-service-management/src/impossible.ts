// The handlers of what no route can do for an agent: each fails with NotPossible, saying why and
// what to do instead. The wide event names the function.
import { Effect } from "effect";
import { implement } from "iii-effect";
import { refusing } from "person-approval";

import {
  IMPOSSIBLE,
  NotPossible,
  setPortalPassword,
} from "./contracts/impossible.ts";
import { LOG } from "./site.ts";

const why = ({ id }: { readonly id: string }) =>
  new NotPossible(
    IMPOSSIBLE.get(id) ?? { capability: id, reason: "no reason recorded" }
  );

/** Every function that cannot be done, served beside the others. */
export const impossible = [
  implement(
    setPortalPassword,
    refusing(
      setPortalPassword,
      () => why(setPortalPassword),
      () => Effect.succeed({ [LOG]: { not_possible: setPortalPassword.id } })
    )
  ),
] as const;
