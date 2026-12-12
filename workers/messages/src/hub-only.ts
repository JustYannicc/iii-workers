// A backend's functions answer only the messages hub. Every rule a write passes (what it shows,
// the person's allow, the pace) is the hub's, so a backend that answered anyone would let a call
// past all of them. The caller is the engine's name for the calling worker, from the invocation;
// the hub's name is `messages` unless the backend's environment says otherwise
// (`MESSAGES_HUB_WORKER`, set by whoever runs the engine, as Compose renames workers).
import { Config, Effect } from "effect";
import { CurrentInvocation, implement } from "iii-effect";
import type { Implementation } from "iii-effect";

import { Refused } from "./model.ts";

const hubName = Config.String("MESSAGES_HUB_WORKER").pipe(
  Config.withDefault("messages"),
  Effect.orElseSucceed(() => "messages")
);

/** Refuses a call that does not come from the messages hub. */
export const fromHub = (backend: string) =>
  Effect.gen(function* checking() {
    const caller = (yield* CurrentInvocation)?.caller?.worker;
    const hub = yield* hubName;
    return caller === hub
      ? undefined
      : yield* new Refused({
          backend,
          reason: `only the messages hub calls a backend's functions, and this call came from ${caller ?? "no worker"}`,
        });
  });

/** The same function, answering only the messages hub. */
export const onlyFromHub =
  (backend: string) =>
  <I, O, E, R>(served: Implementation<I, O, E | Refused, R>) =>
    implement(served.spec, (input: I) =>
      fromHub(backend).pipe(Effect.andThen(served.handler(input)))
    );
