// Two sign-ins of one person saved at once: the first is held as it writes its account, until the
// second has written its own sign-in, or shown for a moment that it waits its turn.
import { Effect } from "effect";
import { waitFor } from "iii-effect";
import { stateSwap } from "iii-effect/state";

import { tokenName } from "../src/token-store.ts";
import { inScope } from "./harness.ts";
import type { Intercept, World } from "./harness.ts";

export const firstSaveHeld = (service: string) => {
  let world: Pick<World, "secrets"> | undefined;
  let held = false;
  const bothKept = () => {
    const names = [...(world?.secrets.keys() ?? [])];
    return (
      names.filter((name) => name.startsWith(tokenName(service, ""))).length > 1
    );
  };
  const intercept: Intercept = ({ functionId, payload }, proceed) => {
    if (
      held ||
      functionId !== stateSwap.id ||
      !inScope("connect.accounts")(payload)
    ) {
      return proceed;
    }
    held = true;
    return waitFor("the second sign-in to be kept too", bothKept, {
      within: "500 millis",
    }).pipe(Effect.exit, Effect.andThen(proceed));
  };
  return {
    intercept,
    /** The world whose sign-ins it counts, once there is one. */
    watch: (made: Pick<World, "secrets">) => {
      world = made;
    },
  };
};
