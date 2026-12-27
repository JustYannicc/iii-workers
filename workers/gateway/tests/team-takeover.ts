// Real HTTP, proxy and vault sockets, dispatch, router and lease. Access,
// dependency probes, the proxy server and the secrets backend are stand-ins.
import "iii-effect/private";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, request } from "node:http";
import type { IncomingMessage } from "node:http";
import { text as bodyText } from "node:stream/consumers";

import { Deferred, Effect, Fiber, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { acquire, check, fenced } from "iii-effect-adapters/generation";

import { markWith } from "../src/proxy/vault-marks.ts";
import { liveHolds } from "../src/routing/drain.ts";
import type { TeamConfig } from "../src/team/config.ts";
import type { DoorOptions } from "../src/team/transport.ts";
import { teamDoor } from "../src/team/transport.ts";
import { listen, responseOf } from "./relay-fixtures.ts";
import { route } from "./team-dispatch-fixture.ts";
import { accessKey, owner } from "./team-managed-owner.ts";
import {
  configFor,
  directory,
  envelope,
  post,
  vaultFixture,
} from "./team-vault-fixture.ts";

const prefix =
  'data: {"type":"response.output_text.delta","delta":"first"}\n\n';
export const proxySocket = (
  config: TeamConfig,
  /** What its inventory says beside the accounts. */
  told?: { provider: string; renewals: string }
) =>
  Effect.gen(function* serve() {
    const aborted = Promise.withResolvers<undefined>();
    const attempts: unknown[] = [];
    let resume: (() => void) | undefined;
    let available = true;
    let declared = true;
    // Reads each record as the real proxy does, naming the one it has.
    let reads = false;
    let over = false;
    let stalled: (() => void) | undefined;
    let silent = false;
    const taken = Promise.withResolvers<undefined>();
    const found = new Map<string, string>();
    const mark = markWith(Redacted.value(config.credentials));
    const readable = async (account: string, ticket: string) => {
      const known = found.get(account);
      const reply = Promise.withResolvers<IncomingMessage>();
      const asked = request(
        {
          socketPath: config.vaultSocket,
          path: "/vault",
          method: "POST",
          headers: {
            authorization: `Bearer ${Redacted.value(config.credentials)}`,
            "x-pool-probe": ticket,
            ...(known !== undefined && { "x-pool-known": known }),
            ...(known !== undefined && over && { "x-pool-ended": "1" }),
          },
        },
        reply.resolve
      );
      asked.on("error", reply.reject);
      asked.end(JSON.stringify({ account, expected: "", value: "" }));
      const response = await reply.promise;
      const body = await bodyText(response);
      if (response.statusCode === 200) {
        found.set(account, mark(body));
      }
      return [200, 204, 429].includes(response.statusCode ?? 0);
    };
    const recordsReadable = async (ticket: string | string[] | undefined) => {
      if (!(reads && Schema.is(Schema.String)(ticket))) {
        return available;
      }
      const slots = await Promise.all(
        config.accounts.map(async (account) => await readable(account, ticket))
      );
      return slots.every(Boolean);
    };
    const server = createServer((req, res) => {
      req.resume();
      if (req.url === "/slots") {
        res.end(JSON.stringify(declared ? config.slots : []));
        return;
      }
      if (req.url === "/vault-ready" && stalled) {
        stalled();
        return;
      }
      if (req.url === "/vault-ready") {
        const answer = async () => {
          const ok = await recordsReadable(req.headers["x-pool-probe"]);
          res.end(JSON.stringify(ok ? config.slots : []));
        };
        void answer();
        return;
      }
      if (req.url === "/accounting") {
        res.end("[]");
        return;
      }
      if (req.url === "/inventory") {
        const observedAt = Date.now() - 100;
        if (told) {
          res.setHeader("X-Pool-Renewals", told.renewals);
        }
        res.end(
          JSON.stringify([
            {
              ...route,
              provider: told?.provider ?? route.provider,
              observedAt,
              windows: route.windows.map((w) => ({
                ...w,
                observedAt,
                resetAt: observedAt + 60_000,
              })),
            },
          ])
        );
        return;
      }
      attempts.push(req.headers["x-pool-account"]);
      res.on("close", () => {
        if (!res.writableEnded) {
          aborted.resolve(undefined);
        }
      });
      if (silent) {
        taken.resolve(undefined);
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(prefix);
      resume = () => {
        assert.equal(res.destroyed, false);
        res.write(prefix);
        res.end('data: {"type":"response.completed"}\n\n');
      };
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
    return {
      attempts,
      readRecords: () => {
        reads = true;
      },
      /** The access in every record it has has ended, or is new again. */
      endAccess: (ended: boolean) => {
        over = ended;
      },
      /** It takes the next readiness questions and never answers them. */
      stall: async () => {
        const asked = Promise.withResolvers<undefined>();
        stalled = () => {
          asked.resolve(undefined);
        };
        await asked.promise;
      },
      resumeReady: () => {
        stalled = undefined;
      },
      /** It takes the next request and never sends a byte of an answer. */
      silence: async () => {
        silent = true;
        await taken.promise;
      },
      mismatch: () => {
        declared = false;
      },
      unavailable: () => {
        available = false;
      },
      aborted: aborted.promise,
      /** Whether an answer has begun that `resume` can finish. */
      answering: () => resume !== undefined,
      resume: () => {
        assert.ok(resume);
        resume();
      },
    };
  });

const stream = (options: DoorOptions) =>
  Effect.gen(function* send() {
    const door = teamDoor(options);
    yield* Effect.addFinalizer(() => Effect.sync(door.close));
    const port = yield* Effect.promise(async () => await listen(door.server));
    const req = request(`http://127.0.0.1:${port}/v1/responses`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessKey()}`,
        "content-type": "application/json",
      },
    });
    const response = responseOf(req);
    req.end(JSON.stringify({ model: route.model, stream: true }));
    const res = yield* Effect.promise(async () => await response);
    assert.equal(res.statusCode, 200);
    const first = Promise.withResolvers<undefined>();
    const closed = Promise.withResolvers<undefined>();
    let text = "";
    res.on("data", (chunk: Buffer) => {
      text += chunk.toString();
      if (text.length >= prefix.length) {
        first.resolve(undefined);
      }
    });
    res.on("close", () => {
      closed.resolve(undefined);
    });
    yield* Effect.promise(async () => {
      await first.promise;
    });
    assert.equal(text, prefix);
    return Effect.gen(function* interrupted() {
      yield* Effect.promise(async () => {
        await closed.promise;
      });
      assert.equal(res.complete, false);
      assert.equal(text, prefix);
    });
  });

export const takeover = (frozen: boolean) =>
  Effect.gen(function* prove() {
    const sql = yield* SqlClient.SqlClient;
    const config = configFor(yield* directory);
    const next = {
      ...config,
      owner: randomUUID(),
      vaultSocket: `${yield* directory}/vault`,
      socksSocket: `${yield* directory}/next`,
    };
    const proxy = yield* proxySocket(config);
    const vault = yield* vaultFixture;
    const ttlMs = 4500;
    const renewMs = 1500;
    const first = yield* owner({ ...config, ttlMs, renewMs }, vault, 1);
    const { token, elapsed, scheduler, door } = first;
    const interrupted = yield* stream(door);
    const holds = fenced(token, liveHolds(token, "one"));
    assert.equal(yield* holds, 1);
    assert.deepEqual(proxy.attempts, ["one"]);
    const [pending] = yield* sql<{
      delivery: string;
    }>`SELECT delivery FROM gateway_outbox WHERE NOT ready`;
    assert.ok(pending);
    const [lease] = yield* sql<{
      deadline: string;
    }>`SELECT expires_at::text AS deadline FROM pool_leases WHERE pool=${config.pool}`;
    assert.ok(lease);
    // Start the contender independently. The database clock alone determines
    // when it can acquire, regardless of either socket or the first owner.
    const refused = yield* Deferred.make<undefined>();
    const successor = yield* Effect.forkChild(
      Effect.gen(function* replace() {
        const early = yield* Effect.flip(
          acquire(next.pool, next.owner, next.ttlMs)
        );
        assert.equal(early._tag, "LeaseLost");
        yield* Deferred.succeed(refused, undefined);
        const [remaining] = yield* sql<{
          ms: number;
        }>`SELECT ceil(extract(epoch FROM (${lease.deadline}::timestamptz-clock_timestamp()))*1000)::integer AS ms`;
        assert.ok(remaining && remaining.ms > 0);
        yield* Effect.sleep(remaining.ms + 10);
        const [expired] =
          yield* sql`SELECT 1 WHERE clock_timestamp() >= ${lease.deadline}::timestamptz`;
        assert.ok(expired);
        const successorOwner = yield* owner(next, vault, 2);
        assert.equal(successorOwner.token.generation, token.generation + 1);
        assert.equal(
          yield* fenced(
            successorOwner.token,
            liveHolds(successorOwner.token, "one")
          ),
          0
        );
        const change = { expected: vault.current(), value: envelope() };
        assert.equal(yield* post(next, change), 200);
        assert.equal(vault.current(), change.value);
        assert.equal(vault.swaps(), 1);
      })
    );
    yield* Deferred.await(refused);
    yield* elapsed.adjust(ttlMs - renewMs);
    assert.equal(first.service.pollUnsafe(), undefined);
    yield* Effect.promise(async () => {
      await assert.rejects(
        door.authorize(accessKey(), new AbortController().signal),
        { name: "StaleOwnerError" }
      );
    });
    if (frozen) {
      // SIGSTOP can leave the upstream open across a swap. The example proxy
      // bounds response headers at two minutes, with no whole-stream deadline.
      // Gateway's 150 s idle and total timers cannot run while it is frozen.
      yield* Fiber.join(successor);
      proxy.resume();
      yield* interrupted;
    } else {
      // Refuse the delayed heartbeat and settlement without expiring the lease
      // by hand. The successor must still recover the unsettled hold.
      yield* sql`CREATE FUNCTION refuse_old_write() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'write refused'; END $$`;
      yield* sql`CREATE TRIGGER no_renew BEFORE UPDATE ON pool_leases
      FOR EACH ROW WHEN (NEW.generation=OLD.generation) EXECUTE FUNCTION refuse_old_write()`;
      yield* sql`CREATE TRIGGER no_finish BEFORE UPDATE ON gateway_route_state
      FOR EACH ROW WHEN ((NEW.body::jsonb->>'generation')='1') EXECUTE FUNCTION refuse_old_write()`;
      yield* scheduler.adjust(renewMs);
      yield* first.stopped;
      yield* Effect.promise(async () => {
        await proxy.aborted;
      }).pipe(Effect.timeout(2000));
      yield* interrupted;
      yield* check(token);
      assert.equal(yield* holds, 1);
      const [before] =
        yield* sql`SELECT 1 FROM pool_leases WHERE pool=${token.pool}
      AND expires_at=${lease.deadline}::timestamptz AND clock_timestamp() < expires_at`;
      assert.ok(before);
      yield* sql`DROP TRIGGER no_finish ON gateway_route_state`;
      yield* sql`DROP TRIGGER no_renew ON pool_leases`;
      yield* sql`DROP FUNCTION refuse_old_write()`;
      yield* Fiber.join(successor);
    }
    yield* first.stopped;
    assert.equal(first.status.draining, true);
    assert.deepEqual(proxy.attempts, ["one"]);
    assert.deepEqual(
      yield* sql`SELECT turn->>'status' AS status FROM ledger_attempts
      WHERE delivery=${pending.delivery}`,
      [{ status: "interrupted" }]
    );
  }).pipe(Effect.scoped, Effect.timeout(12_000));
