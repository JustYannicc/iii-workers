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

const accounts = ["one", "two"];

// What admission stored for the one request: its hold, its session pin and
// its turn. A second admission or a new ranking would change one of them.
interface Stored {
  readonly active: readonly {
    readonly id: string;
    readonly account: string;
    readonly attempt: number;
    readonly estimates: readonly unknown[];
  }[];
  readonly pins: readonly {
    readonly account: string;
    readonly pending?: string;
  }[];
  readonly turns: number;
}

// An ordinary sidecar stand-in starts with two healthy Claude subscriptions. Every
// request other than the private reads counts as an inference. Once the
// final check has started, account two has the larger balance, so a ranking
// that ignored the session pin would leave account one. The stored state is read at each of the
// final check's inventory reads and at the inference.
const sidecar = (
  config: TeamConfig,
  checking: () => boolean,
  lostReading: () => boolean,
  beforeInventory: (reply: () => void) => void
) =>
  Effect.gen(function* listen() {
    const sql = yield* SqlClient.SqlClient;
    const calls: unknown[] = [];
    const seen: Stored[] = [];
    const probed = Promise.withResolvers<undefined>();
    const record = async () => {
      seen.push(
        ...(await Effect.runPromise(sql<Stored>`SELECT
          body::jsonb->'active' AS active, body::jsonb->'pins' AS pins,
          (SELECT count(*)::int FROM gateway_outbox) AS turns
          FROM gateway_route_state`))
      );
    };
    const observedAt = Date.now() - 100;
    const reading = (account: string) => {
      const larger = checking() && account === "two";
      const row = route(sonnet, account, [], larger ? 10_000 : 9000);
      // Only the reserved account loses its reading. The healthy peer must
      // not trigger a new selection during the repeated check.
      if (account === "one" && lostReading()) {
        return { ...row, healthy: false, observedAt: 0, windows: [] };
      }
      return {
        ...row,
        observedAt,
        windows: row.windows.map((w) => ({
          ...w,
          observedAt,
          resetAt: observedAt + 3_600_000,
        })),
      };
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
        const reply = () => {
          res.end(JSON.stringify(accounts.map(reading)));
        };
        if (!checking()) {
          res.once("finish", () => {
            probed.resolve(undefined);
          });
          reply();
          return;
        }
        record()
          .then(() => {
            beforeInventory(reply);
            return res;
          })
          .catch(() => res.destroy());
        return;
      }
      calls.push(req.headers["x-pool-account"]);
      record()
        .then(() => {
          res.writeHead(200, { "content-type": "application/json" });
          return res.end(
            '{"content":[{"type":"text","text":"ok"}],"usage":{"input_tokens":2,"output_tokens":1}}'
          );
        })
        .catch(() => res.destroy());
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
    return { calls, seen, probed: probed.promise };
  });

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
          const config = {
            ...configFor(dir),
            ttlMs: 30_000,
            renewMs: 5000,
            pauseMs: 10_000,
            accounts,
            slots: accounts.map((account) => ({
              account,
              provider: "claude",
              service: false,
              inactive: false,
            })),
          };
          const parked: (() => void)[] = [];
          let arrived = Promise.withResolvers<undefined>();
          // Armed once the final check has started, not for admission.
          const held = { remaining: 0, checks: () => 0 };
          const { calls, seen, probed } = yield* sidecar(
            config,
            () => held.checks() > 0,
            () => variant === "lost-reading" && held.checks() === 2,
            (reply) => {
              if (held.remaining > 0) {
                held.remaining -= 1;
                parked.push(reply);
                arrived.resolve(undefined);
              } else {
                reply();
              }
            }
          );
          const revocation = { revoked: false };
          const active = yield* owner(
            config,
            yield* vaultFixture,
            1,
            undefined,
            revocation
          );
          // The writer reads the inventory once on its own at startup. Let
          // that read finish, so every later one belongs to the request.
          yield* active.scheduler.adjust(100);
          yield* Effect.promise(async () => {
            await probed;
          });
          const services = observed.mock.calls[0]?.[0];
          assert.ok(services);
          const admissions = vi.spyOn(services.router, "admit");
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
          assert.deepEqual(
            seen,
            Array.from(
              { length: want.checks + (want.sent ? 1 : 0) },
              () => before
            )
          );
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
