// Interleave a policy change at the exact boundary between the external
// swap and its verification. The socket and PostgreSQL audit are real.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { request } from "node:http";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { testLayer } from "iii-effect";

import type { AccountAudit } from "../src/proxy/account-audit.ts";
import { serveVault } from "../src/proxy/vault.ts";

const send = async (
  socket: string,
  key: string,
  ticket?: string,
  signal?: AbortSignal
) => {
  const result = Promise.withResolvers<number>();
  const req = request(
    {
      socketPath: socket,
      signal,
      path: "/vault",
      method: "POST",
      headers: { authorization: `Bearer ${key}` },
    },
    (res) => {
      res.resume();
      result.resolve(res.statusCode ?? 0);
    }
  );
  const writing = ticket === undefined;
  if (writing) {
    req.setHeader("X-Pool-Operation", "account.sign_in");
  } else {
    req.setHeader("X-Pool-Probe", ticket);
  }
  req.on("error", () => {
    result.resolve(0);
  });
  req.end(
    JSON.stringify({
      account: "post-swap",
      expected: writing ? "empty" : "",
      value: writing ? randomBytes(48).toString("base64url") : "",
    })
  );
  return await result.promise;
};

export const proveDrift = (audit: AccountAudit, socket: string) =>
  Effect.gen(function* testDrift() {
    const sql = yield* SqlClient.SqlClient;
    const key = randomBytes(32).toString("hex");
    let started = Promise.withResolvers<undefined>();
    let stopped = Promise.withResolvers<undefined>();
    let pending: Promise<number> | undefined;
    let disconnect = false;
    let writes = 0;
    let extra = false;
    const backend = testLayer({
      name: "gateway",
      intercept: ({ functionId, payload }, proceed) => {
        if (functionId === "secrets::status") {
          return Effect.succeed({ key: { ok: true } });
        }
        if (functionId === "secrets::get") {
          const { name } = Schema.decodeUnknownSync(
            Schema.Struct({ name: Schema.String })
          )(payload);
          return Effect.succeed({
            name,
            ref: `secret://${name}`,
            store: "vault",
            backend: "fixture",
            consumers: extra ? ["gateway", "other"] : ["gateway"],
          });
        }
        if (functionId === "secrets::resolve") {
          return Effect.callback<never>(() => {
            started.resolve(undefined);
            return Effect.sync(() => {
              stopped.resolve(undefined);
            });
          });
        }
        if (functionId === "secrets::compare-and-set") {
          writes += 1;
          extra = true;
          return Effect.succeed({ swapped: true });
        }
        return proceed;
      },
    });
    const { verify } = yield* serveVault({
      ttlMs: 60_000,
      audit,
      accounts: ["post-swap"],
      key,
      socket,
      expectedBackend: "fixture",
      check: Effect.void,
      holds: () => Effect.void,
      readiness: async (_signal, ticket) => {
        const peer = new AbortController();
        pending = send(socket, key, ticket, peer.signal);
        await started.promise;
        if (disconnect) {
          peer.abort();
          // Hold readiness open until the server has cancelled the lookup.
          // Ending the ticket cannot be the reason for this cancellation.
          await stopped.promise;
        }
        return false;
      },
    }).pipe(Effect.provide(backend));
    const interrupted = Effect.gen(function* interruptProbe() {
      yield* Effect.flip(verify);
      yield* Effect.promise(async () => {
        await stopped.promise;
        assert.equal(await pending, 0);
      });
    });
    yield* interrupted;
    started = Promise.withResolvers<undefined>();
    stopped = Promise.withResolvers<undefined>();
    disconnect = true;
    yield* interrupted;
    yield* Effect.promise(async () => {
      assert.equal(await send(socket, key), 403);
      // Even if metadata later matches again, uncertainty survives.
      extra = false;
      assert.equal(await send(socket, key), 403);
    });
    assert.equal(writes, 1);
    assert.equal(yield* audit.isAvailable("post-swap"), false);
    assert.deepEqual(
      yield* sql`SELECT outcome FROM pool_account_audit WHERE account='post-swap'`,
      [{ outcome: "uncertain" }]
    );
  }).pipe(Effect.scoped, Effect.timeout(5000));
