import { Schema } from "effect";

import {
  NoticeError,
  boundedBytes,
  managedBytes,
  request,
} from "./gateway-http.ts";
import type { Runtime } from "./gateway-http.ts";

const paths = {
  poll: "/access/v1/device/poll",
  complete: "/access/v1/admin/complete",
  issue: "/access/v1/keys/issue",
  rotate: "/access/v1/keys/rotate",
  logout: "/access/v1/logout",
};
type Route = keyof typeof paths;

const framing = [
  [400, "invalid_request"],
  [413, "request_too_large"],
] as const;
const signIn = [
  ...framing,
  [400, "access_denied"],
  [400, "expired_token"],
] as const;
const logout = [...framing, [401, "access_denied"]] as const;
const keys = [
  ...logout,
  [429, "too_many_keys"],
  [429, "rate_limited"],
] as const;

// A 503 can also come from an older writer after the change took effect.
const refusals = {
  poll: [...signIn, [400, "authorization_pending"], [400, "slow_down"]],
  complete: signIn,
  logout,
  issue: keys,
  rotate: keys,
} as const;

export const uncertain = (
  route: Route,
  reason = "Gateway unreachable or invalid reply."
) => {
  if (route === "complete") {
    return new NoticeError(
      "Administrator sign-in unconfirmed. It may have succeeded. Never resubmit the code. Check the private audit log before starting again."
    );
  }
  const change = route === "poll" ? "Device sign-in" : "The credential change";
  const guidance =
    route === "poll"
      ? "Never reuse the device code. Ask an administrator to check the private audit log before retrying."
      : "Ask an administrator to check credential metadata and the audit log before retrying.";
  return new NoticeError(`${reason} ${change} may have succeeded. ${guidance}`);
};

export class LogoutRefusedError extends NoticeError {
  override name = "LogoutRefusedError";
  constructor() {
    super(
      "Logout refused. This attempt did not revoke the session. Check the gateway and the private audit log."
    );
  }
}

const refused = (route: Route, code: string) => {
  if (route === "logout") {
    return new LogoutRefusedError();
  }
  if (route === "poll" || route === "complete") {
    const reason = code === "expired_token" ? "expired" : "denied";
    return new NoticeError(
      route === "poll"
        ? `Device sign-in ${reason}. No member session was issued by this attempt. Never reuse the device code.`
        : `Administrator sign-in ${reason}. No administrator session was issued by this attempt. Never resubmit the code.`
    );
  }
  const outcome =
    route === "rotate" ? "No keys were rotated" : "No key was issued";
  const reasons = new Map([
    ["access_denied", "Access denied. Check the session and permissions."],
    ["rate_limited", "Rate limited. Wait before trying again."],
    [
      "too_many_keys",
      "Key limit reached. Ask an administrator to check active keys.",
    ],
  ]);
  return new NoticeError(
    `${outcome} by this attempt. ${reasons.get(code) ?? "Check the request and gateway version."}`
  );
};

const session = Schema.Struct({
  session: Schema.String,
  expiresAt: Schema.Int,
});
const issued = Schema.Struct({
  key: Schema.String,
  expiresAt: Schema.Int,
  // An unusable optional reference must not cost the caller a valid key.
  credential: Schema.optionalKey(Schema.Json),
});
const decode = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.JsonObject)
);
const matches = (bytes: Buffer, expected: Schema.Json) =>
  bytes.equals(Buffer.from(JSON.stringify(expected)));

const refusalCode = (route: Route, status: number, bytes: Buffer) => {
  // The gateway limits this poll before handing it to the writer.
  if (
    route === "poll" &&
    status === 400 &&
    matches(bytes, { source: "gateway", error: "slow_down" })
  ) {
    return "slow_down";
  }
  return refusals[route].find(
    ([expected, error]) => status === expected && matches(bytes, { error })
  )?.[1];
};

// Rebuild the writer's object in wire order. Parsing alone hides duplicate
// fields, and comparing parsed objects cannot catch a truncated stream.
const confirmed = (route: Route, bytes: Buffer) => {
  if (route === "logout") {
    return matches(bytes, { revoked: true }) ? { revoked: true } : undefined;
  }
  const value = decode(
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)
  );
  if (route === "poll" || route === "complete") {
    return Schema.is(session)(value) &&
      matches(bytes, { session: value.session, expiresAt: value.expiresAt })
      ? value
      : undefined;
  }
  if (!Schema.is(issued)(value)) {
    return;
  }
  const { key, expiresAt, credential } = value;
  return matches(bytes, {
    key,
    expiresAt,
    ...(credential !== undefined && { credential }),
  })
    ? value
    : undefined;
};

// A disabled administrator sign-in route has no JSON body or media type.
const emptyReply = async (response: Response) => {
  const empty =
    response.body === null ||
    (await boundedBytes(response, 0).catch(() => null)) !== null;
  return (
    empty &&
    response.headers.get("content-length") === "0" &&
    !response.headers.has("content-type")
  );
};

export const credentialWrite = async (
  rt: Runtime,
  origin: string,
  route: Route,
  body: Schema.Json,
  bearer?: string,
  timeout = 10_000
): Promise<Schema.Json> => {
  const until = performance.now() + timeout;
  const signal = AbortSignal.timeout(timeout);
  const response = await request(
    rt,
    origin,
    paths[route],
    body,
    bearer,
    signal
  ).catch(() => null);
  if (!response) {
    throw uncertain(route);
  }
  const { status } = response;
  if (status >= 500) {
    await response.body?.cancel().catch(() => null);
    throw uncertain(route, `Gateway error (HTTP ${status}).`);
  }
  const timely = () =>
    !response.redirected && !signal.aborted && performance.now() < until;
  if (route === "complete" && status === 404) {
    if ((await emptyReply(response)) && timely()) {
      throw new NoticeError(
        "Administrator sign-in route unavailable (HTTP 404). No administrator session was issued by this attempt. Never resubmit the code. Check the origin and Access configuration."
      );
    }
    throw uncertain(route);
  }
  const bytes = await managedBytes(response, 16_384).catch(() => null);
  if (!bytes || !timely()) {
    throw uncertain(route);
  }
  if (status === 200) {
    let result;
    try {
      result = confirmed(route, bytes);
    } catch {
      throw uncertain(route);
    }
    if (!result || !timely()) {
      throw uncertain(route);
    }
    return result;
  }
  const code = refusalCode(route, status, bytes);
  if (!code || !timely()) {
    throw uncertain(route);
  }
  if (code === "authorization_pending" || code === "slow_down") {
    return { error: code };
  }
  throw refused(route, code);
};
