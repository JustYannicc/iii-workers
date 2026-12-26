import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";

import { Deferred, Effect, Fiber, Schedule } from "effect";
import { SqlClient } from "effect/sql";
import { check } from "iii-effect-adapters/generation";
import { test } from "vitest";

import { parseInference } from "../src/team/request.ts";
import { claim as requestClaim } from "./final-drain-fixture.ts";
import { accessKey, owner } from "./team-managed-owner.ts";
import { postgres } from "./team-postgres.ts";
import { proxySocket } from "./team-takeover.ts";
import {
  configFor,
  directory,
  envelope,
  post,
  vaultFixture,
} from "./team-vault-fixture.ts";

const setup = Effect.gen(function* setup() {
  const config = configFor(yield* directory);
  const vault = yield* vaultFixture;
  const proxy = yield* proxySocket(config);
  const first = yield* owner(config, vault, 1);
  const claim = { expected: vault.current(), value: envelope() };
  const commit = { expected: claim.value, value: envelope() };
  const stop = Effect.gen(function* stop() {
    first.service.interruptUnsafe();
    yield* Effect.yieldNow.pipe(
      Effect.repeat({ while: () => !first.status.draining })
    );
  });
  const sql = yield* SqlClient.SqlClient;
  const journal = sql`SELECT phase,outcome FROM pool_account_audit WHERE operation='refresh'`;
  return { config, vault, first, claim, commit, stop, journal, proxy };
});

test.each(["claim", "exchange", "commit"])(
  "planned replacement during %s finishes the original rotation once",
  async (barrier) => {
    await Effect.runPromise(
      Effect.gen(function* replaceOwner() {
        const { config, vault, first, claim, commit, stop, journal } =
          yield* setup;
        if (barrier === "claim") {
          vault.pause();
        }
        const claiming = yield* Effect.forkChild(post(config, claim, "claim"));
        if (barrier === "claim") {
          yield* Deferred.await(vault.entered);
          yield* stop;
          yield* Deferred.succeed(vault.resume, undefined);
        }
        assert.equal(yield* Fiber.join(claiming), 200);
        if (barrier === "exchange") {
          yield* stop;
          yield* first.scheduler.adjust(1000);
          yield* check(first.token);
          assert.equal(
            yield* post(config, { ...commit, expected: envelope() }, "commit"),
            403
          );
          assert.equal(
            yield* post(
              { ...config, credentials: config.routing },
              commit,
              "commit"
            ),
            403
          );
          assert.equal(yield* post(config, claim, "claim"), 403);
          assert.equal(yield* post(config), 403);
        }
        if (barrier === "commit") {
          vault.pause();
        }
        const writing = yield* Effect.forkChild(post(config, commit, "commit"));
        if (barrier === "commit") {
          yield* Deferred.await(vault.entered);
          yield* stop;
          yield* check(first.token);
          assert.equal(yield* post(config, commit, "commit"), 403);
          yield* Deferred.succeed(vault.resume, undefined);
        }
        assert.equal(yield* Fiber.join(writing), 200);
        yield* first.stopped;
        assert.equal(yield* Effect.isFailure(check(first.token)), true);
        const replacement = { ...config, owner: randomUUID() };
        const second = yield* owner(replacement, vault, 2);
        assert.equal(yield* post(replacement), 200);
        assert.equal(yield* post(replacement, commit, "commit"), 403);
        assert.equal(vault.swaps(), 2);
        assert.ok(vault.current() === commit.value);
        assert.deepEqual(yield* journal, [
          { phase: "pending", outcome: "applied" },
        ]);
        second.service.interruptUnsafe();
        yield* second.stopped;
      }).pipe(Effect.scoped, Effect.provide(postgres), Effect.timeout(12_000))
    );
  }
);

test("a missing commit at the cut leaves the lease to expire and the claim withheld", async () => {
  await Effect.runPromise(
    Effect.gen(function* cut() {
      const { config, vault, first, claim, stop, journal } = yield* setup;
      assert.equal(yield* post(config, claim, "claim"), 200);
      yield* stop;
      yield* first.scheduler.adjust(3999);
      assert.equal(first.service.pollUnsafe(), undefined);
      yield* first.scheduler.adjust(1);
      yield* first.stopped;
      yield* check(first.token);
      assert.equal(vault.swaps(), 1);
      assert.deepEqual(yield* journal, [{ phase: "claimed", outcome: null }]);
    }).pipe(Effect.scoped, Effect.provide(postgres), Effect.timeout(10_000))
  );
});

test("a stop during final verification abandons the unsent claim", async () => {
  await Effect.runPromise(
    Effect.gen(function* unsent() {
      const { config, vault, first, claim, stop, journal } = yield* setup;
      vault.pauseBeforeSwap();
      const claiming = yield* Effect.forkChild(post(config, claim, "claim"));
      yield* Deferred.await(vault.entered);
      assert.deepEqual(yield* journal, [{ phase: "pending", outcome: null }]);
      yield* stop;
      yield* Deferred.succeed(vault.resume, undefined);
      assert.equal(yield* Fiber.join(claiming), 403);
      yield* first.stopped;
      assert.equal(vault.swaps(), 0);
      assert.ok(vault.current() === claim.expected);
      assert.deepEqual(yield* journal, [
        { phase: "abandoned", outcome: "abandoned" },
      ]);
    }).pipe(Effect.scoped, Effect.provide(postgres), Effect.timeout(10_000))
  );
});

const lateDiscovery = async (atSignal: boolean) => {
  await Effect.runPromise(
    Effect.gen(function* lateRead() {
      const config = configFor(yield* directory);
      const vault = yield* vaultFixture;
      const startup = Promise.withResolvers<undefined>();
      const checking = Promise.withResolvers<() => void>();
      const attempted = Promise.withResolvers<number>();
      let pause = false;
      let discoveryResumed = false;
      const proxy = createServer((req, res) => {
        req.resume();
        if (req.url === "/vault-ready") {
          res.end(JSON.stringify(config.slots));
        } else if (req.url === "/accounting" && pause) {
          checking.resolve(() => {
            discoveryResumed = true;
            res.end("[]");
          });
        } else if (req.url === "/inventory" && !discoveryResumed) {
          res.end("[]");
          startup.resolve(undefined);
        } else if (req.url === "/inventory") {
          const claim = { expected: vault.current(), value: envelope() };
          // Keep the admitted discovery alive until the claim has answered.
          Effect.runPromise(post(config, claim, "claim"))
            .then((status) => {
              attempted.resolve(status);
              return res.end("[]");
            })
            .catch(() => {
              attempted.reject(new Error("claim did not answer"));
              res.destroy();
            });
        } else {
          res.end("[]");
        }
      });
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          proxy.closeAllConnections();
          proxy.close();
        })
      );
      proxy.listen(config.proxySocket);
      yield* Effect.promise(async () => {
        await once(proxy, "listening");
      });
      const first = yield* owner(config, vault, 1);
      // Let startup inventory answer before admitting the discovery.
      yield* first.scheduler.adjust(100);
      yield* Effect.promise(async () => {
        await startup.promise;
      });
      const { signal } = new AbortController();
      const session = yield* Effect.promise(
        async () => await first.door.authorize(accessKey(), signal)
      );
      pause = true;
      yield* first.elapsed.adjust(500);
      const discovery = session.discover(signal).catch(() => null);
      const resume = yield* Effect.promise(async () => await checking.promise);
      if (atSignal) {
        // Freeze the first step of the finalizer. Closing runtime admission
        // would also refuse this claim, masking a missing vault stop check.
        first.status.draining = true;
      } else {
        first.service.interruptUnsafe();
        yield* Effect.yieldNow.pipe(
          Effect.repeat({ while: () => !first.status.draining })
        );
      }
      resume();
      assert.equal(
        yield* Effect.promise(async () => await attempted.promise),
        403
      );
      yield* Effect.promise(async () => await discovery);
      if (atSignal) {
        first.service.interruptUnsafe();
      }
      yield* first.stopped;
      assert.equal(vault.swaps(), 0);
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(yield* sql`SELECT phase FROM pool_account_audit`, []);
    }).pipe(Effect.scoped, Effect.provide(postgres), Effect.timeout(10_000))
  );
};

test("an admitted discovery reaching active inventory during drain cannot start a claim", async () => {
  await lateDiscovery(false);
});

test("an admitted discovery reaching active inventory at the stop signal cannot start a claim", async () => {
  await lateDiscovery(true);
});

test("a matching continuation cannot commit after another writer takes over", async () => {
  await Effect.runPromise(
    Effect.gen(function* takeover() {
      const { config, vault, first, claim, commit, journal } = yield* setup;
      assert.equal(yield* post(config, claim, "claim"), 200);
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE pool_leases SET expires_at=clock_timestamp() WHERE pool=${config.pool}`;
      const settings = {
        ...config,
        owner: randomUUID(),
        vaultSocket: `${yield* directory}/vault`,
        socksSocket: `${yield* directory}/socks`,
      };
      const second = yield* owner(settings, vault, 2);
      assert.equal(yield* post(config, commit, "commit"), 403);
      assert.equal(yield* post(settings, commit, "commit"), 403);
      assert.equal(yield* post(settings), 403);
      assert.equal(vault.swaps(), 1);
      assert.deepEqual(yield* journal, [
        { phase: "claimed", outcome: "uncertain" },
      ]);
      first.service.interruptUnsafe();
      yield* first.stopped;
      yield* check(second.token);
      second.service.interruptUnsafe();
      yield* second.stopped;
    }).pipe(Effect.scoped, Effect.provide(postgres), Effect.timeout(10_000))
  );
});

test("a stop abandons a waiting claim without telling the proxy to interrupt the live stream", async () => {
  await Effect.runPromise(
    Effect.gen(function* waiting() {
      const { config, vault, first, stop, journal, proxy } = yield* setup;
      const { signal } = new AbortController();
      const session = yield* Effect.promise(
        async () => await first.door.authorize(accessKey(), signal)
      );
      const input = parseInference(
        "/v1/responses",
        Buffer.from(JSON.stringify({ model: "version", stream: true })),
        false
      );
      assert.ok(input);
      const sent = Promise.withResolvers<undefined>();
      const stream = session.dispatch(input, {
        signal,
        write: async () => {
          sent.resolve(undefined);
          await Promise.resolve();
        },
      });
      yield* Effect.promise(async () => {
        await sent.promise;
      });
      const claiming = yield* Effect.forkChild(
        requestClaim(config, vault.current())
      );
      yield* journal.pipe(
        Effect.repeat({
          while: (rows) => rows.length === 0,
          schedule: Schedule.spaced(10),
        })
      );
      yield* stop;
      yield* first.scheduler.adjust(50);
      const reply = yield* Fiber.join(claiming);
      proxy.resume();
      yield* Effect.promise(async () => await stream);
      yield* first.stopped;
      assert.equal(reply.status, 403);
      assert.equal(reply.id, undefined);
      assert.equal(reply.body, "");
      assert.equal(vault.swaps(), 0);
      assert.deepEqual(yield* journal, [
        { phase: "abandoned", outcome: "abandoned" },
      ]);
    }).pipe(Effect.scoped, Effect.provide(postgres), Effect.timeout(10_000))
  );
});
