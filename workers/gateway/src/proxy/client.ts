// Private transport only. The caller authenticates the admin before each
// sign-in step and hands dispatch a freshly admitted canonical route.
import { createHmac } from "node:crypto";
import { request } from "node:http";
import pathsNode from "node:path";
import { Readable } from "node:stream";

import { Data, Redacted, Schema } from "effect";
import type { Route } from "pool-routing";
import { validUndatedLimits } from "pool-routing/claude-windows";

import { rememberUsageCheck, usageHeader } from "./usage-shape.ts";

export type { Route, Window } from "pool-routing";

const capability = Schema.Struct({
  account: Schema.String,
  provider: Schema.String,
  method: Schema.Literals(["loopback", "service", "unavailable"]),
  status: Schema.Literals([
    "inactive",
    "connected",
    "disconnected",
    "admin_disconnected",
    "unknown_quota",
    "not_rotated",
    "unavailable",
    "missing_permission",
    "unsupported",
  ]),
});
export type Capability = typeof capability.Type;

const routes = Schema.Array(
  Schema.Struct({
    account: Schema.String,
    aliases: Schema.Array(Schema.String),
    billing: Schema.Literals(["quota", "metered"]),
    connected: Schema.Boolean,
    healthy: Schema.Boolean,
    inactive: Schema.optionalKey(Schema.Boolean),
    noSession: Schema.optionalKey(Schema.Literal(true)),
    maxStreams: Schema.Int,
    model: Schema.String,
    observedAt: Schema.Int,
    provider: Schema.String,
    quotaScope: Schema.optionalKey(Schema.String),
    restriction: Schema.NullOr(
      Schema.Struct({
        organization: Schema.String,
        workspace: Schema.String,
        project: Schema.String,
        product: Schema.String,
        group: Schema.String,
        expiresAt: Schema.Int,
      })
    ),
    windows: Schema.Array(
      Schema.Struct({
        bucket: Schema.String,
        cadence: Schema.optionalKey(
          Schema.Literals(["fixed", "calendar_day", "calendar_month"])
        ),
        unit: Schema.Literals(["tokens", "requests", "micros", "basis_points"]),
        kind: Schema.Literals(["rate", "spend", "quota"]),
        limit: Schema.Int,
        observedAt: Schema.Int,
        periodMs: Schema.Int,
        timeZone: Schema.optionalKey(Schema.String),
        remaining: Schema.Int,
        resetAt: Schema.NullOr(Schema.Int),
        shared: Schema.Boolean,
      })
    ),
  }).check(Schema.makeFilter(validUndatedLimits))
);

const snapshot = Schema.Struct({
  inventory: routes,
  capabilities: Schema.Array(
    Schema.Struct({
      ...capability.fields,
      observedAt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    }).check(
      Schema.makeFilter(
        (row) =>
          row.observedAt > 0 ||
          (row.method === "unavailable" && row.status === "unavailable")
      )
    )
  ),
});

export const SnapshotUnavailableError = Data.TaggedError(
  "SnapshotUnavailableError"
);

const fingerprint = /^[a-f0-9]{64}$/u;

interface Target {
  readonly account: string;
  readonly provider: string;
  readonly model: string;
  readonly id: string;
}

// The proxy refused a sign-in step and wrote nothing: another session's
// sign-in, a running credential change or a mismatched binding holds the slot.
export class SignInBlockedError extends Error {
  override readonly name = "SignInBlockedError";
  constructor() {
    super("The private proxy is unavailable.");
  }
}

const signInReply = async (response: Response) => {
  if (response.status === 409) {
    await response.body?.cancel();
    throw new SignInBlockedError();
  }
  return response;
};

const unavailable = () => new Error("The private proxy is unavailable.");
// The sidecar's own word that it refused before any provider byte.
export const refusalHeader = "x-pool-refusal";
// Only the freshness guard can prove that no headers or body were queued.
const ProxySendBlockedError = Data.TaggedError("ProxySendBlockedError");
const blockedBeforeSend = () =>
  new ProxySendBlockedError<{ message: string }>({
    message: "The private proxy is unavailable.",
  });
export const isBlockedBeforeSend = (cause: unknown) =>
  cause instanceof ProxySendBlockedError;

export const ProxyReplyTooLargeError = Data.TaggedError(
  "ProxyReplyTooLargeError"
);

const boundedJson = async (
  response: Response,
  maxBytes: number
): Promise<Schema.Json> => {
  if (!response.body || !Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw unavailable();
  }
  const bytes = Buffer.alloc(maxBytes);
  let size = 0;
  // Leaving the async iterator cancels the stream, even before EOF.
  for await (const chunk of response.body) {
    if (!(chunk instanceof Uint8Array)) {
      throw unavailable();
    }
    if (chunk.length > maxBytes - size) {
      throw new ProxyReplyTooLargeError<{ message: string }>({
        message: "The private proxy reply exceeded the size limit.",
      });
    }
    bytes.set(chunk, size);
    size += chunk.length;
  }
  try {
    return Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size))
    );
  } catch {
    throw unavailable();
  }
};

const json = async <A>(
  response: Response,
  schema: Schema.Schema<A>,
  maxBytes?: number
): Promise<A> => {
  if (!response.ok) {
    await response.body?.cancel();
    throw unavailable();
  }
  const result: unknown =
    maxBytes === undefined
      ? await response.json().catch(() => null)
      : await boundedJson(response, maxBytes);
  if (!Schema.is(schema)(result)) {
    throw unavailable();
  }
  return result;
};
const paths = new Set([
  "/v1/responses",
  "/v1/chat/completions",
  "/v1/messages",
]);

export interface ExpectedSlot {
  readonly account: string;
  readonly provider: string;
  readonly service?: boolean | undefined;
  readonly inactive?: boolean | undefined;
}
const matchesMethod = (row: Capability, want: ExpectedSlot) => {
  if (row.status === "unavailable" || row.status === "unsupported") {
    return row.method === "unavailable";
  }
  return row.method === (want.service === true ? "service" : "loopback");
};

const descriptors = Schema.Array(
  Schema.Struct({
    account: Schema.String,
    provider: Schema.String,
    service: Schema.Boolean,
    inactive: Schema.Boolean,
  })
);
const sameSlots = <A extends Pick<ExpectedSlot, "account" | "provider">>(
  expected: readonly ExpectedSlot[],
  actual: readonly A[],
  accepts: (slot: A, want: ExpectedSlot) => boolean
) => {
  const slots = new Map(expected.map((slot) => [slot.account, slot]));
  if (
    !slots.size ||
    slots.size !== expected.length ||
    slots.size !== actual.length
  ) {
    return false;
  }
  for (const slot of actual) {
    const want = slots.get(slot.account);
    if (
      want === undefined ||
      slot.provider !== want.provider ||
      !accepts(slot, want)
    ) {
      return false;
    }
    slots.delete(slot.account);
  }
  return slots.size === 0;
};

export const proxyClient = (
  socket: string,
  key: string,
  expected?: readonly ExpectedSlot[],
  fresh?: () => boolean
) => {
  if (!pathsNode.isAbsolute(socket) || !/^[a-f0-9]{64}$/u.test(key)) {
    throw unavailable();
  }
  const bind = (session: string) => {
    if (!session) {
      throw unavailable();
    }
    return createHmac("sha256", key)
      .update("admin\0")
      .update(session)
      .digest("hex");
  };
  const send = async (
    path: string,
    headers: Record<string, string>,
    body: string | Uint8Array,
    signal?: AbortSignal,
    continuous?: () => boolean
  ) => {
    if (fresh?.() === false || continuous?.() === false) {
      throw blockedBeforeSend();
    }
    const { promise, resolve, reject } = Promise.withResolvers<Response>();
    const req = request(
      {
        socketPath: socket,
        path,
        method: "POST",
        agent: false,
        signal,
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
          ...headers,
        },
      },
      (res) => {
        const responseHeaders = new Headers();
        for (const name of [
          "content-type",
          "retry-after",
          "x-pool-empty",
          refusalHeader,
          ...(path === "/inventory" ? [usageHeader] : []),
        ]) {
          const value = res.headers[name];
          if (Schema.is(Schema.String)(value)) {
            responseHeaders.set(name, value);
          }
        }
        const status = res.statusCode ?? 502;
        if (status === 204) {
          res.resume();
          resolve(new Response(null, { status, headers: responseHeaders }));
          return;
        }
        if (status < 200 || status > 599 || status === 205 || status === 304) {
          res.destroy();
          reject(unavailable());
          return;
        }
        resolve(
          new Response(Readable.toWeb(res), {
            headers: responseHeaders,
            status,
          })
        );
      }
    );
    req.on("error", () => {
      reject(unavailable());
    });
    // Bound an idle peer even when the caller has no shorter deadline.
    req.setTimeout(150_000, () => {
      req.destroy(unavailable());
    });
    if (fresh || continuous) {
      // Node can buffer end() until the Unix socket connects. Keep the
      // body out of that queue so a suspension can still prevent the send.
      const sendConnected = () => {
        if (fresh?.() === false || continuous?.() === false) {
          reject(blockedBeforeSend());
          req.destroy();
          return;
        }
        if (signal?.aborted === true) {
          req.destroy(unavailable());
          return;
        }
        req.end(body);
      };
      req.once("socket", (connection) => {
        if (connection.connecting) {
          connection.once("connect", sendConnected);
        } else {
          sendConnected();
        }
      });
    } else {
      req.end(body);
    }
    return await promise;
  };
  const check = async (
    path: "/slots" | "/vault-ready",
    signal?: AbortSignal,
    ticket?: string,
    requireMarker = false
  ) => {
    try {
      const headers: Record<string, string> = {};
      if (ticket !== undefined) {
        headers["x-pool-probe"] = ticket;
      }
      const response = await send(path, headers, "", signal);
      if (requireMarker && response.headers.get("x-pool-empty") !== "pool-v1") {
        await response.body?.cancel();
        return false;
      }
      const actual = await json(response, descriptors);
      return sameSlots(
        expected ?? [],
        actual,
        (slot, want) =>
          slot.service === (want.service ?? false) &&
          slot.inactive === (want.inactive ?? false)
      );
    } catch {
      return false;
    }
  };
  return {
    supportsDisconnect: async (signal: AbortSignal) =>
      await check("/slots", signal, undefined, true),
    async forget(account: string, signal: AbortSignal) {
      const response = await send(
        "/sign-in/forget",
        { "x-pool-account": account },
        "{}",
        signal
      );
      await response.body?.cancel();
      return (
        response.status === 204 &&
        response.headers.get("x-pool-empty") === "pool-v1"
      );
    },
    matchesSlots: async (signal?: AbortSignal) => await check("/slots", signal),
    vaultReady: async (signal?: AbortSignal, ticket?: string) =>
      await check("/vault-ready", signal, ticket),
    async accounting(signal?: AbortSignal): Promise<readonly Route[]> {
      return await json(await send("/accounting", {}, "", signal), routes);
    },
    async snapshot(signal: AbortSignal, maxBytes: number) {
      const response = await send("/snapshot", {}, "", signal);
      if (response.status === 503) {
        await response.body?.cancel();
        throw new SnapshotUnavailableError<{ message: string }>({
          message: "Quota snapshot unavailable.",
        });
      }
      if (
        response.status !== 200 ||
        response.headers
          .get("content-type")
          ?.split(";")[0]
          ?.trim()
          .toLowerCase() !== "application/json"
      ) {
        await response.body?.cancel();
        throw unavailable();
      }
      const result = await json(response, snapshot, maxBytes);
      if (
        expected !== undefined &&
        !sameSlots(expected, result.capabilities, (row, want) =>
          want.inactive === true
            ? row.status === "inactive" && row.method === "unavailable"
            : row.status !== "inactive" &&
              row.status !== "not_rotated" &&
              matchesMethod(row, want)
        )
      ) {
        throw unavailable();
      }
      return result;
    },
    async capabilities(signal?: AbortSignal): Promise<readonly Capability[]> {
      const rows = await json(
        await send("/capabilities", {}, "", signal),
        Schema.Array(capability)
      );
      if (
        expected !== undefined &&
        !sameSlots(expected, rows, (row, want) => {
          if (want.inactive === true) {
            return row.status === "inactive" && row.method === "unavailable";
          }
          if (row.status === "inactive") {
            return false;
          }
          if (row.status === "unavailable" || row.status === "unsupported") {
            return row.method === "unavailable";
          }
          return (
            row.method === (want.service === true ? "service" : "loopback")
          );
        })
      ) {
        throw unavailable();
      }
      return rows;
    },
    async inventory(signal?: AbortSignal): Promise<readonly Route[]> {
      const response = await send("/inventory", {}, "", signal);
      const inventory = await json(response, routes);
      rememberUsageCheck(inventory, response.headers.get(usageHeader));
      return inventory;
    },
    async signIn(account: string, session: string, signal?: AbortSignal) {
      const { url } = await json(
        await signInReply(
          await send(
            "/start",
            { "x-pool-account": account },
            JSON.stringify({ session: bind(session) }),
            signal
          )
        ),
        Schema.Struct({ url: Schema.String })
      );
      const link = URL.parse(url);
      if (
        !link ||
        link.username ||
        link.password ||
        ![
          "https://auth.openai.com/oauth/authorize",
          "https://claude.ai/oauth/authorize",
        ].includes(link.origin + link.pathname)
      ) {
        throw unavailable();
      }
      return { url };
    },
    // Whether a sign-in has started on the slot and neither completed nor
    // expired, or a sign-in step or credential change is running on it.
    async signInPending(account: string, signal?: AbortSignal) {
      const { pending } = await json(
        await send(
          "/sign-in/pending",
          { "x-pool-account": account },
          "{}",
          signal
        ),
        Schema.Struct({ pending: Schema.Boolean })
      );
      return pending;
    },
    async enroll(account: string, session: string, signal?: AbortSignal) {
      const response = await send(
        "/enroll",
        { "x-pool-account": account },
        JSON.stringify({ session: bind(session) }),
        signal
      );
      if (response.status !== 204) {
        await response.body?.cancel();
        throw unavailable();
      }
    },
    async complete(
      account: string,
      session: string,
      callback: string,
      signal?: AbortSignal
    ) {
      const response = await signInReply(
        await send(
          "/complete",
          { "x-pool-account": account },
          JSON.stringify({ session: bind(session), callback }),
          signal
        )
      );
      if (response.status !== 204) {
        await response.body?.cancel();
        throw unavailable();
      }
    },
    async dispatch(
      ticket: Target,
      path: string,
      body: Uint8Array,
      signal?: AbortSignal,
      fallback?: Redacted.Redacted,
      continuous?: () => boolean
    ) {
      const proof =
        fallback === undefined ? undefined : Redacted.value(fallback);
      if (
        !paths.has(path) ||
        (proof !== undefined &&
          (!continuous ||
            ticket.provider !== "claude" ||
            proof.length !== 64 ||
            !fingerprint.test(proof)))
      ) {
        throw unavailable();
      }
      return await send(
        path,
        {
          "x-pool-account": ticket.account,
          "x-pool-model": ticket.model,
          "x-pool-provider": ticket.provider,
          ...(proof !== undefined && { "x-pool-claude-fallback": proof }),
        },
        body,
        signal,
        continuous
      );
    },
  };
};
