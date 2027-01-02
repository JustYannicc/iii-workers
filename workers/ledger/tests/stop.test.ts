import assert from "node:assert/strict";

import { Effect, Exit, Fiber, Layer, Scope } from "effect";
import { call, testLayer, waitFor } from "iii-effect";
import { fire } from "iii-effect-adapters/testing/schedule";
import { test } from "vitest";

import {
  evidencePut,
  status,
  toolsReport,
  usageReport,
} from "../src/contracts.ts";
import { ledger } from "../src/worker.ts";
import { capture } from "./evidence-fixture.ts";
import { job, pool } from "./ledger-pool.ts";

// A pool gives Ledger two seconds from TERM to KILL, and one that had to be
// killed leaves it blocked until a person looks. Leaving the engine needs part
// of them. Waiting for a call that can't be interrupted takes at least one.
const stopMs = 1000;

// The worker with the grace Ledger asks for, or the one `layer` gives to a
// worker that asks for none.
const app = (caller = "gateway") => {
  let worker = testLayer({ name: "ledger" });
  const functions = ledger((options) => {
    worker = testLayer({
      name: options.name,
      caller: { worker: caller },
      shutdownGrace: options.shutdownGrace ?? "5 seconds",
    });
    return worker;
  }, true);
  return functions.pipe(Layer.provideMerge(worker));
};

const timed = async (stop: Effect.Effect<unknown>) => {
  const began = performance.now();
  await Effect.runPromise(stop);
  const took = performance.now() - began;
  assert.ok(took < stopMs, `stopped after ${Math.round(took)} ms`);
};

const standing = async (server: Awaited<ReturnType<typeof pool>>) => {
  await Effect.runPromise(
    waitFor("the database to stand still", server.standsStill, {
      within: "10 seconds",
    })
  );
};

const running = async (caller?: string) => {
  const scope = await Effect.runPromise(Scope.make());
  const context = await Effect.runPromise(
    Layer.buildWithScope(app(caller), scope)
  );
  return {
    start: Effect.runForkWith(context),
    answer: Effect.runPromiseWith(context),
    stop: Scope.close(scope, Exit.void),
  };
};

/** The caller of work that was cut off hears an error, never a result. */
const cutOff = async (work: Fiber.Fiber<unknown, unknown>) => {
  assert.ok(Exit.isFailure(await Effect.runPromise(Fiber.await(work))));
};

const holding = (text: string) => (message: Buffer) => message.includes(text);

// From which message on the database stands still: the first of a new
// connection, a look at the tables, or a statement of the sweep.
const waits: [string, (message: Buffer) => boolean][] = [
  ["a connection", () => true],
  ["a look at the tables", holding("to_regclass")],
  ["a statement of the sweep", holding("DELETE FROM ledger_rates")],
];

test.each(waits)(
  "a stop ends Ledger at once while its tick waits for %s",
  async (_, when) => {
    const server = await pool();
    const worker = await running();
    server.standStillWhen(when);
    const tick = worker.start(fire(job));
    await standing(server);
    await timed(worker.stop);
    await cutOff(tick);
  }
);

test.each(waits)(
  "a stop ends Ledger at once while a new try waits for %s",
  async (_, when) => {
    const server = await pool();
    const worker = await running();
    await server.away();
    await worker.answer(fire(job));
    const { state } = await worker.answer(call(status, {}));
    assert.equal(state, "unavailable");
    server.standStillWhen(when);
    await server.back();
    await standing(server);
    await timed(worker.stop);
  }
);

test.each(waits)(
  "a stop ends Ledger at once while its start waits for %s",
  async (_, when) => {
    const server = await pool();
    server.standStillWhen(when);
    const start = Effect.runFork(Layer.launch(app()));
    await standing(server);
    await timed(Fiber.interrupt(start));
  }
);

test("a stop ends Ledger at once while a usage report waits for a statement", async () => {
  const server = await pool();
  const worker = await running();
  server.standStillWhen(holding("REPEATABLE READ"));
  const report = worker.start(call(usageReport, { days: 7 }));
  await standing(server);
  await timed(worker.stop);
  await cutOff(report);
});

test("a stop ends Ledger at once while a tool report waits for a statement", async () => {
  const server = await pool();
  const worker = await running();
  server.standStillWhen(holding("clock_timestamp"));
  const report = worker.start(call(toolsReport, {}));
  await standing(server);
  await timed(worker.stop);
  await cutOff(report);
});

// The intake stores a capture and then removes the expired ones, each in a
// statement that commits by itself.
test.each([
  ["before", "INSERT INTO ledger_evidence", false],
  ["after", "DELETE FROM ledger_evidence", true],
])(
  "a capture cut off by a stop %s it was stored is there once when sent again",
  async (_, statement, duplicate) => {
    const server = await pool();
    const { message, signature } = capture({ pool: "pool" });
    const put = call(evidencePut, { message, signature });
    const stopped = await running("pools");
    server.standStillWhen(holding(statement));
    const first = stopped.start(put);
    await standing(server);
    await timed(stopped.stop);
    await cutOff(first);
    server.goOn();
    const next = await running("pools");
    assert.deepEqual(await next.answer(put), { duplicate });
    const [stored] = await server.sql(
      "SELECT count(*)::int AS captures FROM ledger_evidence"
    );
    assert.deepEqual(stored?.rows, [{ captures: 1 }]);
    await Effect.runPromise(next.stop);
  }
);
