import "iii-effect/private";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, request } from "node:http";
import type { ServerResponse } from "node:http";

import { Deferred, Effect, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { check } from "iii-effect-adapters/generation";
import { startRuntime } from "iii-effect-adapters/pool-runtime";
import { privateSql } from "iii-effect-adapters/private-sql";

import type { TeamConfig } from "../src/team/config.ts";
import { authorization } from "../src/team/dispatch.ts";
import { recover } from "../src/team/managed-recovery.ts";
import { teamDoor } from "../src/team/transport.ts";
import { listen, responseOf } from "./relay-fixtures.ts";
import { route } from "./team-dispatch-fixture.ts";
import { accessKey } from "./team-managed-owner.ts";
import {
  configFor,
  directory,
  envelope,
  vaultFixture,
} from "./team-vault-fixture.ts";

export const header = "x-pool-final-retry";
export const refusal = '{"status":"not_rotated","reason":"drain_timeout"}';

export const claim = (
  config: TeamConfig,
  expected: string,
  retry?: string,
  account = "one",
  step = "claim"
) =>
  Effect.promise(async (signal) => {
    const value = envelope();
    const req = request({
      socketPath: config.vaultSocket,
      path: "/vault",
      method: "POST",
      agent: false,
      signal,
      headers: {
        authorization: `Bearer ${Redacted.value(config.credentials)}`,
        "x-pool-operation": "refresh",
        "x-pool-step": step,
      },
    });
    if (retry !== undefined) {
      req.setHeader(header, retry);
    }
    const answer = responseOf(req);
    req.end(JSON.stringify({ account, expected, value }));
    const response = await answer;
    const chunks: Buffer[] = [];
    for await (const chunk of response) {
      assert.ok(Buffer.isBuffer(chunk));
      chunks.push(chunk);
    }
    const id = response.headers[header];
    assert.ok(id === undefined || Schema.is(Schema.String)(id));
    return {
      status: response.statusCode,
      body: Buffer.concat(chunks).toString(),
      id,
      value,
    };
  });

const inventory = (config: TeamConfig) =>
  Effect.gen(function* startProxy() {
    const calls: string[] = [];
    const pending = new Map<string, ServerResponse>();
    const arrived = Promise.withResolvers<undefined>();
    const second = Promise.withResolvers<undefined>();
    const server = createServer((req, res) => {
      req.resume();
      if (req.url === "/inventory") {
        const observedAt = Date.now() - 100;
        res.end(
          JSON.stringify(
            config.accounts.map((account) => ({
              ...route,
              account,
              model: account,
              observedAt,
              windows: route.windows.map((window) => ({
                ...window,
                bucket: account,
                observedAt,
                resetAt: observedAt + 60_000,
              })),
            }))
          )
        );
        return;
      }
      const account = req.headers["x-pool-account"];
      assert.ok(Schema.is(Schema.String)(account));
      calls.push(account);
      if (calls.length === 2) {
        second.resolve(undefined);
      }
      pending.set(account, res);
      if (account === "one") {
        arrived.resolve(undefined);
      }
    });
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        server.closeAllConnections();
        server.close();
      })
    );
    server.listen(config.proxySocket);
    yield* Effect.promise(async () => {
      await once(server, "listening");
    });
    return { calls, arrived: arrived.promise, second: second.promise, pending };
  });

const unused = async () =>
  await Promise.reject(new Error("unexpected control request"));

const start = (config: TeamConfig) =>
  Effect.gen(function* openOwner() {
    const ready =
      yield* Deferred.make<Effect.Success<ReturnType<typeof recover>>>();
    const runtime = yield* startRuntime({
      ...config,
      probe: () => Effect.succeed(true),
      recover: (token) =>
        recover(config, token).pipe(
          Effect.flatMap((state) => Deferred.succeed(ready, state)),
          Effect.asVoid
        ),
    });
    yield* Effect.addFinalizer(() => runtime.fault);
    const state = yield* Deferred.await(ready);
    yield* state.activate(runtime);
    const run = Effect.runPromiseWith(
      yield* Effect.context<SqlClient.SqlClient>()
    );
    const faults: string[] = [];
    const authorize = (caller: string) =>
      authorization({
        ...state,
        access: {
          verify: async () =>
            await Promise.resolve({
              caller,
              credential: caller,
              team: "team",
              admin: false,
              maxConcurrent: 1,
              entitlements: [],
              expiresAt: 4_000_000_000_000,
            }),
        },
        restored: Effect.succeed(true),
        check: check(runtime.token),
        stopped: runtime.isStopped,
        fresh: runtime.fresh,
        fault: (reason) =>
          Effect.sync(() => {
            faults.push(reason);
          }).pipe(Effect.andThen(runtime.fault)),
        reserve: config.reserve,
        run: async (task, signal) =>
          await run(privateSql(runtime.run(task)), { signal }),
      });
    const door = teamDoor({
      authorize: async (key, signal) =>
        await authorize(randomUUID())(key, signal),
      access: unused,
      console: unused,
      health: async () => await Promise.resolve(true),
      totalMs: 30_000,
    });
    yield* Effect.addFinalizer(() => Effect.sync(door.close));
    const port = yield* Effect.promise(async () => await listen(door.server));
    const blocked = Promise.withResolvers<undefined>();
    const send = async (model: string, stall = false) => {
      if (stall) {
        door.server.prependOnceListener("request", (_req, res) => {
          res.cork();
          res.on("newListener", (event: string) => {
            if (event === "drain" && res.writableNeedDrain) {
              blocked.resolve(undefined);
            }
          });
        });
      }
      const req = request(`http://127.0.0.1:${port}/v1/responses`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${accessKey()}`,
          "content-type": "application/json",
          [header]: randomUUID(),
        },
      });
      const result = responseOf(req)
        .then(async (res) => {
          res.resume();
          await once(res, "end");
          return res.statusCode;
        })
        .catch(() => 0);
      req.end(JSON.stringify({ model, input: "hello" }));
      return await result;
    };
    return { ...state, runtime, send, blocked: blocked.promise, faults };
  });

export const fixture = Effect.gen(function* finalDrain() {
  const accounts = ["one", "two"];
  const config = {
    ...configFor(yield* directory),
    accounts,
    drainMs: 300,
    slots: accounts.map((account) => ({
      account,
      provider: route.provider,
      service: false,
      inactive: false,
    })),
  };
  const vault = yield* vaultFixture;
  const provider = yield* inventory(config);
  const owner = (settings: TeamConfig) =>
    start(settings).pipe(Effect.provide(vault.backend));
  const first = yield* owner(config);
  const next = Effect.gen(function* takeover() {
    yield* first.runtime.fault;
    const settings = {
      ...config,
      owner: randomUUID(),
      vaultSocket: `${yield* directory}/vault`,
      socksSocket: `${yield* directory}/socks`,
    };
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE pool_leases SET expires_at=clock_timestamp() WHERE pool=${config.pool}`;
    return { ...(yield* owner(settings)), config: settings };
  });
  return { ...first, config, vault, provider, next };
});
