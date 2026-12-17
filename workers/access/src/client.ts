import { Schema } from "effect";

export const ScopeName = Schema.String.check(
  Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/u)
);
export const Team = Schema.String.check(
  Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/u)
);
export const EntitlementSchema = Schema.Struct({
  provider: ScopeName,
  organization: ScopeName,
  workspace: ScopeName,
  project: ScopeName,
  product: ScopeName,
  group: ScopeName,
  expiresAt: Schema.Int,
});
export type Entitlement = typeof EntitlementSchema.Type;
const PrincipalSchema = Schema.Struct({
  caller: Schema.NonEmptyString,
  credential: Schema.NonEmptyString,
  team: Schema.String,
  admin: Schema.Boolean,
  expiresAt: Schema.Int,
  maxConcurrent: Schema.Int.check(Schema.isGreaterThan(0)),
  entitlements: Schema.Array(EntitlementSchema),
});
export type Principal = typeof PrincipalSchema.Type;

// This client belongs in the private relay process. Never forward a client URL or headers.
export const accessClient = (port: number) => {
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error("Invalid access port");
  }
  const verifier =
    (purpose: "verify" | "session" | "tools") =>
    async (key: string, signal?: AbortSignal): Promise<Principal> => {
      if (!validKey.test(key)) {
        throw new Error("Unauthorized");
      }
      const deadline = AbortSignal.timeout(5000);
      const response = await fetch(
        `http://127.0.0.1:${port}/internal/${purpose}`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${key}` },
          redirect: "error",
          cache: "no-store",
          signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
        }
      );
      if (response.status !== 200) {
        throw new Error("Unauthorized");
      }
      const value: unknown = await response.json();
      if (
        !Schema.is(PrincipalSchema)(value) ||
        value.expiresAt <= Date.now() ||
        (purpose !== "tools" && !Schema.is(Team)(value.team)) ||
        (purpose !== "session" && value.admin)
      ) {
        throw new Error("Unauthorized");
      }
      return value;
    };
  return {
    verify: verifier("verify"),
    // Team console only. A tools-only session may mint tools keys but has no console role.
    verifySession: verifier("session"),
    verifyTools: verifier("tools"),
  };
};

export const validKey = /^[A-Za-z0-9_-]{43}$/u;
