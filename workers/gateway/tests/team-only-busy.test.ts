// A writer that only has too much to do says so. Nothing else may look like that.
import assert from "node:assert/strict";

import { onTestFinished, test, vi } from "vitest";

import { readStatus, statusHolder } from "../src/team/managed.ts";
import { onlyBusy } from "../src/team/only-busy.ts";
import { parseInference } from "../src/team/request.ts";
import { fixture } from "./team-dispatch-fixture.ts";

const yes = (): boolean => true;
const no = (): boolean => false;
const works = { fresh: yes, isStopped: no };
const hangs = async (): Promise<undefined> => {
  const never = Promise.withResolvers<undefined>();
  await never.promise;
};
const found = async () => await Promise.resolve("starting" as const);

test.each([
  ["a request was saved a moment ago", works, true, 1000, true],
  ["nothing was saved for five seconds", works, true, 5001, false],
  ["nothing was ever saved", works, true, Number.POSITIVE_INFINITY, false],
  ["the lease is unsure", { ...works, fresh: no }, true, 0, false],
  ["it was stopped", { ...works, isStopped: yes }, true, 0, false],
  ["it cannot record usage", works, false, 0, false],
] as const)("when %s", (_what, runtime, healthy, ago, busy) => {
  const savedAt = performance.now() - ago;
  assert.equal(onlyBusy(runtime, { healthy }, savedAt), busy);
});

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
  assert.equal(await read({ busy: yes }), "busy");
  assert.equal(await read({ busy: no }), "starting");
  assert.equal(await read({}), "starting");
  assert.equal(await read({ busy: yes, draining: true }), "draining");
  // A check that ends says what it found, however busy the writer is.
  assert.equal(await read({ busy: yes, probe: found }), "starting");
});

test("a request counts as saved when it is booked and when it is settled", async () => {
  let saved = 0;
  const sample = fixture(undefined, undefined, {
    fresh: yes,
    onSaved: () => {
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
  assert.equal(saved, 0);
  await authorized.dispatch(request, output);
  assert.equal(saved, 2);
});
