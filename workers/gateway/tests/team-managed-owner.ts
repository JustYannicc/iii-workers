// Feed runTeam the same private endpoints as a managed process. Only the
// other services are fixtures. The opener hands the real door to the test.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";

import { respondReady } from "access/testing";
import { Clock, Deferred, Effect, Fiber, References } from "effect";
import { TestClock } from "effect/testing";
import { lookup } from "iii-effect-adapters/generation";

import type { TeamConfig } from "../src/team/config.ts";
import type { ManagedService } from "../src/team/managed-service.ts";
import { runTeam, statusHolder } from "../src/team/runtime.ts";
import type { Opener } from "../src/team/runtime.ts";
import type { DoorOptions } from "../src/team/transport.ts";
import { listen } from "./relay-fixtures.ts";
import type { vaultFixture } from "./team-vault-fixture.ts";

export const accessKey = () => randomBytes(32).toString("base64url");

export const owner = (
  config: TeamConfig,
  vault: Effect.Success<typeof vaultFixture>,
  generation: number,
  observation?: ManagedService,
  // Read at each verification, so a test can revoke the caller later.
  revocation?: { revoked: boolean },
  // Serve on this listener too, which closes after the writer's drain.
  listener?: Opener
) =>
  Effect.gen(function* serveOwner() {
    const principal = {
      caller: randomUUID(),
      credential: randomUUID(),
      team: "scope",
      maxConcurrent: 1,
      entitlements: [],
      admin: false,
      expiresAt: Date.now() + 60_000,
    };
    const challenge = Promise.withResolvers<() => void>();
    let paused = false;
    const toolKey = accessKey();
    const claim = Promise.withResolvers<() => void>();
    let hold = false;
    let consumed = false;
    let answerMs = 0;
    let verified = 0;
    let verifying: PromiseWithResolvers<() => void> | undefined;
    const exchanged = Promise.withResolvers<() => void>();
    const access = createServer((req, res) => {
      req.resume();
      if (req.url === "/internal/ready") {
        const reply = () => {
          respondReady(req, res, {
            pool: config.pool,
            owner: config.owner,
            generation,
          });
        };
        if (paused) {
          paused = false;
          challenge.resolve(reply);
        } else {
          reply();
        }
        return;
      }
      if (
        config.tools &&
        (req.url === "/internal/tools" || req.url === "/internal/tools/consume")
      ) {
        if (consumed || req.headers.authorization !== `Bearer ${toolKey}`) {
          res
            .writeHead(401, { "content-type": "application/json" })
            .end('{"error":"access_denied"}');
          return;
        }
        const reply = () => {
          res.writeHead(200, { "content-type": "application/json" }).end(
            JSON.stringify({
              ...principal,
              directoryRevision: 1,
              directoryHistory: "d".repeat(64),
            })
          );
        };
        if (req.url === "/internal/tools/consume") {
          consumed = true;
          if (hold) {
            claim.resolve(reply);
            return;
          }
        }
        reply();
        return;
      }
      if (req.url === "/access/v1/device/start") {
        exchanged.resolve(() => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end('{"interval":5}');
        });
        return;
      }
      assert.equal(req.url, "/internal/verify");
      if (revocation?.revoked === true) {
        res
          .writeHead(401, { "content-type": "application/json" })
          .end('{"error":"access_denied"}');
        return;
      }
      const reply = async () => {
        if (answerMs > 0) {
          await Effect.runPromise(elapsed.adjust(answerMs));
        }
        verified += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(principal));
      };
      if (verifying) {
        verifying.resolve(() => {
          void reply();
        });
        verifying = undefined;
        return;
      }
      void reply();
    });
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        access.closeAllConnections();
        access.close();
      })
    );
    const accessPort = yield* Effect.promise(async () => await listen(access));
    const opened = yield* Deferred.make<DoorOptions>();
    const status = statusHolder();
    const elapsed = yield* TestClock.make();
    const scheduler = yield* TestClock.make({ warningDelay: "15 seconds" });
    const live = yield* Clock.Clock;
    const service = yield* Effect.forkChild(
      runTeam(
        { ...config, accessPort },
        (door, writer) =>
          (listener?.(door, writer) ?? Effect.succeed(Effect.never)).pipe(
            Effect.map((failed) =>
              Deferred.succeed(opened, door).pipe(Effect.andThen(failed))
            )
          ),
        status,
        yield* References.CurrentLoggers,
        observation
      ).pipe(
        Effect.scoped,
        Effect.provide(vault.backend),
        Effect.provideService(Clock.Clock, {
          ...scheduler,
          currentTimeMillis: live.currentTimeMillis,
          currentTimeMillisUnsafe: () => live.currentTimeMillisUnsafe(),
          currentTimeNanos: live.currentTimeNanos,
          currentTimeNanosUnsafe: () => live.currentTimeNanosUnsafe(),
          monotonicTimeNanos: elapsed.monotonicTimeNanos,
          monotonicTimeNanosUnsafe: () => elapsed.monotonicTimeNanosUnsafe(),
        }),
        Effect.exit
      )
    );
    const door = yield* Deferred.await(opened).pipe(Effect.timeout(3000));
    const token = yield* lookup(config.pool, config.owner);
    assert.equal(token.generation, generation);
    // The first Ledger flush runs alongside the listener. The enclosing test
    // bounds this wait even on a slow runner.
    const reason = yield* Effect.promise(async () => await status.probe()).pipe(
      Effect.tap((result) =>
        result === "ledger_unavailable" ? Effect.sleep(10) : Effect.void
      ),
      Effect.repeat({
        while: (result) => result === "ledger_unavailable",
      })
    );
    assert.equal(reason, undefined);
    return {
      door,
      toolKey,
      holdClaim: async () => {
        hold = true;
        return await claim.promise;
      },
      token,
      elapsed,
      scheduler,
      status,
      service,
      // Access is asked right before each final check. With half a second gone,
      // that check reads the inventory itself, not what admission just read.
      slowAccess: () => {
        answerMs = 500;
      },
      verified: () => verified,
      /** Access takes its next key check and answers when told to. */
      holdVerify: async () => {
        verifying = Promise.withResolvers<() => void>();
        return await verifying.promise;
      },
      /** The device start Access has taken, and answers when told to. */
      exchanged: exchanged.promise,
      pauseAccess: async () => {
        paused = true;
        return await challenge.promise;
      },
      stopped: Fiber.await(service).pipe(Effect.timeout(2000)),
    };
  });
