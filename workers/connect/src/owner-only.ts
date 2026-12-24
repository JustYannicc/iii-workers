// Who may put a service's accounts to use. Every request goes for the service's own worker, or one
// whoever runs the engine lists beside it (CONNECT_SENDERS): senderOnly, asked by connect::request
// and connect::request-exact.
//
// A call only the worker that registered a service may make: connect::accounts::device and
// connect::request-secret, whose answers hold what opens the person's content, and every door that
// sends with, renews or hands out the key of a service only its owner reads (auth.read_by: owner),
// a forced check of many accounts among them (check.ts) and a link of a key already in the store
// (keys.ts).
// The caller is the worker calling-worker.ts makes out from the engine's own word; the owner is the
// operator's pin, else the worker that registered the service first (service-owners.ts). For a
// service only its owner reads, that is keyOwnerOf's answer, the one auth::get_token gives its key
// to as well. A call that names no worker is nobody's.
import { Effect, Option } from "effect";
import { EvlogLogger } from "iii-effect";

import { services } from "./accounts.ts";
import { CallingWorker } from "./calling-worker.ts";
import type { Calling } from "./calling-worker.ts";
import { readByOwner } from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { usedOnlyThroughCopy } from "./copy-only.ts";
import { declaredFor } from "./declared-entries.ts";
import { notOwner, unavailable } from "./failures.ts";
import { Operator } from "./operator.ts";
import { say } from "./said.ts";
import { ownerOf, PinnedOwners } from "./service-owners.ts";
import { WORKER } from "./token-store.ts";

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

const callingNow = CallingWorker.use((worker) => worker.now);

/**
 * Whether the calling worker owns the service. A call from no worker connect can name is nobody's;
 * one the engine did not say the caller of fails as a call.
 */
export const callerOwns = Effect.fnUntraced(function* callerOwns(
  service: string
) {
  const calling = yield* callingNow;
  // Not knowing is no answer: the call fails, as one that got none, and may be made again.
  if (calling._tag === "unknown") {
    return yield* Effect.die(
      new Error("the engine did not say which worker is calling")
    );
  }
  if (calling._tag !== "worker") {
    return false;
  }
  const described = yield* services.get(service);
  const owner =
    Option.isSome(described) && readByOwner(described.value)
      ? yield* keyOwnerOf(service)
      : yield* ownerOf(service);
  return Option.contains(owner, calling.name);
});

/** The caller as the wide event names it. */
const saidOf = (calling: Calling) =>
  calling._tag === "worker" ? calling.name : calling._tag;

/**
 * The workers whoever runs the engine lets send as a service's accounts beside its own: none where
 * no list opens anything, a service only its owner reads or one used only through its copy.
 */
export const sendersBeside = Effect.fnUntraced(function* sendersBeside(
  service: Service
) {
  const { senders } = yield* Operator;
  const listed = Object.hasOwn(senders, service.id)
    ? (senders[service.id] ?? [])
    : [];
  if (
    listed.length === 0 ||
    readByOwner(service) ||
    (yield* usedOnlyThroughCopy(service))
  ) {
    return [];
  }
  return listed;
});

/**
 * Fails a request as one to try again when the engine cannot say who calls: nothing is sent, and a
 * worker that may send is not told it may not.
 */
export const callerKnown = Effect.fnUntraced(function* callerKnown(
  service: string
) {
  if ((yield* callingNow)._tag === "unknown") {
    const log = yield* EvlogLogger;
    log.set({ connect: { caller: "unknown" } });
    return yield* unavailable(service, say("owner-only.caller-unknown"));
  }
});

/**
 * Refuses a request as a service's accounts (NotOwner), before any account is read, from any worker
 * but the service's own, one listed beside it (sendersBeside) and connect itself.
 */
export const senderOnly = Effect.fnUntraced(function* senderOnly(
  service: Service
) {
  if (readByOwner(service)) {
    return yield* ownerOnly(service.id);
  }
  const log = yield* EvlogLogger;
  const calling = yield* callingNow;
  log.set({ connect: { caller: saidOf(calling), service: service.id } });
  if (calling._tag === "worker") {
    const { name } = calling;
    // An id nobody owns now (its pin was taken away) is still sent for by the worker named exactly
    // like it, the one whose registration would own it (service-owners.ts).
    const owner = Option.getOrElse(
      yield* ownerOf(service.id),
      () => service.id
    );
    if (name === WORKER || name === owner) {
      return;
    }
    if ((yield* sendersBeside(service)).includes(name)) {
      log.set({ connect: { listed_sender: true } });
      return;
    }
  }
  log.set({ connect: { refused: "not_a_sender" } });
  return yield* notOwner(service.id);
});

/** Refuses with NotOwner unless the calling worker owns the service; said on the wide event. */
export const ownerOnly = Effect.fnUntraced(function* ownerOnly(
  service: string
) {
  const log = yield* EvlogLogger;
  log.set({ connect: { caller: saidOf(yield* callingNow) } });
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
