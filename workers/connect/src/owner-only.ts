// A call only the worker that registered a service may make: connect::accounts::device and
// connect::request-secret, whose answers hold what opens the person's content. The caller is the
// name the engine knows it by, which connect trusts; the owner is the operator's pin, else the
// worker that registered the service first (service-owners.ts). A call that names no worker is
// nobody's.
import { Effect, Option } from "effect";
import { CurrentInvocation, EvlogLogger } from "iii-effect";

import { notOwner } from "./failures.ts";
import { ownerOf } from "./service-owners.ts";

/** Refuses with NotOwner unless the calling worker owns the service; said on the wide event. */
export const ownerOnly = Effect.fnUntraced(function* ownerOnly(
  service: string
) {
  const log = yield* EvlogLogger;
  const caller = (yield* CurrentInvocation)?.caller?.worker;
  log.set({ connect: { caller: caller ?? "unnamed" } });
  if (
    caller === undefined ||
    !Option.contains(yield* ownerOf(service), caller)
  ) {
    log.set({ connect: { refused: "not_owner" } });
    return yield* notOwner(service);
  }
});
