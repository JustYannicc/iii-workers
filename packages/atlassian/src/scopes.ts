// Which of Atlassian's operations a sign-in may call at all, by the scopes it was granted.
import type { defineService } from "connect/service";
import { SignInRequired } from "connect/service";
import { Effect } from "effect";

import { findAccount } from "./accounts.ts";
import type { Operation, Refusal } from "./api.ts";

/** What of an operation says who may call it. */
type Callable = Pick<Operation, "oauth" | "scopes">;

/** What `scopes` lack of the smallest set that lets a token call `operation`. */
const missingOf = (operation: Callable, scopes: readonly string[]) => {
  const cheapest =
    operation.scopes.toSorted((a, b) => a.length - b.length)[0] ?? [];
  return cheapest.filter((scope) => !scopes.includes(scope));
};

/**
 * Why `operation` cannot be called with a token granted `scopes`: none of the scope sets
 * Atlassian names for it is within them. Calling it anyway would be refused with 401, and two
 * refusals in a row make connect mark the sign-in broken, so it is refused here, unsent.
 */
export const scopeRefusal = (
  operation: Callable,
  scopes: readonly string[],
  worker: string
): Refusal | undefined => {
  if (!operation.oauth) {
    return {
      reason:
        "Atlassian offers it only to an app's own credential (Connect, Forge) or to basic authentication, not to a person's sign-in.",
      route: `An app credential or an API token account for ${worker} through connect.`,
    };
  }
  if (
    operation.scopes.length === 0 ||
    operation.scopes.some((set) => set.every((scope) => scopes.includes(scope)))
  ) {
    return undefined;
  }
  const missing = missingOf(operation, scopes);
  return {
    reason: `It needs ${missing.join(" and ")}, which the ${worker} service does not ask for.`,
    route: `${missing.join(" and ")} added to the ${worker} service's scopes; every account then signs in again.`,
  };
};

type Kit = Pick<ReturnType<typeof defineService>, "find" | "id">;

/**
 * Holds a call that needs one of the service's `more_scopes` to what its account was granted, by
 * connect's record of the sign-in, before anything is sent: an account signed in before they were
 * asked for is told to sign in again, and stays as it is. Sending it would answer 401, and two of
 * those make connect mark the sign-in broken. `lookUps` says which scopes what is read for an
 * operation needs beside its own: they are held the same way, since a look-up can answer 401 too.
 */
export const grantedLater =
  <O extends Callable = Callable>(
    kit: Kit,
    lookUps: (operation: O) => readonly string[] = () => []
  ) =>
  (named: string | undefined, operation: O) =>
    findAccount(kit)(named).pipe(
      // An API token has no scopes on connect's record: Atlassian itself says what it may do.
      Effect.flatMap(({ account, scopes, secret, sign_in_url }) => {
        const own =
          scopeRefusal(operation, scopes, kit.id) === undefined
            ? []
            : missingOf(operation, scopes);
        const missing = new Set([
          ...own,
          ...lookUps(operation).filter((scope) => !scopes.includes(scope)),
        ]);
        return secret !== undefined || missing.size === 0
          ? Effect.void
          : Effect.fail(
              new SignInRequired({
                account,
                reason: `the sign-in did not grant ${[...missing].join(" and ")}, which this needs; signing in again asks for it.`,
                service: kit.id,
                sign_in_url,
              })
            );
      })
    );
