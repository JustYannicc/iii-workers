import { Schema } from "effect";
import type { Generation } from "iii-effect-adapters/generation";

import { keyId, page, pageOffset, pageSize } from "./key-page.ts";
import type { AccessKeyPage } from "./key-page.ts";
import { AccessExchangeError, transport } from "./transport.ts";

export type { AccessKey, AccessKeyPage } from "./key-page.ts";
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
  directoryRevision: Schema.optionalKey(
    Schema.Int.check(
      Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })
    )
  ),
  directoryHistory: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u))
  ),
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
  "missing",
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
export const isAccessKeyMissing = hasReason("missing");
export const isAccessForbidden = hasReason("forbidden");
export const isAccessRateLimited = hasReason("rate_limited");

const Failure = Schema.Struct({
  error: Schema.Literals(["access_denied", "rate_limited", "key_missing"]),
});
const strict = { onExcessProperty: "error" } as const;
const decodeFailure = Schema.decodeUnknownSync(Schema.fromJsonString(Failure));
const decodePrincipal = Schema.decodeUnknownSync(
  Schema.fromJsonString(PrincipalSchema)
);

const refusal = (status: number, body: string): Reason => {
  const { error } = decodeFailure(body, strict);
  if (status === 401 && error === "access_denied") {
    return "denied";
  }
  if (status === 403 && error === "access_denied") {
    return "forbidden";
  }
  if (status === 429 && error === "rate_limited") {
    return "rate_limited";
  }
  if (status === 404 && error === "key_missing") {
    return "missing";
  }
  return "unavailable";
};
const checkReply = async (
  response: Response,
  purpose: Purpose,
  key: string
): Promise<Principal | Reason> => {
  const body = await response.text();
  if (response.status !== 200) {
    const reason = refusal(response.status, body);
    return reason === "missing" ? "unavailable" : reason;
  }
  const principal = decodePrincipal(body, strict);
  if (
    // A principal carrying the key it verified would take the key into routing
    // and accounting. Check the decoded value: the reply may escape characters.
    JSON.stringify(principal).includes(key) ||
    principal.expiresAt <= Date.now() ||
    (principal.directoryRevision === undefined) !==
      (principal.directoryHistory === undefined) ||
    (purpose === "session" && principal.directoryRevision !== undefined) ||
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

const decodePage = Schema.decodeUnknownSync(Schema.fromJsonString(page));
const decodeRevoked = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ revoked: Schema.Literal(true) }))
);
const requireSession = (session: string) => {
  if (!Schema.is(Schema.String)(session) || !validKey.test(session)) {
    throw new AccessVerificationError("denied");
  }
};

const adminReply = async (response: Response, write: boolean) => {
  const failure = () =>
    new AccessExchangeError(write ? "outcome_unknown" : "unavailable");
  let reason: Reason;
  try {
    const body = await response.text();
    if (response.status === 200) {
      return body;
    }
    reason = refusal(response.status, body);
  } catch {
    throw failure();
  }
  if (reason === "unavailable" || (!write && reason === "missing")) {
    throw failure();
  }
  throw new AccessVerificationError(reason);
};

// Sign-in routes carry no session: device sign-in and administrator sign-in.
const device = new Set([
  "/access/v1/device/start",
  "/access/v1/device/poll",
  "/access/v1/admin/start",
  "/access/v1/admin/complete",
]);
const authenticated = new Set([
  "/access/v1/logout",
  "/access/v1/keys/issue",
  "/access/v1/keys/rotate",
]);
export type AccessPath =
  | "/access/v1/device/start"
  | "/access/v1/device/poll"
  | "/access/v1/admin/start"
  | "/access/v1/admin/complete"
  | "/access/v1/logout"
  | "/access/v1/keys/issue"
  | "/access/v1/keys/rotate";
export type AccessExchange = (
  path: AccessPath,
  body: Uint8Array,
  session: string | undefined,
  signal: AbortSignal
) => Promise<Response>;

export const boundAccessClient = (
  port: number,
  expected: Generation,
  fresh?: () => boolean
) => {
  const health = accessClient(port);
  const token = { ...expected };
  const listKeys = async (
    session: string,
    offset: number,
    signal: AbortSignal
  ): Promise<AccessKeyPage> => {
    requireSession(session);
    if (!Schema.is(pageOffset)(offset)) {
      throw new AccessExchangeError("unavailable");
    }
    const response = await transport(port, token, signal, {
      fresh,
      method: "GET",
      path: `/internal/keys?offset=${offset}`,
      key: session,
      body: undefined,
    });
    const data = await adminReply(response, false);
    try {
      const result = decodePage(data, strict);
      const { keys, next } = result;
      if (
        (next !== null &&
          (keys.length !== pageSize || next !== offset + pageSize)) ||
        new Set(keys.map((item) => item.credential)).size !== keys.length
      ) {
        throw new AccessExchangeError("unavailable");
      }
      return result;
    } catch {
      throw new AccessExchangeError("unavailable");
    }
  };
  const revokeKey = async (
    session: string,
    credential: string,
    signal: AbortSignal
  ) => {
    requireSession(session);
    if (!Schema.is(keyId)(credential)) {
      throw new AccessExchangeError("unavailable");
    }
    const response = await transport(port, token, signal, {
      fresh,
      method: "POST",
      path: "/internal/keys/revoke",
      key: session,
      body: Buffer.from(JSON.stringify({ credential })),
    });
    const data = await adminReply(response, true);
    try {
      return decodeRevoked(data, strict);
    } catch {
      throw new AccessExchangeError("outcome_unknown");
    }
  };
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
      fresh,
      method: "POST",
      path,
      key: session,
      body: Buffer.from(body),
    });
  };
  const verifier =
    (route: Purpose | "tools/consume", onUnsent?: () => void) =>
    async (key: string, signal?: AbortSignal): Promise<Principal> => {
      if (!Schema.is(Schema.String)(key) || !validKey.test(key)) {
        throw new AccessVerificationError("denied");
      }
      let result: Principal | Reason;
      try {
        const response = await transport(port, token, signal, {
          fresh,
          method: "POST",
          path: `/internal/${route}`,
          onUnsent,
          key,
          body: undefined,
        });
        result = await checkReply(
          response,
          route === "tools/consume" ? "tools" : route,
          key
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
    listKeys,
    revokeKey,
    exchange,
    verify: verifier("verify"),
    // Team console only. A tools-only session may mint tools keys but has no console role.
    verifySession: verifier("session"),
    // Verification alone does not authorize accepting a batch.
    verifyTools: verifier("tools"),
    // Never retry or fall back to verifyTools, including after an interrupted reply.
    consumeTools: async (
      key: string,
      signal?: AbortSignal,
      onUnsent?: () => void
    ) => await verifier("tools/consume", onUnsent)(key, signal),
  };
};
