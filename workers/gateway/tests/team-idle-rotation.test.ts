import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";

import { Deferred, Effect, Fiber } from "effect";
import { SqlClient } from "effect/sql";
import { test } from "vitest";

import { route } from "./team-dispatch-fixture.ts";
import { owner } from "./team-managed-owner.ts";
import { postgres } from "./team-postgres.ts";
import {
  configFor,
  directory,
  envelope,
  post,
  vaultFixture,
} from "./team-vault-fixture.ts";

test.each(["before claim", "before swap", "after claim"])(
  "a planned stop %s during scheduled inventory leaves the replacement usable",
  async (phase) => {
    await Effect.runPromise(
      Effect.gen(function* exercise() {
        const config = configFor(yield* directory);
        const vault = yield* vaultFixture;
        const original = vault.current();
        const claim = { expected: original, value: envelope() };
        const commit = { expected: claim.value, value: envelope() };
        const arrived = Promise.withResolvers<() => void>();
        let reads = 0;
        const server = createServer((req, res) => {
          req.resume();
          switch (req.url ?? "") {
            case "/accounting": {
              res.end("[]");
              break;
            }
            case "/vault-ready": {
              res.end(JSON.stringify(config.slots));
              break;
            }
            case "/inventory": {
              reads += 1;
              const answer = () => {
                res.end(JSON.stringify([route]));
              };
              if (reads === 1) {
                arrived.resolve(answer);
              } else {
                answer();
              }
              break;
            }
            default: {
              res.writeHead(404).end();
            }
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
        const active = yield* owner(config, vault, 1);
        yield* active.scheduler.adjust(100);
        // No client request. Hold the writer's scheduled inventory open
        // while the sidecar reaches each side of the claim boundary.
        const answer = yield* Effect.promise(async () => await arrived.promise);
        const stop = Effect.gen(function* stop() {
          active.service.interruptUnsafe();
          yield* Effect.yieldNow.pipe(
            Effect.repeat({ while: () => !active.status.draining })
          );
        });
        if (phase === "before claim") {
          yield* stop;
          assert.equal(yield* post(config, claim, "claim"), 403);
        } else if (phase === "before swap") {
          vault.pauseBeforeSwap();
          const pending = yield* Effect.forkChild(post(config, claim, "claim"));
          yield* Deferred.await(vault.entered);
          yield* stop;
          yield* Deferred.succeed(vault.resume, undefined);
          assert.equal(yield* Fiber.join(pending), 403);
        } else {
          assert.equal(yield* post(config, claim, "claim"), 200);
          answer();
          yield* stop;
          assert.equal(yield* post(config, commit, "commit"), 200);
        }
        if (phase !== "after claim") {
          answer();
        }
        yield* active.stopped;
        assert.equal(reads, 1);
        const committed = phase === "after claim";
        assert.equal(vault.swaps(), committed ? 2 : 0);
        assert.ok(vault.current() === (committed ? commit.value : original));
        const replacement = { ...config, owner: randomUUID() };
        const next = yield* owner(replacement, vault, 2);
        assert.equal(yield* post(replacement), 200);
        const sql = yield* SqlClient.SqlClient;
        assert.deepEqual(
          yield* sql`SELECT phase FROM pool_account_audit WHERE operation='refresh'
        AND (outcome IS NULL OR outcome='uncertain')`,
          []
        );
        next.service.interruptUnsafe();
        yield* next.stopped;
      }).pipe(Effect.scoped, Effect.provide(postgres))
    );
  }
);
