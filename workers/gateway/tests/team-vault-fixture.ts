// A real vault socket and router journal. The secrets worker and the admission
// probe are local stand-ins. No request reaches a provider or a shared engine.
import "iii-effect/private";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";

import { Deferred, Effect, Redacted, Schema } from "effect";
import { CallFailed, testLayer } from "iii-effect";

import type { TeamConfig } from "../src/team/config.ts";

const account = "one";
const name = "pool.one";
export const envelope = () => randomBytes(48).toString("base64url");
export const configFor = (dir: string): TeamConfig => ({
  pool: randomUUID(),
  owner: randomUUID(),
  ttlMs: 60_000,
  renewMs: 15_000,
  drainMs: 5000,
  totalMs: 10_000,
  maxWaitMs: 1000,
  maxAgeMs: 60_000,
  pinMs: 300_000,
  maxQueue: 2,
  reserve: { tokens: 10, micros: 1, basisPoints: 1 },
  host: "127.0.0.1",
  port: 9876,
  origin: "https://example.com",
  accessPort: 9877,
  expectedBackend: "fixture",
  auditHealth: undefined,
  usageHealth: undefined,
  credentials: Redacted.make(randomBytes(32).toString("hex")),
  routing: Redacted.make(randomBytes(32).toString("hex")),
  database: Redacted.make("unused"),
  accounts: [account],
  slots: [{ account, provider: "lab", service: false, inactive: false }],
  serviceAccounts: [],
  inactiveAccounts: [],
  proxySocket: `${dir}/proxy`,
  vaultSocket: `${dir}/vault`,
  socksSocket: `${dir}/socks`,
  tools: false,
  egress: {
    route: "test",
    port: 9878,
    hosts: ["example.com"],
    exits: { test: ["192.0.2.1"] },
  },
});

export const post = (
  config: TeamConfig,
  change?: { expected: string; value: string },
  refresh?: "claim" | "commit" | "missing"
) =>
  Effect.promise(async () => {
    const reply = Promise.withResolvers<number>();
    const req = request(
      {
        socketPath: config.vaultSocket,
        agent: false,
        path: "/vault",
        method: "POST",
        signal: AbortSignal.timeout(10_000),
        headers: {
          authorization: `Bearer ${Redacted.value(config.credentials)}`,
        },
      },
      (response) => {
        response.on("error", reply.reject);
        let bytes = 0;
        response.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
        });
        response.on("end", () => {
          if (response.statusCode === 403 && bytes !== 0) {
            reply.reject(new Error("denied vault response contained data"));
            return;
          }
          reply.resolve(response.statusCode ?? 0);
        });
        response.resume();
      }
    );
    req.on("error", reply.reject);
    if (change) {
      req.setHeader(
        "X-Pool-Operation",
        refresh ? "refresh" : "account.sign_in"
      );
      if (refresh && refresh !== "missing") {
        req.setHeader("X-Pool-Step", refresh);
      }
    }
    req.end(JSON.stringify({ account, expected: "", value: "", ...change }));
    return await reply.promise;
  });

export const directory = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync("/tmp/managed-vault-")),
  (path) =>
    Effect.sync(() => {
      rmSync(path, { recursive: true, force: true });
    })
);
const refused = (functionId: string, code = "BACKEND_ERROR") =>
  Effect.fail(new CallFailed({ functionId, code, message: "refused" }));
export const vaultFixture = Effect.gen(function* vaultFixture() {
  const entered = yield* Deferred.make<undefined>();
  const resume = yield* Deferred.make<undefined>();
  const resolving = yield* Deferred.make<undefined>();
  const readInterrupted = yield* Deferred.make<undefined>();
  let stall = false;
  let current = envelope();
  let swaps = 0;
  let loseReply = false;
  let drift = false;
  let pause = false;
  let limited = false;
  let reason = "rate_limited";
  let silent = false;
  let metadataUntilPause = 0;
  /** The office route, and what happens while its page is fetched. */
  const route = {
    up: true,
    daemon: true,
    seen: "192.0.2.1",
    fetching: Effect.void,
  };
  const calls: string[] = [];
  const events: unknown[] = [];
  const backend = testLayer({
    onEvent: (event) => {
      events.push(event);
    },
    name: "pools",
    intercept: ({ functionId, payload }) => {
      calls.push(functionId);
      switch (functionId) {
        case "tailscale::egress::status": {
          return Effect.succeed({
            route: "test",
            since: 1,
            up: route.up,
            daemon: route.daemon,
            locked: true,
            listening: { socks: true, http: null },
            proxy: "socks5h://127.0.0.1:9878",
            exit_node: { name: "test", online: true, in_use: true },
          });
        }
        case "tailscale::egress::verify": {
          return Effect.as(route.fetching, {
            route: "test",
            ok: true,
            exit_node: "test",
            expected_by: "list",
            address_seen: route.seen,
            direct_address: "192.0.2.2",
          });
        }
        case "fixture::status": {
          return Effect.succeed({ reason: limited ? reason : "ok" });
        }
        case "secrets::status": {
          return Effect.succeed({ key: { ok: true } });
        }
        case "secrets::get": {
          // A retry can need a second slot's metadata. Only the first
          // fixture record supports resolution and replacement.
          const record = Schema.is(
            Schema.Struct({ name: Schema.Literal("pool.two") })
          )(payload)
            ? "pool.two"
            : name;
          const result = Effect.succeed({
            name: record,
            ref: `secret://${record}`,
            store: "vault",
            backend: drift ? "other" : "fixture",
            consumers: ["pools"],
            // As the secrets worker does, never the value itself.
            fingerprint: createHash("sha256")
              .update(current)
              .digest("hex")
              .slice(0, 16),
            created_at: "2026-01-01T00:00:00.000Z",
            updated_at: "2026-01-01T00:00:00.000Z",
          });
          drift = false;
          metadataUntilPause -= 1;
          if (metadataUntilPause === 0) {
            return Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Deferred.await(resume)),
              Effect.andThen(result)
            );
          }
          return result;
        }
        case "secrets::resolve": {
          if (limited) {
            return refused(functionId);
          }
          if (stall) {
            return Deferred.succeed(resolving, undefined).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() =>
                Deferred.succeed(readInterrupted, undefined)
              )
            );
          }
          return Effect.succeed({ name, value: current });
        }
        case "secrets::compare-and-set": {
          if (silent) {
            return refused(functionId, "SECRET_BACKEND_UNAVAILABLE");
          }
          if (limited) {
            return refused(functionId);
          }
          return Effect.gen(function* swap() {
            swaps += 1;
            if (pause) {
              yield* Deferred.succeed(entered, undefined);
              yield* Deferred.await(resume);
            }
            const { expected, value } = Schema.decodeUnknownSync(
              Schema.Struct({ expected: Schema.String, value: Schema.String })
            )(payload);
            const swapped = expected === current;
            if (swapped) {
              current = value;
              if (loseReply) {
                loseReply = false;
                return yield* new CallFailed({
                  functionId,
                  code: "TIMEOUT",
                  message: "missing reply",
                });
              }
            }
            return { swapped };
          });
        }
        default: {
          return Effect.die("unexpected worker call");
        }
      }
    },
  });
  return {
    backend,
    calls,
    events,
    route,
    resolving,
    readInterrupted,
    stallRead: (now = true) => {
      stall = now;
    },
    /** The store fails every read and write, and its status says why. */
    limit: (now: boolean, why = "rate_limited") => {
      limited = now;
      reason = why;
    },
    /** The store answers no write, as when it hangs. */
    silence: (now: boolean) => {
      silent = now;
    },
    entered,
    resume,
    pauseBeforeSwap: () => {
      // The first metadata check precedes reservation. The second follows it.
      metadataUntilPause = 2;
    },
    pause: () => {
      pause = true;
    },
    driftOnce: () => {
      drift = true;
    },
    loseNextReply: () => {
      loseReply = true;
    },
    replaceRecord: (value: string) => {
      current = value;
    },
    current: () => current,
    swaps: () => swaps,
  };
});
