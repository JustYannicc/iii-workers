// Connect starts beside web-sessions, or before it: what web-sessions says of its accounts is asked for
// again until it answers, a few times and further and further apart.
import assert from "node:assert/strict";

import { Effect, Exit, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import { CurrentInvocation, implement, serve } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { accountsOf, services } from "../src/accounts.ts";
import { functionsList, webAccountsList, workersList } from "../src/callees.ts";
import type { Service } from "../src/contracts.ts";
import { startWebSessions } from "../src/web-reconcile.ts";
import {
  keepWaitingWebAccount,
  webSessionLive,
} from "../src/web-session-custody.ts";
import { makeWorld, open } from "./harness.ts";

const network: Service = {
  api: { base_url: "https://network.example.com" },
  auth: { site: "network", type: "web_session" },
  id: "network",
  name: "Network",
};

/** Asked by the worker that keeps web sessions, as a sign-in's first save does. */
const asKeeper = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provideService(effect, CurrentInvocation, {
    caller: {
      function: undefined,
      invocation: undefined,
      worker: "web-sessions",
    },
    functionId: "connect::web-sessions::session",
    invocationId: "test",
    observer: undefined,
    recognised: Effect.succeed("recognised" as const),
    within: undefined,
  });

type Says = "nothing" | "not there" | "fails" | "answers";

/** The engine and web-sessions as they are when connect looks for the `n`th time. */
const starting = (at: (look: number) => Says) => {
  const seen = { looks: 0, reads: 0 };
  const layer = serve(
    implement(functionsList, () =>
      Effect.succeed({
        functions: [
          { function_id: webAccountsList.id, worker_name: "web-sessions" },
        ],
      })
    ),
    // Listed once for each look at who serves web-sessions' list, and for nothing else at a start.
    implement(workersList, () =>
      Effect.suspend(() => {
        seen.looks += 1;
        const says = at(seen.looks);
        return says === "nothing"
          ? Effect.die(new Error("the engine did not reply"))
          : Effect.succeed({
              workers:
                says === "not there"
                  ? []
                  : [{ name: "web-sessions", status: "connected" }],
            });
      })
    ),
    implement(webAccountsList, () =>
      Effect.suspend(() => {
        seen.reads += 1;
        return at(seen.looks) === "fails"
          ? Effect.die(new Error("not ready"))
          : Effect.succeed({
              accounts: [
                {
                  account: "work",
                  checked_at: "2026-01-01T00:00:00.000Z",
                  site: "network",
                  state: "connected" as const,
                },
              ],
            });
      })
    )
  );
  return { layer, seen };
};

/** Starts connect, lets `seconds` pass one by one, and answers when each look was made. */
const start = async (
  at: (look: number) => Says,
  { described = true, seconds = 9 * 60 } = {}
) => {
  const { close, run } = open(makeWorld());
  onTestFinished(close);
  const { layer, seen } = starting(at);
  const exit = await run(
    Effect.gen(function* started() {
      if (described) {
        yield* services.set(network.id, network);
        yield* keepWaitingWebAccount(network, "network", "work", false);
        yield* webSessionLive
          .handler({ account: "work", site: "network" })
          .pipe(asKeeper);
      }
      const fiber = yield* Effect.forkChild(startWebSessions);
      const lookedAt: number[] = [];
      for (let second = 0; second <= seconds; second += 1) {
        yield* TestClock.adjust(second === 0 ? 0 : "1 second");
        while (lookedAt.length < seen.looks) {
          lookedAt.push(second);
        }
      }
      const ended = fiber.pollUnsafe() !== undefined;
      yield* Fiber.interrupt(fiber);
      const [account] = yield* accountsOf();
      return { ended, lookedAt, status: account?.status };
    }).pipe(Effect.provide(Layer.merge(TestClock.layer(), Layer.fresh(layer))))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  return { ...exit.value, reads: seen.reads };
};

for (const [what, early] of [
  ["web-sessions is not there yet", "not there"],
  ["the engine does not reply", "nothing"],
  ["web-sessions' list fails", "fails"],
] as const) {
  test(`while ${what}, connect asks again until the first answer, and then no more`, async () => {
    const r = await start((look) => (look < 4 ? early : "answers"));
    assert.deepEqual(r.lookedAt, [0, 5, 15, 35]);
    assert.equal(r.status, "connected");
    assert.equal(r.ended, true);
  });
}

test("without web-sessions connect asks a few times, further and further apart, and leaves it to the schedule", async () => {
  const r = await start(() => "not there");
  assert.deepEqual(r.lookedAt, [0, 5, 15, 35, 75, 155]);
  assert.equal(r.reads, 0);
  assert.equal(r.ended, true);
});

test("an answer at once is asked for once", async () => {
  const r = await start(() => "answers");
  assert.deepEqual(r.lookedAt, [0]);
  assert.equal(r.reads, 1);
  assert.equal(r.status, "connected");
});

test("with no website's service described there is nothing to ask for", async () => {
  const r = await start(() => "not there", { described: false });
  assert.deepEqual(r.lookedAt, []);
  assert.equal(r.ended, true);
});
