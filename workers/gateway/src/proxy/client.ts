// Private transport only. The caller authenticates the admin before each
// sign-in step and hands dispatch a freshly admitted canonical route.
import { createHmac } from "node:crypto";
import { request } from "node:http";
import pathsNode from "node:path";
import { Readable } from "node:stream";

import { Schema } from "effect";
import type { Route } from "pool-routing";

export type { Route, Window } from "pool-routing";

const capability = Schema.Struct({
  account: Schema.String,
  provider: Schema.String,
  method: Schema.Literals(["loopback", "service", "unavailable"]),
  status: Schema.Literals([
    "connected",
    "disconnected",
    "unknown_quota",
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
        resetAt: Schema.Int,
        shared: Schema.Boolean,
      })
    ),
  })
);

interface Target {
  readonly account: string;
  readonly provider: string;
  readonly model: string;
  readonly id: string;
}

const unavailable = () => new Error("The private proxy is unavailable.");
const json = async <A>(
  response: Response,
  schema: Schema.Schema<A>
): Promise<A> => {
  if (!response.ok) {
    await response.body?.cancel();
    throw unavailable();
  }
  const result: unknown = await response.json().catch(() => null);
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

export const proxyClient = (socket: string, key: string) => {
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
    signal?: AbortSignal
  ) => {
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
        for (const name of ["content-type", "retry-after"]) {
          const value = res.headers[name];
          if (Schema.is(Schema.String)(value)) {
            responseHeaders.set(name, value);
          }
        }
        const status = res.statusCode ?? 502;
        if (status === 204) {
          res.resume();
          resolve(new Response(null, { status }));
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
    req.end(body);
    return await promise;
  };
  return {
    async capabilities(signal?: AbortSignal): Promise<readonly Capability[]> {
      return await json(
        await send("/capabilities", {}, "", signal),
        Schema.Array(capability)
      );
    },
    async inventory(signal?: AbortSignal): Promise<readonly Route[]> {
      return await json(await send("/inventory", {}, "", signal), routes);
    },
    async signIn(account: string, session: string, signal?: AbortSignal) {
      const { url } = await json(
        await send(
          "/start",
          { "x-pool-account": account },
          JSON.stringify({ session: bind(session) }),
          signal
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
      const response = await send(
        "/complete",
        { "x-pool-account": account },
        JSON.stringify({ session: bind(session), callback }),
        signal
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
      signal?: AbortSignal
    ) {
      if (!paths.has(path)) {
        throw unavailable();
      }
      return await send(
        path,
        {
          "x-pool-account": ticket.account,
          "x-pool-model": ticket.model,
          "x-pool-provider": ticket.provider,
        },
        body,
        signal
      );
    },
  };
};
