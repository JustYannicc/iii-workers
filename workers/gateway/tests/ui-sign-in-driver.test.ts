// The calls behind the sign-in panel, against a stand-in gateway whose answers the test releases.
import assert from "node:assert/strict";
import { test } from "node:test";

import { signInDriver } from "../ui/src/sign-in-driver.ts";
import type { SignInCalls } from "../ui/src/sign-in-driver.ts";
import { idle, signInStep } from "../ui/src/sign-in-flow.ts";
import type { SignInFlow } from "../ui/src/sign-in-flow.ts";
import type { SignInProgress, SignInStarted } from "../ui/src/types.ts";

type Pending<T> = PromiseWithResolvers<T>;

const pending = <T>(): Pending<T> => Promise.withResolvers<T>();

const setup = () => {
  let flow: SignInFlow = idle;
  const starts: Pending<SignInStarted>[] = [];
  const statuses: Pending<SignInProgress>[] = [];
  const cancelled: string[] = [];
  const finished: string[] = [];
  let signedIn = 0;
  const calls: SignInCalls = {
    signInCancel: async (state) => {
      cancelled.push(state);
      return await Promise.resolve({ cancelled: true });
    },
    signInFinish: async (_provider, _state, redirectUrl) => {
      finished.push(redirectUrl);
      return await Promise.resolve({ status: "wait" as const });
    },
    signInStart: async () => {
      const answer = pending<SignInStarted>();
      starts.push(answer);
      return await answer.promise;
    },
    signInStatus: async () => {
      const answer = pending<SignInProgress>();
      statuses.push(answer);
      return await answer.promise;
    },
  };
  const driver = signInDriver({
    calls: () => calls,
    dispatch: (event) => {
      flow = signInStep(flow, event);
    },
    onSignedIn: () => {
      signedIn += 1;
    },
    read: () => flow,
  });
  return {
    cancelled,
    driver,
    finished,
    flow: () => flow,
    signedIn: () => signedIn,
    starts,
    statuses,
  };
};

const REDIRECT_START = {
  provider: "claude",
  state: "st-1",
  url: "https://example.com/authorize",
};

await test("a start abandoned while it is still starting is cancelled on the proxy once it answers", async () => {
  const run = setup();
  const starting = run.driver.start("claude");
  assert.equal(run.flow().phase, "starting");
  await run.driver.cancel();
  assert.equal(run.flow(), idle);
  run.starts[0]?.resolve(REDIRECT_START);
  await starting;
  assert.equal(run.flow(), idle);
  assert.deepEqual(run.cancelled, ["st-1"]);
});

await test("a second start drops the first one's late answer and cancels its session", async () => {
  const run = setup();
  const first = run.driver.start("claude");
  const second = run.driver.start("codex");
  run.starts[1]?.resolve({
    ...REDIRECT_START,
    provider: "codex",
    state: "st-2",
  });
  await second;
  run.starts[0]?.resolve(REDIRECT_START);
  await first;
  const now = run.flow();
  assert.equal(now.phase === "open" && now.state, "st-2");
  assert.deepEqual(run.cancelled, ["st-1"]);
});

await test("closing an open sign-in cancels it, and a redirect flow finishes with the pasted address", async () => {
  const run = setup();
  const starting = run.driver.start("claude");
  run.starts[0]?.resolve(REDIRECT_START);
  await starting;
  await run.driver.finish();
  assert.deepEqual(run.finished, [], "an empty address is not sent");
  const now = run.flow();
  assert.equal(now.phase === "open" && now.error, "Paste the address first.");
  await run.driver.cancel();
  assert.deepEqual(run.cancelled, ["st-1"]);
});

await test("a device flow waits on the status, and ok tells the page to re-read", async () => {
  const run = setup();
  const starting = run.driver.start("xai");
  run.starts[0]?.resolve({
    flow: "device",
    provider: "xai",
    state: "st-d",
    url: "https://example.com/device",
    userCode: "ABCD-1234",
  });
  await starting;
  const waiting = run.flow();
  assert.equal(waiting.phase, "waiting");
  assert.deepEqual(waiting.phase === "waiting" && waiting.device, {
    userCode: "ABCD-1234",
  });
  const checking = run.driver.check();
  const busy = run.flow();
  assert.equal(busy.phase === "waiting" && busy.busy, true);
  run.statuses[0]?.resolve({ status: "ok" });
  await checking;
  assert.equal(run.flow().phase, "done");
  assert.equal(run.signedIn(), 1);
  assert.deepEqual(run.cancelled, []);
});

await test("a status answer that arrives after the panel closed changes nothing", async () => {
  const run = setup();
  const starting = run.driver.start("xai");
  run.starts[0]?.resolve({
    flow: "device",
    provider: "xai",
    state: "st-d",
    url: "https://example.com/device",
  });
  await starting;
  const checking = run.driver.check();
  await run.driver.cancel();
  run.statuses[0]?.resolve({ status: "ok" });
  await checking;
  assert.equal(run.flow(), idle);
  assert.equal(run.signedIn(), 0);
  assert.deepEqual(run.cancelled, ["st-d"]);
});

await test("an open redirect flow notices when the proxy finished the sign-in on its own", async () => {
  const run = setup();
  const starting = run.driver.start("claude");
  run.starts[0]?.resolve(REDIRECT_START);
  await starting;
  const checking = run.driver.check();
  assert.equal(run.statuses.length, 1);
  run.statuses[0]?.resolve({ status: "ok" });
  await checking;
  assert.equal(run.flow().phase, "done");
  assert.equal(run.signedIn(), 1);
  assert.deepEqual(run.finished, []);
});

await test("a failed status read while open changes nothing the person sees", async () => {
  const run = setup();
  const starting = run.driver.start("claude");
  run.starts[0]?.resolve(REDIRECT_START);
  await starting;
  const checking = run.driver.check();
  run.statuses[0]?.reject(new Error("timed out"));
  await checking;
  const now = run.flow();
  assert.equal(now.phase, "open");
  assert.equal(now.phase === "open" && now.error, null);
});
