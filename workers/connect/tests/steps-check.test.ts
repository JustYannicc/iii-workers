// Check now on an account its own worker signed in: connect asks that worker, keeps what it answered
// and when, and leaves the account as it was when nobody answered.
import assert from "node:assert/strict";

import { Deferred, Effect, Exit, Option } from "effect";
import { call } from "iii-effect";
import { onTestFinished, test, vi } from "vitest";

import { stepsCheck, stepsStep } from "../src/contracts.ts";
import { accountKey, stepAccounts } from "../src/steps-records.ts";
import { SERVICE } from "./steps-stand-in.ts";
import { PAGE, rowNow, stepsWorld } from "./steps-world.ts";
import type { StepsWorld } from "./steps-world.ts";

/** One account signed in through its worker at 12:00. */
const signedIn = async () => {
  vi.useFakeTimers({
    now: Date.parse("2026-12-23T12:00:00Z"),
    toFake: ["Date"],
  });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const steps = stepsWorld();
  onTestFinished(steps.close);
  steps.worker.confirmed = true;
  const done = await steps.run(
    call(stepsStep, { page: PAGE, service: SERVICE })
  );
  assert.ok(Exit.isSuccess(done), String(done));
  return steps;
};

const checkAt = async (steps: StepsWorld, time: string) => {
  vi.setSystemTime(Date.parse(time));
  const exit = await steps.run(
    call(stepsCheck, { account: "main", service: SERVICE })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const row = await rowNow(steps);
  const [account] = row?.accounts ?? [];
  assert.ok(account);
  return {
    account,
    checked: exit.value.checked,
    reread: steps.rereads(),
    told: steps.world.events.length,
  };
};

test("a check its worker answers with yes only makes the time newer: nobody is told of it", async () => {
  const steps = await signedIn();
  const told = steps.world.events.length;
  const after = await checkAt(steps, "2026-12-23T13:00:00Z");
  assert.equal(after.checked, true);
  assert.equal(after.account.status, "connected");
  assert.equal(after.account.checked_at, "2026-12-23T13:00:00.000Z");
  assert.equal(after.told, told);
  // An open page still reads the new time, or it would soon call a healthy account unchecked.
  assert.equal(after.reread, 1);
});

test("an account its network signed out needs a new sign-in, and is told once", async () => {
  const steps = await signedIn();
  const told = steps.world.events.length;
  steps.worker.loggedOut.add("main");
  const after = await checkAt(steps, "2026-12-23T13:00:00Z");
  assert.equal(after.account.status, "needs_sign_in");
  assert.equal(
    after.account.reason,
    "Chat signed this account out. Sign in again."
  );
  assert.equal(after.told, told + 1);
});

test("a worker that says again that an account needs a sign-in only makes the time newer: nobody is told twice", async () => {
  const steps = await signedIn();
  steps.worker.loggedOut.add("main");
  const first = await checkAt(steps, "2026-12-23T13:00:00Z");
  const again = await checkAt(steps, "2026-12-23T14:00:00Z");
  assert.equal(again.told, first.told);
  assert.equal(again.account.status, "needs_sign_in");
  assert.equal(again.account.reason, first.account.reason);
  assert.equal(again.account.checked_at, "2026-12-23T14:00:00.000Z");
  // Working again is a change, and so is needing a sign-in after that.
  steps.worker.loggedOut.delete("main");
  const back = await checkAt(steps, "2026-12-23T15:00:00Z");
  assert.equal(back.told, first.told + 1);
  steps.worker.loggedOut.add("main");
  const gone = await checkAt(steps, "2026-12-23T16:00:00Z");
  assert.equal(gone.told, first.told + 2);
});

test("a check keeps the day a worker's report said its account ends, until it needs a sign-in", async () => {
  const steps = await signedIn();
  const day = "2026-12-25T08:00:00.000Z";
  const ends = async () => {
    const key = accountKey(SERVICE, "main");
    const found = await steps.run(stepAccounts.get(key));
    assert.ok(Exit.isSuccess(found) && Option.isSome(found.value));
    return found.value.value.ends_at;
  };
  const warned = await steps.run(
    stepAccounts.modify(accountKey(SERVICE, "main"), (record) =>
      Option.some({ ...record, ends_at: day })
    )
  );
  assert.ok(Exit.isSuccess(warned));
  await checkAt(steps, "2026-12-23T13:00:00Z");
  assert.equal(await ends(), day);
  steps.worker.loggedOut.add("main");
  await checkAt(steps, "2026-12-23T14:00:00Z");
  assert.equal(await ends(), undefined);
});

test("a worker that does not answer changes nothing: still connected, as of the last answer", async () => {
  const steps = await signedIn();
  steps.worker.down = true;
  const after = await checkAt(steps, "2026-12-23T13:00:00Z");
  assert.equal(after.checked, false);
  assert.equal(after.reread, 0);
  assert.equal(after.account.status, "connected");
  assert.equal(after.account.checked_at, "2026-12-23T12:00:00.000Z");
});

test("an answer about the sign-in before says nothing of the one made while it was on its way", async () => {
  const steps = await signedIn();
  const decided = Deferred.makeUnsafe<boolean>();
  const go = Deferred.makeUnsafe<boolean>();
  steps.worker.checkHeld = { decided, go };
  steps.worker.loggedOut.add("main");
  const slow = checkAt(steps, "2026-12-23T13:00:00Z");
  assert.equal(await Effect.runPromise(Deferred.await(decided)), false);
  vi.setSystemTime(Date.parse("2026-12-23T13:01:00Z"));
  await steps.run(
    stepAccounts.modify(accountKey(SERVICE, "main"), (stored) =>
      Option.some({
        ...stored,
        checked_at: "2026-12-23T13:01:00.000Z",
        connected_at: "2026-12-23T13:01:00.000Z",
      })
    )
  );
  Effect.runSync(Deferred.succeed(go, true));
  const after = await slow;
  assert.equal(after.checked, false);
  assert.equal(after.account.status, "connected");
  assert.equal(after.account.checked_at, "2026-12-23T13:01:00.000Z");
});

test("Check now always asks the worker, also right after an answer the page's lists still share", async () => {
  const steps = await signedIn();
  await rowNow(steps);
  const first = await checkAt(steps, "2026-12-23T13:00:00Z");
  steps.worker.loggedOut.add("main");
  const second = await checkAt(steps, "2026-12-23T13:00:00.500Z");
  assert.deepEqual(steps.worker.checks, ["main", "main"]);
  assert.equal(first.account.status, "connected");
  assert.equal(second.account.status, "needs_sign_in");
});
