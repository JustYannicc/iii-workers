import { randomBytes } from "node:crypto";

import * as Schema from "effect/Schema";

import { Challenge, positive } from "./pool-contracts.ts";
import { cookie, failure, ok } from "./pool-http.ts";
import type { PrivateRequest, Reply } from "./pool-http.ts";

const Device = Schema.Struct({
  ...Challenge.fields,
  deviceCode: Schema.NonEmptyString,
});
const Login = Schema.Struct({
  session: Schema.NonEmptyString,
  expiresAt: positive,
});
const Pending = Schema.Struct({
  error: Schema.Literals(["authorization_pending", "slow_down"]),
});

export interface Operator {
  readonly admin: boolean;
  readonly expiresAt: number;
}
export type Verify<P extends Operator> = (
  session: string,
  signal?: AbortSignal
) => Promise<P>;

export const verified = async <P extends Operator>(
  verify: Verify<P>,
  session: string,
  signal: AbortSignal
) => {
  try {
    const principal = await verify(session, signal);
    return principal.expiresAt > Date.now() && !signal.aborted
      ? principal
      : undefined;
  } catch {
    return null;
  }
};

// A browser gets only an expiring random handle. Restarting the gateway
// discards handles. Access remains authoritative, including for revocation.
type Entry = { expiresAt: number } & (
  | { kind: "device"; code: string; busy: boolean }
  | { kind: "login"; session: string }
);
const lifetime = 900;
const handleId = () => randomBytes(32).toString("hex");
const clear = { cookie: cookie("", 0) };

const exchange = async (
  port: number,
  path: string,
  body: { deviceCode?: string },
  signal: AbortSignal,
  session?: string
) => {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (session !== undefined) {
    headers.set("Authorization", `Bearer ${session}`);
  }
  const response = await fetch(`http://127.0.0.1:${port}/access/v1/${path}`, {
    method: "POST",
    redirect: "error",
    signal,
    headers,
    body: JSON.stringify(body),
  });
  const data: unknown = await response.json();
  return { data, success: response.ok };
};

export interface Authorized<P> extends PrivateRequest {
  principal: P;
  verify: () => Promise<P | null | undefined>;
}

export const operatorSessions = <P extends Operator>(
  port: number,
  verifySession: Verify<P>,
  authorized: (request: Authorized<P>) => Promise<Reply>
) => {
  const entries = new Map<string, Entry>();
  const start = async ({ signal, handle }: PrivateRequest) => {
    if (entries.get(handle)?.kind === "login") {
      return failure(409);
    }
    const result = await exchange(port, "device/start", {}, signal);
    if (!result.success || entries.size >= 1024) {
      return failure(503);
    }
    const { deviceCode, ...challenge } = Schema.decodeUnknownSync(Device)(
      result.data
    );
    const id = handleId();
    const seconds = Math.min(lifetime, challenge.expiresIn);
    entries.delete(handle);
    entries.set(id, {
      kind: "device",
      code: deviceCode,
      expiresAt: Date.now() + seconds * 1000,
      busy: false,
    });
    return { ...ok(challenge), cookie: cookie(id, seconds) };
  };

  const poll = async (
    { handle, signal }: PrivateRequest,
    entry: Entry | undefined
  ) => {
    if (entry?.kind !== "device" || entry.busy) {
      return failure(401);
    }
    entry.busy = true;
    try {
      const { data, success } = await exchange(
        port,
        "device/poll",
        { deviceCode: entry.code },
        signal
      );
      if (entries.get(handle) !== entry || entry.expiresAt <= Date.now()) {
        return failure(401);
      }
      if (!success && Schema.is(Pending)(data)) {
        return ok({ pending: data.error });
      }
      if (!success) {
        entries.delete(handle);
        return { ...failure(401), ...clear };
      }
      const { session, expiresAt } = Schema.decodeUnknownSync(Login)(data);
      const principal = await verified(verifySession, session, signal);
      if (entries.get(handle) !== entry) {
        return failure(401);
      }
      entries.delete(handle);
      if (!principal || entry.expiresAt <= Date.now()) {
        return { ...failure(401), ...clear };
      }
      const end = Math.min(
        Date.now() + lifetime * 1000,
        expiresAt,
        principal.expiresAt
      );
      const seconds = Math.floor((end - Date.now()) / 1000);
      if (seconds <= 0 || entries.size >= 1024) {
        return { ...failure(401), ...clear };
      }
      const id = handleId();
      entries.set(id, { kind: "login", session, expiresAt: end });
      return {
        ...ok({ admin: principal.admin, expiresAt: end }),
        cookie: cookie(id, seconds),
      };
    } finally {
      entry.busy = false;
    }
  };

  const logout = async (
    { handle, signal }: PrivateRequest,
    entry: Entry | undefined
  ) => {
    entries.delete(handle);
    if (entry?.kind === "login") {
      const result = await exchange(port, "logout", {}, signal, entry.session);
      if (!result.success) {
        return { ...failure(503), ...clear };
      }
    }
    return { ...ok({}), ...clear };
  };

  return async (request: PrivateRequest): Promise<Reply> => {
    for (const [key, value] of entries) {
      if (value.expiresAt <= Date.now()) {
        entries.delete(key);
      }
    }
    const { path, handle, signal } = request;
    const entry = entries.get(handle);
    if (path === "/pool/v1/logout") {
      return await logout(request, entry);
    }
    if (path === "/pool/v1/start") {
      return await start(request);
    }
    if (path === "/pool/v1/poll") {
      return await poll(request, entry);
    }
    if (entry?.kind !== "login") {
      return failure(401);
    }
    const verify = async () => {
      const principal = await verified(verifySession, entry.session, signal);
      return entries.get(handle) === entry && entry.expiresAt > Date.now()
        ? principal
        : undefined;
    };
    const principal = await verify();
    if (!principal) {
      entries.delete(handle);
      return failure(401);
    }
    if (path === "/pool/v1/session") {
      return ok({ admin: principal.admin, expiresAt: entry.expiresAt });
    }
    if (!principal.admin) {
      return failure(403);
    }
    return await authorized({ ...request, principal, verify });
  };
};
