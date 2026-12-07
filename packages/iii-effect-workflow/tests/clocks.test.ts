// A clock's deadline wakes its run through a call of the worker's own sweep, so every wake is an
// invocation; a lost call leaves the clock for the next tick, and sweeps never overlap.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Schema } from "effect";
import { implement, memoryState, serve } from "iii-effect";
import type { MemoryState } from "iii-effect";
import { stateList } from "iii-effect/state";

import {
  attention,
  boot,
  count,
  keysIn,
  ran,
  stateWith,
  sweepId,
  until,
} from "./harness.ts";
import { Sleeper, SleeperLive } from "./workflows.ts";

// Every call the worker makes passes the state function first, its own sweep included.
const watchingSweeps = (
  real: MemoryState,
  seen: unknown[],
  answer: (payload: unknown) => { value: unknown } | undefined = () => {}
): MemoryState => {
  const state = stateWith(real, () => true);
  return (functionId, payload) => {
    if (functionId !== sweepId) {
      return state(functionId, payload);
    }
    seen.push(payload);
    return answer(payload);
  };
};

await test("a clock's deadline calls the worker's sweep, which fires it", async () => {
  ran.clear();
  const real = memoryState();
  const sweeps: unknown[] = [];
  const worker = await boot(SleeperLive, {
    engine: { sweep: false },
    state: watchingSweeps(real, sweeps),
  });
  const id = await worker.run(Sleeper.execute({ id: "t1" }, { discard: true }));
  await until("the nap to end", () => count("after nap") === 1);
  assert.deepEqual(sweeps, [{ clock: `${id}/nap` }]);
  await until("its rows to go", () => keysIn(real, attention).length === 0);
  await worker.close();
});

await test("a failed sweep call leaves the clock for the next tick", async () => {
  ran.clear();
  const real = memoryState();
  const sweeps: unknown[] = [];
  // The first call comes back as nothing a sweep answers: the call fails, the sweep never ran.
  const worker = await boot(SleeperLive, {
    engine: { sweep: false },
    state: watchingSweeps(real, sweeps, () =>
      sweeps.length === 1 ? { value: "lost" } : undefined
    ),
  });
  const id = await worker.run(Sleeper.execute({ id: "t2" }, { discard: true }));
  await until("the clock's call", () => sweeps.length === 1);
  assert.ok(keysIn(real, attention).includes(`clock/${id}/nap`));

  // The cron tick is the backstop: the clock is still there for it to fire, so nothing fired it.
  const swept = await worker.sweep();
  assert.equal(swept.clocks, 1);
  await until("the nap to end", () => count("after nap") === 1);
  await until("its rows to go", () => keysIn(real, attention).length === 0);
  // The timer called once and gave up; only the test's own sweep (no clock named) came after.
  assert.deepEqual(sweeps, [{ clock: `${id}/nap` }, {}]);
  assert.equal(count("after nap"), 1);
  await worker.close();
});

await test("a sweep asked for while one runs makes it go round again; two never run at once", async () => {
  const real = memoryState();
  const entered = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  let lists = 0;
  let listing = 0;
  let overlapped = false;
  const state = stateWith(real, (seen) => seen.fn !== "list");
  // Every list passes through here; the first one waits for the test.
  const lister = serve(
    implement(stateList, (input) =>
      Effect.promise(async () => {
        lists += 1;
        listing += 1;
        overlapped ||= listing > 1;
        if (lists === 1) {
          entered.resolve(undefined);
          await release.promise;
        }
        listing -= 1;
        return Schema.decodeUnknownSync(stateList.output)(
          real(stateList.id, input)?.value
        );
      })
    )
  );
  const worker = await boot(SleeperLive, {
    engine: { sweep: false },
    standIns: lister,
    state,
  });
  const first = worker.sweep();
  await entered.promise;
  assert.deepEqual(await worker.sweep(), {
    clocks: 0,
    parents: 0,
    runs: 0,
    stuck: 0,
  });
  release.resolve(undefined);
  await first;
  assert.equal(lists, 2);
  assert.equal(overlapped, false);
  await worker.close();
});
