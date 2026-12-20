// A call only the worker that registered a service may make: connect::accounts::device and
// connect::request-secret, whose answers hold what opens the person's content, and every door that
// sends with, renews or hands out the key of a service only its owner reads (auth.read_by: owner),
// a forced check of many accounts among them (check.ts).
// The caller is the name the engine knows it by, which connect trusts; the owner is the operator's
// pin, else the worker that registered the service first (service-owners.ts). A call that names no
// worker is nobody's.
import { Effect, Option } from "effect";
import { CurrentInvocation, EvlogLogger } from "iii-effect";

import { readByOwner } from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { notOwner } from "./failures.ts";
import { ownerOf } from "./service-owners.ts";

/** Whether the calling worker owns the service. A call that names no worker is nobody's. */
export const callerOwns = Effect.fnUntraced(function* callerOwns(
  service: string
) {
  const caller = (yield* CurrentInvocation)?.caller?.worker;
  return (
    caller !== undefined && Option.contains(yield* ownerOf(service), caller)
  );
});

/** Refuses with NotOwner unless the calling worker owns the service; said on the wide event. */
export const ownerOnly = Effect.fnUntraced(function* ownerOnly(
  service: string
) {
  const log = yield* EvlogLogger;
  const caller = (yield* CurrentInvocation)?.caller?.worker;
  log.set({ connect: { caller: caller ?? "unnamed" } });
  if (!(yield* callerOwns(service))) {
    log.set({ connect: { refused: "not_owner" } });
    return yield* notOwner(service);
  }
});

/**
 * For a service only its owner reads, refuses (NotOwner) every caller but its owner, before any
 * account or key is read; any other service passes as before.
 */
export const ownerOnlyWhenReadByOwner = (service: Service) =>
  readByOwner(service) ? ownerOnly(service.id) : Effect.void;
