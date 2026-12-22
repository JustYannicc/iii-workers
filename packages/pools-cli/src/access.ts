import { setTimeout as wait } from "node:timers/promises";

import { Schema } from "effect";

import {
  credentialWrite,
  LogoutRefusedError,
  uncertain,
} from "./credential-reply.ts";
import {
  NoticeError,
  boundedBytes,
  malformed,
  originOf,
  request,
} from "./gateway-http.ts";
import type { Runtime } from "./gateway-http.ts";

export { NoticeError, malformed, originOf } from "./gateway-http.ts";
export type { Runtime } from "./gateway-http.ts";

const secret = Schema.String.check(Schema.isPattern(/^[\w.~+/=-]{16,2048}$/u));
const Grant = Schema.Struct({ session: secret, expiresAt: Schema.Int });
const Issued = Schema.Struct({ key: secret, expiresAt: Schema.Int });
const Reference = Schema.Struct({
  credential: Schema.String.check(Schema.isUUID(4), Schema.isLowercased()),
});
const Device = Schema.Struct({
  deviceCode: secret,
  userCode: Schema.String.check(Schema.isPattern(/^[\w -]{3,64}$/u)),
  verificationUri: Schema.String,
  expiresIn: Schema.Int,
  interval: Schema.Int,
});
const Stored = Schema.Struct({ origin: Schema.String, ...Grant.fields });
export type Login = typeof Stored.Type;

export const clock = {
  now: Date.now,
  pause: async (milliseconds: number) => {
    await wait(milliseconds);
  },
};

export const bounded = async (
  response: Response,
  limit: number
): Promise<Schema.Json> => {
  const bytes = await boundedBytes(response, limit);
  return Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))(
    bytes.toString("utf-8")
  );
};

export const exchange = async (
  rt: Runtime,
  origin: string,
  path: "/access/v1/device/start" | "/v1/models" | "/v1/chat/completions",
  body?: Schema.Json,
  bearer?: string,
  timeout = 10_000
) => {
  let response: Response;
  try {
    response = await request(
      rt,
      origin,
      path,
      body,
      bearer,
      AbortSignal.timeout(timeout)
    );
    if (response.ok || response.status === 400) {
      return {
        status: response.status,
        data: await bounded(
          response,
          path === "/v1/models" ? 1_048_576 : 65_536
        ),
      };
    }
    await response.body?.cancel();
  } catch {
    throw new NoticeError(
      "Gateway unreachable or invalid reply. Check private DNS, VPN, TLS and gateway availability."
    );
  }
  const { status } = response;
  return { status, data: undefined };
};

export const routeUnavailable = () =>
  new NoticeError(
    "Gateway route unavailable (HTTP 404). Check the configured origin and gateway version."
  );

export const success = (reply: { status: number; data: unknown }) => {
  const { status } = reply;
  if (status === 401) {
    throw new NoticeError(
      "Session expired or revoked. Run pools logout and sign in again."
    );
  }
  if (status === 403) {
    throw new NoticeError("Access denied. Check membership and permissions.");
  }
  if (status === 404) {
    throw routeUnavailable();
  }
  if (status === 429) {
    throw new NoticeError("Rate limited. Retry later.");
  }
  if (status !== 200) {
    throw new NoticeError(`Gateway request failed (HTTP ${status}).`);
  }
  return reply.data;
};

export const current = async (rt: Runtime, expired = false) => {
  const value = await rt.vault.getPassword();
  if (value === null) {
    throw new NoticeError("Sign in first with pools login --url <origin>.");
  }
  const login = Schema.decodeUnknownSync(Schema.fromJsonString(Stored))(value);
  if (!expired && login.expiresAt <= rt.now()) {
    throw new NoticeError(
      "Session expired. Run pools logout and sign in again."
    );
  }
  if (originOf(login.origin) !== login.origin) {
    throw malformed();
  }
  return login;
};

const authorize = async (rt: Runtime, origin: string) => {
  const started = rt.now();
  const device = success(
    await exchange(rt, origin, "/access/v1/device/start", {})
  );
  if (
    !Schema.is(Device)(device) ||
    device.expiresIn <= 0 ||
    device.expiresIn > 3600 ||
    device.interval < 1 ||
    !URL.canParse(device.verificationUri)
  ) {
    throw malformed();
  }
  const uri = new URL(device.verificationUri);
  if (uri.protocol !== "https:" || uri.username || uri.password || uri.hash) {
    throw malformed();
  }
  rt.tell(
    `Visit ${uri.href} and enter ${device.userCode}. Approve only your own sign-in.`
  );
  const deadline = started + device.expiresIn * 1000;
  const poll = async (delay: number): Promise<Login> => {
    if (rt.now() + delay >= deadline) {
      throw new NoticeError("Device code expired. Start login again.");
    }
    await rt.pause(delay);
    const left = deadline - rt.now();
    if (left <= 0) {
      throw new NoticeError("Device code expired. Start login again.");
    }
    const reply = await credentialWrite(
      rt,
      origin,
      "poll",
      { deviceCode: device.deviceCode },
      undefined,
      Math.min(10_000, left)
    );
    if (
      Schema.is(
        Schema.Struct({
          error: Schema.Literals(["authorization_pending", "slow_down"]),
        })
      )(reply)
    ) {
      return await poll(reply.error === "slow_down" ? delay + 5000 : delay);
    }
    const grant = reply;
    if (
      !Schema.is(Grant)(grant) ||
      grant.session === device.deviceCode ||
      grant.session === device.userCode ||
      grant.expiresAt <= rt.now() ||
      grant.expiresAt > rt.now() + 90 * 86_400_000 + 30_000
    ) {
      throw uncertain("poll");
    }
    return { origin, session: grant.session, expiresAt: grant.expiresAt };
  };
  return await poll(device.interval * 1000);
};

const revoke = async (rt: Runtime, login: Login) => {
  await credentialWrite(rt, login.origin, "logout", {}, login.session);
};

export const signIn = async (rt: Runtime, origin: string) => {
  if ((await rt.vault.getPassword()) !== null) {
    throw new NoticeError(
      "Already signed in. Run pools logout before signing in again."
    );
  }
  const identity = await authorize(rt, origin);
  try {
    const serialized = JSON.stringify(identity);
    await rt.vault.setPassword(serialized);
    if ((await rt.vault.getPassword()) !== serialized) {
      throw malformed();
    }
  } catch {
    try {
      await revoke(rt, identity);
    } catch (error) {
      const outcome =
        error instanceof LogoutRefusedError
          ? "Logout refused. This attempt did not revoke the session."
          : "Session revocation is unconfirmed. Logout may have succeeded.";
      throw new NoticeError(
        `Could not verify the OS keychain write. ${outcome} Ask an administrator to check the audit log and revoke any remaining session.`
      );
    }
    throw new NoticeError(
      "Could not verify the OS keychain write. Session revoked. If a local entry remains, run pools logout."
    );
  }
  return identity;
};

export const logout = async (rt: Runtime) => {
  await revoke(rt, await current(rt, true));
  try {
    await rt.vault.deleteCredential();
    if ((await rt.vault.getPassword()) !== null) {
      throw malformed();
    }
  } catch {
    throw new NoticeError(
      "Session revoked. Unlock the keychain and run pools logout again to remove the local entry."
    );
  }
};

export const issue = async (
  rt: Runtime,
  identity: Login,
  kind: "short" | "static" | "tools",
  { rotate = false, includeCredential = false } = {}
) => {
  const route = rotate ? "rotate" : "issue";
  const value = await credentialWrite(
    rt,
    identity.origin,
    route,
    includeCredential ? { kind, includeCredential: true } : { kind },
    identity.session
  );
  const ttl = kind === "static" ? 90 * 86_400_000 : 900_000;
  if (
    !Schema.is(Issued)(value) ||
    value.key === identity.session ||
    value.expiresAt <= rt.now() ||
    value.expiresAt > rt.now() + ttl + 30_000
  ) {
    throw uncertain(route, "Unexpected gateway response.");
  }
  // Older issuers can omit the reference even after a successful rotation.
  const reference =
    includeCredential &&
    Schema.is(Reference)(value) &&
    !value.credential.includes(value.key) &&
    !value.credential.includes(identity.session)
      ? value.credential
      : undefined;
  return { key: value.key, reference };
};
