// A worker that changes how its services sign in registers the new shape over its old one. A
// suite has one sign-in, so the new description would be refused beside the old ones still
// stored, and the old ones beside the new after a rollback. Instead, the members of the suite
// that sign in differently, every one of them stored as owned by the worker registering, are
// replaced: the registration is judged as if they were gone, and only once nothing refuses it and
// its own description is written are the suite's accounts, signed in the old way, marked to sign
// in again and the old members forgotten. A member another worker owns, one nobody owns or one
// only pinned is not touched, nor one used through a site's own pages when the new service is not
// (or the other way round): the registration is refused as before. Registrations run one at a
// time (registering.ts), and a member is forgotten only while it is the description that was read.
import { Effect, Option } from "effect";
import { CurrentInvocation, EvlogLogger } from "iii-effect";

import { accountsOf, membersOf, services, suiteOf } from "./accounts.ts";
import type { Service } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import { takeBackService } from "./deliver.ts";
import { say, suiteNameOf } from "./said.ts";
import { ownerOf, recordedOwnerOf } from "./service-owners.ts";
import { isWebSession } from "./web-accounts.ts";

/**
 * Everything about signing in but the scopes, which each service of a suite has its own of: the
 * sign-in, and whether and how an account gives its site.
 */
export const signInOf = (service: Service) =>
  JSON.stringify([
    service.auth.type === "oauth2"
      ? { ...service.auth, scopes: [] }
      : service.auth,
    service.site ?? null,
  ]);

/** Whether a stored member of a suite cannot stay beside a service registering into it. */
const conflicts = (member: Service, service: Service) =>
  signInOf(member) !== signInOf(service) ||
  // A service naming no suite is the suite of its own id: it takes no other members there.
  service.suite === undefined;

/** Whether the calling worker is stored as this id's owner, and no pin names another. */
const ownedBy = Effect.fnUntraced(function* ownedBy(
  id: string,
  caller: string
) {
  const recorded = yield* recordedOwnerOf(id);
  const owner = yield* ownerOf(id);
  return Option.contains(recorded, caller) && Option.contains(owner, caller);
});

/**
 * The members of the suite a service registers into that this registration replaces: those that
 * sign in differently from it, when the worker registering is stored as the owner of every one.
 * None when there is nothing to replace, or one of them is another worker's, nobody's or only
 * pinned (the registration is then judged, and refused, as before). Decides only: nothing is
 * written.
 */
export const replaceableMembers = Effect.fn("connect.replaceableMembers")(
  function* replaceableMembers(service: Service) {
    const stale = (yield* membersOf(suiteOf(service))).filter(
      (member) => member.id !== service.id && conflicts(member, service)
    );
    const caller = (yield* CurrentInvocation)?.caller?.worker;
    if (stale.length === 0 || caller === undefined || caller === "") {
      return [];
    }
    // A suite used through a site's own pages, and one that is not, never replace each other:
    // web-sessions keeps the one kind's accounts, connect the other's.
    if (
      stale.some((member) => isWebSession(member) !== isWebSession(service))
    ) {
      return [];
    }
    // Only for a service the caller may register: one it owns, or one nobody owns yet (claim
    // decides that before anything is written).
    const own = yield* ownerOf(service.id);
    if (Option.isSome(own) && own.value !== caller) {
      return [];
    }
    for (const member of stale) {
      if (!(yield* ownedBy(member.id, caller))) {
        return [];
      }
    }
    return stale;
  }
);

/**
 * After the service's own description is written: mark the suite's accounts to sign in again,
 * when a replaced member signed in differently, then forget each replaced member while it is still
 * the description that was read. Marked first, so a failure part way leaves accounts asked to sign
 * in under the new description, never used with the old credential under it; a member left behind
 * is replaced by the next registration. Answers the ids it forgot.
 */
export const replaceMembers = Effect.fn("connect.replaceMembers")(
  function* replaceMembers(service: Service, stale: readonly Service[]) {
    if (stale.length === 0) {
      return [];
    }
    // The accounts were signed in the old way: the new sign-in is asked for, never the old
    // credential used under a sign-in of another kind.
    if (stale.some((member) => signInOf(member) !== signInOf(service))) {
      const credentials = yield* Credentials;
      for (const record of yield* accountsOf(suiteOf(service))) {
        yield* credentials.broken(
          service,
          record,
          say("suite-replaced.signs-in-differently", {
            suite: suiteNameOf(service),
          })
        );
      }
    }
    const forgotten: string[] = [];
    for (const member of stale) {
      if (yield* services.takeIf(member)) {
        forgotten.push(member.id);
        yield* takeBackService(member.id).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(
              `could not take back ${member.id}'s deliveries yet`,
              cause
            )
          )
        );
      }
    }
    (yield* EvlogLogger).set({ connect: { replaced: forgotten } });
    return forgotten;
  }
);
