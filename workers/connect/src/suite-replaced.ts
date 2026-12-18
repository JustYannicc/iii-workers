// A worker that changes how its services sign in registers the new shape over its old one. A
// suite has one sign-in, so the new description would be refused beside the old ones still
// stored, and the old ones beside the new after a rollback. Instead, the members of the suite
// that sign in differently, every one of them owned by the worker registering, are forgotten as
// connect::services::remove forgets them, before the registration is judged; and the suite's
// accounts, signed in the old way, are marked to sign in again, never used with a credential of
// another kind. A member another worker owns is not touched, nor one used through a site's own
// pages when the new service is not (or the other way round): the registration is refused as
// before.
import { Effect, Option } from "effect";
import { CurrentInvocation, EvlogLogger } from "iii-effect";

import { accountsOf, membersOf, services, suiteOf } from "./accounts.ts";
import type { Service } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import { takeBackService } from "./deliver.ts";
import { say, suiteNameOf } from "./said.ts";
import { ownerOf } from "./service-owners.ts";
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

/**
 * Forget the members of the suite a service registers into that sign in differently from it,
 * when the worker registering owns every one of them, and mark the suite's accounts to sign in
 * again. Answers the ids it forgot; none when there is nothing to replace, or another worker owns
 * one of them (the registration is then judged, and refused, as before).
 */
export const replacedOwnMembers = Effect.fn("connect.replacedOwnMembers")(
  function* replacedOwnMembers(service: Service) {
    const suite = suiteOf(service);
    const stale = (yield* membersOf(suite)).filter(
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
    // Only for a service the caller may register: one it owns, or one nobody owns yet.
    const own = yield* ownerOf(service.id);
    if (Option.isSome(own) && own.value !== caller) {
      return [];
    }
    for (const member of stale) {
      const owner = yield* ownerOf(member.id);
      if (Option.isNone(owner) || owner.value !== caller) {
        return [];
      }
    }
    const log = yield* EvlogLogger;
    for (const member of stale) {
      yield* takeBackService(member.id).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            `could not take back ${member.id}'s deliveries yet`,
            cause
          )
        )
      );
      yield* services.remove(member.id);
    }
    const forgotten = stale.map(({ id }) => id);
    log.set({ connect: { replaced: forgotten } });
    // The accounts were signed in the old way: the new sign-in is asked for, never the old
    // credential used under a sign-in of another kind.
    if (stale.some((member) => signInOf(member) !== signInOf(service))) {
      const credentials = yield* Credentials;
      for (const record of yield* accountsOf(suite)) {
        yield* credentials.broken(
          service,
          record,
          say("suite-replaced.signs-in-differently", {
            suite: suiteNameOf(service),
          })
        );
      }
    }
    return forgotten;
  }
);
