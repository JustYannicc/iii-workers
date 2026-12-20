// A call only the worker that registered a service may make: connect::accounts::device and
// connect::request-secret, whose answers hold what opens the person's content, and every door that
// sends with, renews or hands out the key of a service only its owner reads (auth.read_by: owner),
// a forced check of many accounts among them (check.ts) and a link of a key already in the store
// (keys.ts).
// The caller is the name the engine knows it by, which connect trusts; the owner is the operator's
// pin, else the worker that registered the service first (service-owners.ts). For a service only
// its owner reads, that is keyOwnerOf's answer, the one auth::get_token gives its key to as well. A
// call that names no worker is nobody's.
import { Effect, Option } from "effect";
import { CurrentInvocation, EvlogLogger } from "iii-effect";

import { services } from "./accounts.ts";
import { readByOwner } from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { declaredFor } from "./declared-entries.ts";
import { notOwner } from "./failures.ts";
import { ownerOf, PinnedOwners } from "./service-owners.ts";

/**
 * The worker that may put the key of a service only its owner reads to use: its owner, when that
 * is the worker a declaration names, the operator's pin, or else the worker named exactly like the
 * id, as registration now holds. A description stored before that rule and first taken by another
 * worker has none.
 */
export const keyOwnerOf = Effect.fnUntraced(function* keyOwnerOf(id: string) {
  const named =
    (yield* declaredFor(id))?.owner ?? (yield* PinnedOwners)[id] ?? id;
  return (yield* ownerOf(id)).pipe(Option.filter((owner) => owner === named));
});

/** Whether the calling worker owns the service. A call that names no worker is nobody's. */
export const callerOwns = Effect.fnUntraced(function* callerOwns(
  service: string
) {
  const caller = (yield* CurrentInvocation)?.caller?.worker;
  if (caller === undefined) {
    return false;
  }
  const described = yield* services.get(service);
  const owner =
    Option.isSome(described) && readByOwner(described.value)
      ? yield* keyOwnerOf(service)
      : yield* ownerOf(service);
  return Option.contains(owner, caller);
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

/**
 * Whether the caller may have a suite's stored key sent: always, unless a member of the suite is
 * a service only its owner reads, and then only for that owner.
 */
export const mayUseKeyOf = (members: readonly Service[]) => {
  const owned = members.find(readByOwner);
  return owned === undefined ? Effect.succeed(true) : callerOwns(owned.id);
};
