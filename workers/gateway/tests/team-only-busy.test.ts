// A writer that only has too much to do says so. Nothing else may look like that.
import assert from "node:assert/strict";

import { onTestFinished, test, vi } from "vitest";

import { readStatus, statusHolder } from "../src/team/managed.ts";
import { notOnlyBusy, writerProgress } from "../src/team/only-busy.ts";
import { parseInference } from "../src/team/request.ts";
import { fixture, route } from "./team-dispatch-fixture.ts";

const yes = (): boolean => true;
const no = (): boolean => false;
const works = { fresh: yes, isStopped: no };
const hangs = async (): Promise<undefined> => {
  const never = Promise.withResolvers<undefined>();
  await never.promise;
};
const found = async () => await Promise.resolve("starting" as const);

// `ask` begins a request, `over` ends the oldest one that still waits, and `vain`
// does so because something did not answer.
type Step = "ask" | "over" | "vain" | "decided" | number;
const minutes = 600_000;

const cases: readonly (readonly [
  what: string,
  runtime: typeof works,
  healthy: boolean,
  steps: readonly Step[],
  why: string | undefined,
])[] = [
  [
    "a request was decided a moment ago",
    works,
    true,
    ["decided", 4999],
    undefined,
  ],
  ["nothing was ever asked", works, true, [minutes], "idle"],
  ["nobody asked for ten minutes", works, true, ["decided", minutes], "idle"],
  // The first seconds of a burst: the pool was idle, and nothing is saved yet.
  [
    "a burst has just begun",
    works,
    true,
    ["decided", minutes, "ask", 4999],
    undefined,
  ],
  // For example a model that does not exist, or a caller who left.
  [
    "one ended without a decision long before the burst",
    works,
    true,
    ["ask", 10, "over", minutes, "ask", 4999],
    undefined,
  ],
  ["the first one waits too long", works, true, ["ask", 5000], "stuck"],
  // Others that come and give up meanwhile are no sign of life.
  [
    "others come and give up while one waits",
    works,
    true,
    ["ask", "ask", 2000, "over", "ask", 2000, "over", "ask", 1000],
    "stuck",
  ],
  // The next one does not start the time anew.
  [
    "one gave up after five seconds and the next one asks",
    works,
    true,
    ["ask", 5000, "over", "ask", 10],
    "stuck",
  ],
  [
    "one after the other gives up after five seconds",
    works,
    true,
    ["ask", 6000, "over", 29_000, "ask", 6000, "over", 29_000, "ask", 10],
    "stuck",
  ],
  [
    "one after the other fails before five seconds are over",
    works,
    true,
    ["ask", 4500, "vain", 10, "ask", 4500, "vain", 10, "ask", 10],
    "stuck",
  ],
  // For example because no account could be read. That is a decision as well.
  [
    "one was refused with 503, but under the lock",
    works,
    true,
    ["ask", 10, "decided", "vain", 10_000],
    "idle",
  ],
  // For example because Access was slow, long before the burst.
  [
    "one gave up after five seconds long before the burst",
    works,
    true,
    ["ask", 6000, "over", minutes, "ask", 4999],
    undefined,
  ],
  [
    "one gave up half a minute ago",
    works,
    true,
    ["ask", 6000, "over", 30_000],
    "idle",
  ],
  // Not idle: somebody is still there.
  [
    "nothing follows a decision although others wait",
    works,
    true,
    ["ask", "ask", "decided", "over", 5000],
    "stuck",
  ],
  ["the lease is unsure", { ...works, fresh: no }, true, ["decided"], "lease"],
  [
    "it was stopped",
    { ...works, isStopped: yes },
    true,
    ["decided"],
    "stopped",
  ],
  ["it cannot record usage", works, false, ["decided"], "usage"],
];

test.each(cases)("when %s", (_what, runtime, healthy, steps, why) => {
  vi.useFakeTimers({ toFake: ["performance"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const progress = writerProgress();
  const waiting: ReturnType<typeof progress.asked>[] = [];
  for (const step of steps) {
    if (step === "ask") {
      waiting.push(progress.asked());
    } else if (step === "over" || step === "vain") {
      const over = waiting.shift();
      over?.(step === "vain");
      // Only the first call counts.
      over?.();
    } else if (step === "decided") {
      progress.decided();
    } else {
      vi.advanceTimersByTime(step);
    }
  }
  assert.equal(notOnlyBusy(runtime, { healthy }, progress), why);
});

const load = (): undefined => undefined;
const stuck = () => "stuck" as const;
const read = async (change: Partial<ReturnType<typeof statusHolder>>) => {
  const answer = readStatus({ ...statusHolder(), probe: hangs, ...change });
  await vi.advanceTimersByTimeAsync(1500);
  const { ready, reason } = await answer;
  return ready ? "ready" : reason;
};

test("only a check that hangs under load is busy, and a stop counts for more", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  assert.equal(await read({ notOnlyBusy: load }), "busy");
  assert.equal(await read({ notOnlyBusy: stuck }), "starting");
  assert.equal(await read({}), "starting");
  assert.equal(await read({ notOnlyBusy: load, draining: true }), "draining");
  // A check that ends says what it found, however busy the writer is.
  assert.equal(await read({ notOnlyBusy: load, probe: found }), "starting");
});

test("a request counts as decided when it is booked and when it is settled", async () => {
  let asked = 0;
  let over = 0;
  let saved = 0;
  const sample = fixture(undefined, undefined, {
    asked: () => {
      asked += 1;
      let first = true;
      return () => {
        over += Number(first);
        first = false;
      };
    },
    fresh: yes,
    onDecided: () => {
      saved += 1;
    },
  });
  const { signal } = new AbortController();
  const authorized = await sample.authorize("key", signal);
  const request = parseInference(
    "/v1/responses",
    Buffer.from('{"model":"version"}'),
    false
  );
  const unknown = parseInference(
    "/v1/responses",
    Buffer.from('{"model":"unheard-of"}'),
    false
  );
  assert.ok(request && unknown);
  const output = {
    signal,
    write: async () => {
      await Promise.resolve();
    },
  };
  await authorized.dispatch(unknown, output);
  assert.deepEqual([asked, over, saved], [1, 1, 0]);
  await authorized.dispatch(request, output);
  assert.deepEqual([asked, over, saved], [2, 2, 2]);
});

test.each([
  ["full accounts", { remaining: 0 }, "capacity"],
  // The test's clock stands still, so this is later than now.
  [
    "accounts nobody could read",
    { observedAt: 200_000 },
    "inventory_unavailable",
  ],
] as const)(
  "a request refused under the lock for %s counts as decided",
  async (_what, reading, code) => {
    let decided = 0;
    const sample = fixture(undefined, undefined, {
      fresh: yes,
      inventory: () => [
        {
          ...route,
          windows: route.windows.map((window) => ({ ...window, ...reading })),
        },
      ],
      onDecided: () => {
        decided += 1;
      },
    });
    const { signal } = new AbortController();
    const authorized = await sample.authorize("key", signal);
    const request = parseInference(
      "/v1/responses",
      Buffer.from('{"model":"version"}'),
      false
    );
    assert.ok(request);
    const refused = await authorized.dispatch(request, {
      signal,
      write: async () => {
        await Promise.resolve();
      },
    });
    assert.equal(refused?.code, code);
    assert.equal(decided, 1);
  }
);

test("a request whose caller left before it began is over as well", async () => {
  const progress = writerProgress();
  const sample = fixture(undefined, undefined, {
    asked: progress.asked,
    fresh: yes,
  });
  const { signal } = new AbortController();
  const authorized = await sample.authorize("key", signal);
  const request = parseInference(
    "/v1/responses",
    Buffer.from('{"model":"version"}'),
    false
  );
  assert.ok(request);
  await authorized
    .dispatch(request, {
      signal: AbortSignal.abort(),
      write: async () => {
        await Promise.resolve();
      },
    })
    .catch(() => {});
  assert.equal(progress.now(), "idle");
});

test.each([
  ["the pool stops", "readiness", "version", 503, true],
  ["there is no such model", undefined, "unheard-of", 404, false],
] as const)(
  "a request that ends because %s says whether it was in vain",
  async (_what, stop, model, status, vain) => {
    const said: boolean[] = [];
    const sample = fixture(stop, undefined, {
      asked:
        () =>
        (failed = false) => {
          said.push(failed);
        },
      fresh: yes,
    });
    const { signal } = new AbortController();
    const authorized = await sample.authorize("key", signal);
    const request = parseInference(
      "/v1/responses",
      Buffer.from(JSON.stringify({ model })),
      false
    );
    assert.ok(request);
    const refused = await authorized.dispatch(request, {
      signal,
      write: async () => {
        await Promise.resolve();
      },
    });
    assert.equal(refused?.status, status);
    assert.deepEqual(said, [vain]);
  }
);
