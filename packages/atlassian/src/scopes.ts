// Which of Atlassian's operations a sign-in may call at all, by the scopes it was granted.
import type { Operation, Refusal } from "./api.ts";

/**
 * Why `operation` cannot be called with a token granted `scopes`: none of the scope sets
 * Atlassian names for it is within them. Calling it anyway would be refused with 401, and two
 * refusals in a row make connect mark the sign-in broken, so it is refused here, unsent.
 */
export const scopeRefusal = (
  operation: Operation,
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
  const cheapest =
    operation.scopes.toSorted((a, b) => a.length - b.length)[0] ?? [];
  const missing = cheapest.filter((scope) => !scopes.includes(scope));
  return {
    reason: `It needs ${missing.join(" and ")}, which the ${worker} service does not ask for.`,
    route: `${missing.join(" and ")} added to the ${worker} service's scopes; every account then signs in again.`,
  };
};
