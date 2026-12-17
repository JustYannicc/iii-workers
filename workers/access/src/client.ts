import { Schema } from "effect";
import type { Generation } from "iii-effect-adapters/generation";

import { AccessExchangeError, transport } from "./transport.ts";

export { AccessExchangeError, isAccessOutcomeUnknown } from "./transport.ts";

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

const ReasonSchema = Schema.Literals([
  "denied",
  "forbidden",
  "rate_limited",
  "unavailable",
]);
type Reason = typeof ReasonSchema.Type;
type Purpose = "verify" | "session" | "tools";

// No driver details, response body, request or cause crosses this boundary.
export class AccessVerificationError extends Error {
  override readonly name = "AccessVerificationError";
  readonly reason: Reason;
  constructor(reason: Reason) {
    super("Access verification failed");
    this.reason = reason;
  }
}

const hasReason =
  <R extends Reason>(reason: R) =>
  <E>(
    failure: E
  ): failure is E & AccessVerificationError & { readonly reason: R } =>
    failure instanceof AccessVerificationError && failure.reason === reason;

export const isAccessDenied = hasReason("denied");
export const isAccessForbidden = hasReason("forbidden");
export const isAccessRateLimited = hasReason("rate_limited");

const Failure = Schema.Struct({
  error: Schema.Literals(["access_denied", "rate_limited"]),
});
const strict = { onExcessProperty: "error" } as const;
const decodeFailure = Schema.decodeUnknownSync(Schema.fromJsonString(Failure));
const decodePrincipal = Schema.decodeUnknownSync(
  Schema.fromJsonString(PrincipalSchema)
);

const checkReply = async (
  response: Response,
  purpose: Purpose
): Promise<Principal | Reason> => {
  const body = await response.text();
  if (response.status !== 200) {
    const { error } = decodeFailure(body, strict);
    if (response.status === 401 && error === "access_denied") {
      return "denied";
    }
    if (response.status === 403 && error === "access_denied") {
      return "forbidden";
    }
    if (response.status === 429 && error === "rate_limited") {
      return "rate_limited";
    }
    return "unavailable";
  }
  const principal = decodePrincipal(body, strict);
  if (
    principal.expiresAt <= Date.now() ||
    !(
      Schema.is(Team)(principal.team) ||
      (purpose === "tools" && principal.team === "")
    ) ||
    (purpose !== "session" && principal.admin) ||
    (purpose !== "verify" &&
      !principal.admin &&
      principal.entitlements.length > 0)
  ) {
    return "unavailable";
  }
  return principal;
};

// This client belongs in the private relay process. Never forward a client URL or headers.
export const accessClient = (port: number) => {
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error("Invalid access port");
  }
  return {
    ready: async (
      expected: Generation,
      signal?: AbortSignal
    ): Promise<boolean> => {
      try {
        await transport(port, expected, signal);
        return true;
      } catch {
        return false;
      }
    },
  };
};

export const validKey = /^[A-Za-z0-9_-]{43}$/u;

const device = new Set(["/access/v1/device/start", "/access/v1/device/poll"]);
const authenticated = new Set([
  "/access/v1/logout",
  "/access/v1/keys/issue",
  "/access/v1/keys/rotate",
]);
export type AccessPath =
  | "/access/v1/device/start"
  | "/access/v1/device/poll"
  | "/access/v1/logout"
  | "/access/v1/keys/issue"
  | "/access/v1/keys/rotate";
export type AccessExchange = (
  path: AccessPath,
  body: Uint8Array,
  session: string | undefined,
  signal: AbortSignal
) => Promise<Response>;

export const boundAccessClient = (port: number, expected: Generation) => {
  const health = accessClient(port);
  const token = { ...expected };
  const exchange: AccessExchange = async (path, body, session, signal) => {
    if (
      !(body instanceof Uint8Array) ||
      body.byteLength > 4096 ||
      !(device.has(path)
        ? session === undefined
        : authenticated.has(path) &&
          Schema.is(Schema.String)(session) &&
          validKey.test(session))
    ) {
      throw new AccessExchangeError("unavailable");
    }
    return await transport(port, token, signal, {
      path,
      key: session,
      body: Buffer.from(body),
    });
  };
  const verifier =
    (route: Purpose | "tools/consume") =>
    async (key: string, signal?: AbortSignal): Promise<Principal> => {
      if (!Schema.is(Schema.String)(key) || !validKey.test(key)) {
        throw new AccessVerificationError("denied");
      }
      let result: Principal | Reason;
      try {
        const response = await transport(port, token, signal, {
          path: `/internal/${route}`,
          key,
          body: undefined,
        });
        result = await checkReply(
          response,
          route === "tools/consume" ? "tools" : route
        );
      } catch {
        // Aborts can carry arbitrary caller-supplied reasons, including typed errors.
        throw new AccessVerificationError("unavailable");
      }
      if (Schema.is(ReasonSchema)(result)) {
        throw new AccessVerificationError(result);
      }
      return result;
    };
  return {
    ready: async (signal?: AbortSignal) => await health.ready(token, signal),
    exchange,
    verify: verifier("verify"),
    // Team console only. A tools-only session may mint tools keys but has no console role.
    verifySession: verifier("session"),
    // Verification alone does not authorize accepting a batch.
    verifyTools: verifier("tools"),
    // Never retry or fall back to verifyTools, including after an interrupted reply.
    consumeTools: verifier("tools/consume"),
  };
};
