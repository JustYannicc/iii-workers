import { Schema } from "effect";

import {
  NoticeError,
  bounded,
  boundedBytes,
  malformed,
  request,
  routeUnavailable,
} from "./access.ts";
import type { Runtime } from "./access.ts";
import type { RebaselineCommand } from "./rebaseline.ts";

const routes = {
  start: ["/access/v1/admin/start", 10_000],
  complete: ["/access/v1/admin/complete", 10_000],
  logout: ["/access/v1/logout", 10_000],
  keys: ["/access/v1/keys/list", 10_000],
  revoke: ["/access/v1/keys/revoke", 10_000],
  policy: ["/pool/v1/models/policy", 15_000],
  set: ["/pool/v1/models/set-enabled", 15_000],
  disconnect: ["/pool/v1/accounts/disconnect", 160_000],
  status: ["/pool/v1/sign-in/status", 15_000],
  connect: ["/pool/v1/sign-in/start", 30_000],
  finish: ["/pool/v1/sign-in/complete", 30_000],
} as const;
type Route = keyof typeof routes;
export interface AdminSession {
  readonly expiresAt: number;
  readonly post: (
    route: Exclude<Route, "start" | "complete" | "logout">,
    body: Schema.Json
  ) => Promise<Schema.Json>;
  readonly containsSecret: (text: string) => boolean;
  readonly rebaselineEnrollment: (command: RebaselineCommand) => void;
}
export const unconfirmed = (route: Route) => {
  const messages: Partial<Record<Route, string>> = {
    status:
      "Could not check connectivity right now. Retry pools admin status <account> --url <same-origin> later. Do not repeat the sign-in.",
    disconnect:
      "Disconnect unconfirmed. Run pools admin status <account> --url <same-origin>. Check pool_account_audit and pool_admin_audit. Repeating the same disconnect is safe before any new sign-in. Do not sign in again until status says the account was disconnected by an administrator.",
    revoke:
      "Key revocation unconfirmed. Check pools admin keys --url <same-origin> and the private audit log before deciding whether to try again.",
    set: "Policy change unconfirmed. Read pools admin models --url <same-origin> and check the private audit log before deciding whether to try again.",
    connect:
      "Account sign-in may have started. No link was returned. Run pools admin status <account> --url <same-origin>. Wait up to five minutes for the pending sign-in to expire before starting again.",
    finish:
      "Account connection unconfirmed. Run pools admin status <account> --url <same-origin>. Compare the account slot with the private audit log before retrying. Never resubmit the callback.",
    complete:
      "Administrator sign-in unconfirmed. The code may have been used. Never resubmit it.",
  };
  return new NoticeError(
    messages[route] ??
      "Gateway unreachable or invalid reply. Check the gateway and try again later."
  );
};

const badRequest = (route: Route, code: string | undefined) => {
  if (route === "set" && code === "model_unavailable") {
    return new NoticeError(
      "Model unavailable. Check the provider and model in pools admin models --url <same-origin>."
    );
  }
  if (route === "complete" && code === "expired_token") {
    return new NoticeError("Administrator sign-in expired. Start again.");
  }
  if (route === "complete" && code === "access_denied") {
    return new NoticeError("Administrator access denied.");
  }
  if (route === "status") {
    return new NoticeError("Unknown account slot.");
  }
  return new NoticeError("Invalid administrator request (HTTP 400).");
};
const missing = (route: Route, code: string | undefined) => {
  if (route === "revoke" && code === "key_missing") {
    return new NoticeError("Key not found or already revoked.");
  }
  if (route === "start" || route === "complete") {
    return new NoticeError(
      "Administrator sign-in route unavailable (HTTP 404). Check the origin and Access configuration."
    );
  }
  return routeUnavailable();
};
const unavailable = (route: Route, code: string | undefined) => {
  if (route === "status") {
    return unconfirmed(route);
  }
  if (route === "set") {
    return code === "managed_unavailable"
      ? new NoticeError(
          "Policy change was not applied. Check pools admin models --url <same-origin>."
        )
      : unconfirmed(route);
  }
  return new NoticeError(
    "Service unavailable (HTTP 503). Start a new command later."
  );
};

const conflict = (route: Route) => {
  if (route === "set") {
    return new NoticeError(
      "Policy revision conflict or missing target. Read pools admin models --url <same-origin> again before deciding whether to change it."
    );
  }
  if (route === "connect" || route === "finish") {
    return new NoticeError(
      "Sign-in blocked (HTTP 409). Check the account slot with pools admin status <account> --url <same-origin> and the private audit log before starting a new sign-in."
    );
  }
  return new NoticeError("Administrator request failed (HTTP 409).");
};

const commonRefusals = [
  [400, "invalid_request"],
  [401, "access_denied"],
  [403, "access_denied"],
  [413, "request_too_large"],
  [429, "rate_limited"],
] as const;

const writeRefusals = {
  // Only these refusals precede the hold. A 503 can also follow a lost result.
  disconnect: [...commonRefusals, [409, "blocked"]],
  set: [
    ...commonRefusals,
    [400, "model_unavailable"],
    [409, "conflict"],
    [503, "managed_unavailable"],
  ],
  revoke: [
    ...commonRefusals,
    [404, "key_missing"],
    [503, "managed_unavailable"],
  ],
} as const;

const managedBytes = async (
  route: Route,
  response: Response,
  limit: number
) => {
  const bytes = await boundedBytes(response, limit).catch(() => null);
  const length = response.headers.get("content-length");
  if (
    !bytes ||
    response.headers.get("content-type")?.toLowerCase() !==
      "application/json" ||
    (length !== null && length !== String(bytes.length))
  ) {
    throw unconfirmed(route);
  }
  return bytes;
};

const failure = (route: Route, status: number, body: Schema.Json) => {
  const code = Schema.is(Schema.Struct({ error: Schema.String }))(body)
    ? body.error
    : undefined;
  if (route === "disconnect") {
    const reason =
      code === "blocked"
        ? "Disconnect blocked. Check pools admin status <account> --url <same-origin> and any open grant."
        : `Disconnect refused (HTTP ${status}).`;
    return new NoticeError(`${reason} No change was made by this attempt.`);
  }
  if (status === 400) {
    return badRequest(route, code);
  }
  if ((status === 401 || status === 403) && route === "finish") {
    return new NoticeError(
      "The administrator session ended. Sign in as an administrator again, then start the account sign-in again."
    );
  }
  if (status === 401 || status === 403) {
    return new NoticeError(
      "Administrator access denied. A fresh administrator sign-in is required."
    );
  }
  if (status === 404) {
    return missing(route, code);
  }
  if (status === 409) {
    return conflict(route);
  }
  if (status === 429) {
    return new NoticeError("Rate limited. Retry later.");
  }
  if (status === 503) {
    return unavailable(route, code);
  }
  if (status >= 500 || (status >= 200 && status < 300)) {
    return unconfirmed(route);
  }
  return new NoticeError(`Administrator request failed (HTTP ${status}).`);
};

const confirmedWrite = (
  route: keyof typeof writeRefusals,
  bytes: Buffer,
  input: Schema.Json
): Schema.Json => {
  if (route === "disconnect") {
    for (const state of ["disconnected", "disconnecting"]) {
      if (bytes.equals(Buffer.from(JSON.stringify({ state })))) {
        return { state };
      }
    }
  }
  if (route === "revoke" && bytes.equals(Buffer.from('{"revoked":true}'))) {
    return { revoked: true };
  }
  if (
    route === "set" &&
    Schema.is(Schema.Struct({ revision: Schema.Int }))(input)
  ) {
    for (const revision of [input.revision, input.revision + 1]) {
      if (
        Number.isSafeInteger(revision) &&
        bytes.equals(Buffer.from(JSON.stringify({ revision })))
      ) {
        return { revision };
      }
    }
  }
  throw unconfirmed(route);
};

export const adminPost = async (
  rt: Runtime,
  origin: string,
  route: Route,
  body: Schema.Json,
  session?: string
): Promise<Schema.Json> => {
  if (Buffer.byteLength(JSON.stringify(body)) > 4096) {
    throw new NoticeError("Administrator request exceeds 4 KiB.");
  }
  const [path, timeout] = routes[route];
  const response = await request(
    rt,
    origin,
    path,
    body,
    session,
    timeout
  ).catch(() => {
    throw unconfirmed(route);
  });
  const limit = route === "policy" ? 65_536 : 16_384;
  if (route === "disconnect" || route === "set" || route === "revoke") {
    const bytes = await managedBytes(route, response, limit);
    if (response.status === 200) {
      return confirmedWrite(route, bytes, body);
    }
    const refusal = writeRefusals[route].find(
      ([status, error]) =>
        status === response.status &&
        bytes.equals(Buffer.from(JSON.stringify({ error })))
    );
    throw refusal
      ? failure(route, response.status, { error: refusal[1] })
      : unconfirmed(route);
  }
  if (response.status !== 200) {
    const data = await bounded(response, limit).catch(() => null);
    throw failure(route, response.status, data);
  }
  return await bounded(response, limit).catch(() => {
    throw unconfirmed(route);
  });
};

export const requireReply = <T>(
  schema: Schema.ConstraintDecoder<T>,
  value: Schema.Json,
  route?: Route
): T => {
  const parsed = Schema.decodeUnknownOption(schema, {
    onExcessProperty: "error",
  })(value);
  if (parsed._tag === "None") {
    throw route ? unconfirmed(route) : malformed();
  }
  return parsed.value;
};
