import "iii-effect/private";
import assert from "node:assert/strict";

import { Effect, Fiber } from "effect";
import { SqlClient } from "effect/sql";
import { test, vi } from "vitest";

import * as dispatch from "../src/team/dispatch.ts";
import { socketDoor } from "../src/team/managed.ts";
import { sonnet } from "./claude-routes.ts";
import { send } from "./team-claude-proxy.ts";
import { owner } from "./team-managed-owner.ts";
import { ordinaryConfig, sidecar } from "./team-ordinary-sidecar.ts";
import { postgres } from "./team-postgres.ts";
import { accepting } from "./team-socket-fixture.ts";
import { directory, vaultFixture } from "./team-vault-fixture.ts";

const cases = [
  // Access refuses the caller after a pause that ends inside the check. The
  // recheck stops at Access, before a second dispatch check.
  { variant: "revoked", pauses: 1, checks: 1, sent: false },
  { variant: "paused-healthy", pauses: 1, checks: 2, sent: true },
  { variant: "lost-reading", pauses: 1, checks: 2, sent: false },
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
          const config = ordinaryConfig(dir, ["one", "two"]);
          const parked: (() => void)[] = [];
          let arrived = Promise.withResolvers<undefined>();
          // Armed once the final check has started, not for admission. Each
          // check parks one read, so the writer's own minute probe cannot
          // take the place of the next check's.
          const held = { taken: 0, checks: () => 0 };
          const { calls, seen, probed } = yield* sidecar(config, {
            checking: () => held.checks() > 0,
            // Only the reserved account loses its reading. The healthy peer
            // must not trigger a new selection during the repeated check.
            unreadable: (account) =>
              variant === "lost-reading" &&
              account === "one" &&
              held.checks() === 2,
            beforeInventory: (reply) => {
              if (held.taken < Math.min(want.pauses, held.checks())) {
                held.taken += 1;
                parked.push(reply);
                arrived.resolve(undefined);
              } else {
                reply();
              }
            },
          });
          const revocation = { revoked: false };
          const active = yield* owner(
            config,
            yield* vaultFixture,
            1,
            undefined,
            revocation
          );
          // The writer reads the inventory once on its own at startup. Let
          // that read finish before arming anything.
          yield* active.scheduler.adjust(100);
          yield* Effect.promise(async () => {
            await probed;
          });
          const services = observed.mock.calls[0]?.[0];
          assert.ok(services);
          const admissions = vi.spyOn(services.router, "admit");
          const decisions = vi.spyOn(services.router, "checkDispatch");
          active.slowAccess();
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
          // The recheck is for the ticket admission made: the same hold, pin
          // and turn, on the account admission ranked first.
          assert.equal(admissions.mock.calls.length, 1);
          const [before] = seen;
          const hold = before?.active[0];
          assert.ok(before && hold);
          assert.equal(before.active.length, 1);
          assert.equal(before.turns, 1);
          assert.equal(hold.account, "one");
          assert.equal(hold.attempt, 1);
          assert.deepEqual(
            before.pins.map((pin) => [pin.account, pin.pending]),
            [["one", hold.id]]
          );
          assert.deepEqual(
            decisions.mock.calls.map(([ticket]) => ticket.id),
            Array.from({ length: want.checks }, () => hold.id)
          );
          // The minute probe can add a read, never a different stored state.
          assert.ok(seen.length >= want.checks + (want.sent ? 1 : 0));
          for (const stored of seen) {
            assert.deepEqual(stored, before);
          }
          const sql = yield* SqlClient.SqlClient;
          const [state] = yield* sql<{
            active: string;
            pins: number;
            settled: number;
          }>`SELECT body::jsonb->>'active' AS active,
            jsonb_array_length(body::jsonb->'pins') AS pins,
            jsonb_array_length(body::jsonb->'settled') AS settled FROM gateway_route_state`;
          assert.equal(state?.active, "[]");
          if (want.sent) {
            assert.deepEqual(calls, ["one"]);
            assert.equal(response.status, 200);
            // One charge for each limit of that one hold.
            assert.equal(state?.settled, hold.estimates.length);
          } else {
            // Never dispatched: no inference and nothing charged.
            assert.deepEqual(calls, []);
            assert.notEqual(response.status, 200);
            assert.equal(state?.settled, 0);
            assert.equal(state?.pins, 0);
          }
          if (variant === "lost-reading") {
            const code = "inventory_unavailable";
            assert.equal(response.status, 503);
            assert.equal(
              response.body,
              JSON.stringify({ error: { code, message: code } })
            );
            const hint = response.headers.findIndex(
              (name, index) =>
                index % 2 === 0 && name.toLowerCase() === "retry-after"
            );
            assert.ok(hint !== -1);
            assert.equal(response.headers[hint + 1], "5");
          }
          yield* Fiber.interrupt(active.service);
        }).pipe(Effect.scoped, Effect.provide(postgres), Effect.timeout(10_000))
      );
    } finally {
      vi.restoreAllMocks();
    }
  }
);
