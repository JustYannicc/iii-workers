import { setTimeout as wait } from "node:timers/promises";

import { Effect, Schema } from "effect";

export class NoticeError extends Error {
  override name = "NoticeError";
}
export const malformed = () =>
  new NoticeError("Unexpected gateway response. Check the gateway version.");

export const originOf = (input: string | undefined) => {
  if (
    input !== undefined &&
    /^https:\/\/[a-zA-Z0-9.-]+(?::\d+)?\/?$/u.test(input) &&
    URL.canParse(input)
  ) {
    return new URL(input).origin;
  }
  throw new NoticeError(
    "Use --url with a trusted HTTPS origin, without a path."
  );
};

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

export interface Vault {
  getPassword: () => Promise<string | null>;
  setPassword: (value: string) => Promise<void>;
  deleteCredential: () => Promise<boolean>;
}
export interface Runtime {
  readonly vault: Vault;
  readonly request: typeof fetch;
  readonly tell: (text: string) => void;
  readonly now: () => number;
  readonly pause: (milliseconds: number) => Promise<void>;
}
export const clock = {
  now: Date.now,
  pause: async (milliseconds: number) => {
    await wait(milliseconds);
  },
};

const bounded = async (
  response: Response,
  limit: number
): Promise<Schema.Json> => {
  if (!response.body) {
    throw malformed();
  }
  const bytes: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of response.body) {
    if (!(chunk instanceof Uint8Array)) {
      throw malformed();
    }
    length += chunk.length;
    if (length > limit) {
      throw malformed();
    }
    bytes.push(chunk);
  }
  return Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))(
    Buffer.concat(bytes).toString("utf-8")
  );
};

const credentialWrites = new Set([
  "/access/v1/device/poll",
  "/access/v1/keys/issue",
  "/access/v1/keys/rotate",
  "/access/v1/logout",
  "/pool/v1/sign-in/complete",
]);

export const accountUnconfirmed = (
  reason = "Account connection unconfirmed."
) =>
  new NoticeError(
    `${reason} Compare the account slot in Models with the private audit log before retrying. Never resubmit the callback.`
  );

const uncertain = (reason: string, path?: string) =>
  path === "/pool/v1/sign-in/complete"
    ? accountUnconfirmed(`${reason} Account connection unconfirmed.`)
    : new NoticeError(
        `${reason} The credential change may have succeeded. Ask an administrator to check credential metadata and the audit log before retrying.`
      );

export const exchange = async (
  rt: Runtime,
  origin: string,
  path: string,
  body?: Schema.Json,
  bearer?: string,
  timeout = 10_000
) => {
  if (
    originOf(origin) !== origin ||
    process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0"
  ) {
    throw new NoticeError("A trusted HTTPS connection is required.");
  }
  let response: Response;
  try {
    response = await rt.request(origin + path, {
      ...(body === undefined
        ? { method: "GET" }
        : { method: "POST", body: JSON.stringify(body) }),
      headers: {
        "cache-control": "no-store",
        ...(body !== undefined && { "content-type": "application/json" }),
        ...(bearer !== undefined && { authorization: `Bearer ${bearer}` }),
      },
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(timeout),
    });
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
    if (credentialWrites.has(path)) {
      throw uncertain("Gateway unreachable or invalid reply.", path);
    }
    throw new NoticeError(
      "Gateway unreachable or invalid reply. Check private DNS, VPN, TLS and gateway availability."
    );
  }
  const { status } = response;
  if (status >= 500 && credentialWrites.has(path)) {
    throw uncertain(`Gateway error (HTTP ${status}).`, path);
  }
  return { status, data: undefined };
};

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
    const reply = await exchange(
      rt,
      origin,
      "/access/v1/device/poll",
      { deviceCode: device.deviceCode },
      undefined,
      Math.min(10_000, left)
    );
    if (
      reply.status === 400 &&
      Schema.is(Schema.Struct({ error: Schema.String }))(reply.data)
    ) {
      if (reply.data.error === "slow_down") {
        return await poll(delay + 5000);
      } else if (reply.data.error === "access_denied") {
        throw new NoticeError("Device sign-in denied.");
      } else if (reply.data.error === "expired_token") {
        throw new NoticeError("Device code expired. Start login again.");
      } else if (reply.data.error !== "authorization_pending") {
        throw malformed();
      }
      return await poll(delay);
    }
    const grant = success(reply);
    if (!Schema.is(Grant)(grant) || grant.expiresAt <= rt.now()) {
      throw malformed();
    }
    return { origin, session: grant.session, expiresAt: grant.expiresAt };
  };
  return await poll(device.interval * 1000);
};

const revoke = async (rt: Runtime, login: Login) => {
  const reply = success(
    await exchange(rt, login.origin, "/access/v1/logout", {}, login.session)
  );
  if (!Schema.is(Schema.Struct({ revoked: Schema.Literal(true) }))(reply)) {
    throw malformed();
  }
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
    } catch {
      throw new NoticeError(
        "Keychain write failed. Session revocation is unconfirmed. Ask an administrator to check the audit log and revoke any remaining session."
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
  const value = success(
    await exchange(
      rt,
      identity.origin,
      rotate ? "/access/v1/keys/rotate" : "/access/v1/keys/issue",
      includeCredential ? { kind, includeCredential: true } : { kind },
      identity.session
    )
  );
  const ttl = kind === "static" ? 90 * 86_400_000 : 900_000;
  if (
    !Schema.is(Issued)(value) ||
    value.key === identity.session ||
    value.expiresAt <= rt.now() ||
    value.expiresAt > rt.now() + ttl + 30_000
  ) {
    throw uncertain("Unexpected gateway response.");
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

const Models = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({ id: Schema.String, owned_by: Schema.String })
  ),
});
const Answer = Schema.Struct({ choices: Schema.NonEmptyArray(Schema.Unknown) });
export const doctor = async (rt: Runtime, identity: Login) => {
  const { key } = await issue(rt, identity, "short");
  const catalog = success(
    await exchange(rt, identity.origin, "/v1/models", undefined, key)
  );
  if (!Schema.is(Models)(catalog)) {
    throw malformed();
  }
  const labs = new Map<string, string>();
  for (const model of catalog.data) {
    if (!model.id || !/^[\w.-]{1,64}$/u.test(model.owned_by)) {
      throw malformed();
    }
    if (!labs.has(model.owned_by)) {
      labs.set(model.owned_by, model.id);
    }
  }
  if (labs.size === 0 || labs.size > 32) {
    throw new NoticeError(
      "No usable provider list. Check model access and gateway policy."
    );
  }
  let failed = false;
  await Effect.runPromise(
    Effect.forEach(
      [...labs],
      ([lab, model]) =>
        Effect.promise(async () => {
          try {
            const reply = await exchange(
              rt,
              identity.origin,
              "/v1/chat/completions",
              {
                model,
                messages: [{ role: "user", content: "Reply OK" }],
                max_completion_tokens: 8,
                stream: false,
              },
              key,
              30_000
            );
            if (reply.status === 200 && Schema.is(Answer)(reply.data)) {
              rt.tell(`${lab} OK`);
            } else {
              failed = true;
              rt.tell(`${lab} failed (HTTP ${reply.status})`);
            }
          } catch {
            failed = true;
            rt.tell(`${lab} failed (connection or response)`);
          }
        }),
      { concurrency: 1, discard: true }
    )
  );
  if (failed) {
    throw new NoticeError(
      "Check model availability, permissions and remaining quota."
    );
  }
};
