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

// The final check reads the inventory after Access answered. Inside that
// read a managed pause starts and completes. "revoked" has Access refuse the
// caller from then on; the other two are healthy twins and controls.
test.each(["revoked", "paused-healthy", "revoked-without-pause"] as const)(
  "ordinary dispatch after Access answered and before the send (%s)",
  async (variant) => {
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
          const inventory = Promise.withResolvers<() => void>();
          let checking: (() => boolean) | undefined;
          const calls = yield* sidecar(config, (reply) => {
            if (checking?.() === true) {
              checking = undefined;
              inventory.resolve(reply);
            } else {
              reply();
            }
          });
          const access = { revoked: false };
          const active = yield* owner(
            config,
            yield* vaultFixture,
            1,
            undefined,
            access
          );
          const services = observed.mock.calls[0]?.[0];
          assert.ok(services);
          const decisions = vi.spyOn(services.router, "checkDispatch");
          checking = () => decisions.mock.calls.length > 0;
          const socket = `${dir}/models`;
          const failed = yield* socketDoor(socket, accepting).open(active.door);
          const pending = yield* Effect.forkChild(
            Effect.raceFirst(send(socket, sonnet, "caller"), failed)
          );
          const resume = yield* Effect.promise(
            async () => await inventory.promise
          );
          if (variant !== "revoked-without-pause") {
            yield* active.elapsed.adjust(10_000);
            assert.equal(services.fresh(), false);
            const wait = services.waitForConfirmation;
            assert.ok(wait);
            const parked = yield* Effect.forkChild(Effect.promise(wait), {
              startImmediately: true,
            });
            yield* active.scheduler.adjust(5000);
            assert.equal(yield* Fiber.join(parked), true);
            assert.equal(services.fresh(), true);
            assert.equal(services.proxy.completedPauses?.(), 1);
          }
          access.revoked = variant !== "paused-healthy";
          resume();
          const response = yield* Fiber.join(pending);
          const sql = yield* SqlClient.SqlClient;
          const state =
            yield* sql`SELECT body::jsonb->'active' AS active, body::jsonb->'settled' AS settled FROM gateway_route_state`;
          // Proof output for the hosted run: counts only, no headers or keys.
          process.stdout.write(
            `RESULT ${JSON.stringify({
              variant,
              status: response.status,
              inferences: calls.length,
              checks: decisions.mock.calls.length,
              pauses: services.proxy.completedPauses?.(),
              state,
            })}\n`
          );
          if (variant === "revoked") {
            assert.deepEqual(calls, [], "sent after a completed pause");
            assert.notEqual(response.status, 200);
          } else if (variant === "paused-healthy") {
            assert.deepEqual(calls, ["one"]);
            assert.equal(response.status, 200);
          }
          yield* Fiber.interrupt(active.service);
        }).pipe(Effect.scoped, Effect.provide(postgres), Effect.timeout(10_000))
      );
    } finally {
      vi.restoreAllMocks();
    }
  }
);
