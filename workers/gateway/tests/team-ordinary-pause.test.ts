import "iii-effect/private";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import { Effect, Fiber } from "effect";
import { SqlClient } from "effect/sql";
import { test, vi } from "vitest";

import type { TeamConfig } from "../src/team/config.ts";
import * as dispatch from "../src/team/dispatch.ts";
import { socketDoor } from "../src/team/managed.ts";
import { route, sonnet } from "./claude-routes.ts";
import { send } from "./team-claude-proxy.ts";
import { owner } from "./team-managed-owner.ts";
import { postgres } from "./team-postgres.ts";
import { accepting } from "./team-socket-fixture.ts";
import { configFor, directory, vaultFixture } from "./team-vault-fixture.ts";

// An ordinary sidecar stand-in with one healthy Claude subscription. Every
// request other than the private reads counts as an inference.
const sidecar = (
  config: TeamConfig,
  beforeInventory: (reply: () => void) => void
) =>
  Effect.gen(function* listen() {
    const calls: unknown[] = [];
    const observedAt = Date.now() - 100;
    const row = route(sonnet, "one", []);
    const reading = {
      ...row,
      observedAt,
      windows: row.windows.map((w) => ({
        ...w,
        observedAt,
        resetAt: observedAt + 3_600_000,
      })),
    };
    const server = createServer((req, res) => {
      req.resume();
      if (req.url === "/vault-ready") {
        res.end(JSON.stringify(config.slots));
        return;
      }
      if (req.url === "/accounting") {
        res.end("[]");
        return;
      }
      if (req.url === "/inventory") {
        beforeInventory(() => {
          res.end(JSON.stringify([reading]));
        });
        return;
      }
      calls.push(req.headers["x-pool-account"]);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        '{"content":[{"type":"text","text":"ok"}],"usage":{"input_tokens":2,"output_tokens":1}}'
      );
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
    return calls;
  });

const cases = [
  // Access refuses the caller after a pause that ends inside the check. The
  // recheck stops at Access, before a second dispatch check.
  { variant: "revoked", pauses: 1, checks: 1, sent: false },
  { variant: "paused-healthy", pauses: 1, checks: 2, sent: true },
  // The recheck meets another completed pause: nothing is sent.
  { variant: "paused-twice", pauses: 2, checks: 2, sent: false },
  { variant: "no-pause", pauses: 0, checks: 1, sent: true },
] as const;

// The final check reads the inventory after Access answered. A managed
// pause that starts and ends inside that read can hide anything Access or
// the lease changed meanwhile, so the same ticket is checked once more.
test.each(cases)(
  "ordinary dispatch after a pause completed inside the final check ($variant)",
  async (want) => {
    const { variant } = want;
    const observed = vi.spyOn(dispatch, "authorization");
    try {
      await Effect.runPromise(
        Effect.gen(function* ordinary() {
          const dir = yield* directory;
          const config = {
            ...configFor(dir),
            ttlMs: 30_000,
            renewMs: 5000,
            pauseMs: 10_000,
            accounts: ["one"],
            slots: [
              {
                account: "one",
                provider: "claude",
                service: false,
                inactive: false,
              },
            ],
          };
          const parked: (() => void)[] = [];
          let arrived = Promise.withResolvers<undefined>();
          // Armed once the final check has started, not for admission.
          const held = { remaining: 0, checks: () => 0 };
          const calls = yield* sidecar(config, (reply) => {
            if (held.remaining > 0 && held.checks() > 0) {
              held.remaining -= 1;
              parked.push(reply);
              arrived.resolve(undefined);
            } else {
              reply();
            }
          });
          const revocation = { revoked: false };
          const active = yield* owner(
            config,
            yield* vaultFixture,
            1,
            undefined,
            revocation
          );
          const services = observed.mock.calls[0]?.[0];
          assert.ok(services);
          const decisions = vi.spyOn(services.router, "checkDispatch");
          held.checks = () => decisions.mock.calls.length;
          const pause = Effect.gen(function* pauseAndRenew() {
            yield* active.elapsed.adjust(10_000);
            assert.equal(services.fresh(), false);
            const wait = services.waitForConfirmation;
            assert.ok(wait);
            const renewed = yield* Effect.forkChild(Effect.promise(wait), {
              startImmediately: true,
            });
            yield* active.scheduler.adjust(5000);
            assert.equal(yield* Fiber.join(renewed), true);
            assert.equal(services.fresh(), true);
          });
          // Hold the final check's inventory read once for each pause.
          const nextRead = Effect.promise(async () => {
            await arrived.promise;
            arrived = Promise.withResolvers<undefined>();
            return parked.shift();
          });
          held.remaining = want.pauses;
          const socket = `${dir}/models`;
          const failed = yield* socketDoor(socket, accepting).open(active.door);
          const pending = yield* Effect.forkChild(
            Effect.raceFirst(send(socket, sonnet, "caller"), failed)
          );
          for (let n = 0; n < want.pauses; n += 1) {
            const resume = yield* nextRead;
            yield* pause;
            revocation.revoked = variant === "revoked";
            resume?.();
          }
          const response = yield* Fiber.join(pending);
          assert.equal(services.proxy.completedPauses?.(), want.pauses);
          assert.equal(decisions.mock.calls.length, want.checks);
          const sql = yield* SqlClient.SqlClient;
          const [state] = yield* sql<{
            active: string;
            settled: string;
          }>`SELECT body::jsonb->>'active' AS active, body::jsonb->>'settled' AS settled FROM gateway_route_state`;
          assert.equal(state?.active, "[]");
          if (want.sent) {
            assert.deepEqual(calls, ["one"]);
            assert.equal(response.status, 200);
          } else {
            // Never dispatched: no inference and nothing charged.
            assert.deepEqual(calls, []);
            assert.notEqual(response.status, 200);
            assert.equal(state?.settled, "[]");
          }
          yield* Fiber.interrupt(active.service);
        }).pipe(Effect.scoped, Effect.provide(postgres), Effect.timeout(10_000))
      );
    } finally {
      vi.restoreAllMocks();
    }
  }
);
