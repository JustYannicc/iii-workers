// The names of accounts a worker signs in: the name the person gives a new account before its first
// step is connect's name for it for good, which its worker keys its login by, and its title on the
// page; Rename later changes only that title, never the account, and never asks the worker; and a
// sign-in again, accepted or refused, keeps the name the person gave.
import assert from "node:assert/strict";

import { Effect, Exit, Option } from "effect";
import { call } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { stepsRename, stepsStep } from "../src/contracts.ts";
import type { StepShown } from "../src/contracts.ts";
import { accountKey, stepAccounts } from "../src/steps-records.ts";
import type { StepAccount } from "../src/steps-records.ts";
import { IDENTITY, SERVICE } from "./steps-stand-in.ts";
import { PAGE, rowNow, stepsWorld, undated } from "./steps-world.ts";
import type { StepsWorld } from "./steps-world.ts";

const opened = () => {
  const steps = stepsWorld();
  onTestFinished(steps.close);
  steps.worker.confirmed = true;
  return steps;
};

const step = async (
  steps: StepsWorld,
  input: Omit<typeof stepsStep.input.Type, "service">
): Promise<StepShown> => {
  const exit = await steps.run(call(stepsStep, { service: SERVICE, ...input }));
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value;
};

const rename = async (steps: StepsWorld, account: string, title: string) =>
  await steps.run(call(stepsRename, { account, service: SERVICE, title }));

const recordOf = async (steps: StepsWorld, account: string) => {
  const exit = await steps.run(stepAccounts.get(accountKey(SERVICE, account)));
  assert.ok(Exit.isSuccess(exit), String(exit));
  return Option.getOrUndefined(exit.value);
};

/** The account's login went: its worker said so, and connect keeps it as needing a sign-in. */
const needsSignIn = async (steps: StepsWorld, account: string) => {
  const exit = await steps.run(
    stepAccounts
      .modify(accountKey(SERVICE, account), (record) =>
        Option.some({ ...record, status: "needs_sign_in" as const })
      )
      .pipe(Effect.asVoid)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
};

/** Everything connect asked of the worker so far. */
const askedOfWorker = (steps: StepsWorld) =>
  JSON.stringify([
    steps.worker.asked,
    steps.worker.cancelled,
    steps.worker.forgotten,
    steps.worker.forgetsAsked,
  ]);

test("a name given at the start is the account's for good, and its title on the page", async () => {
  const steps = opened();
  const done = await step(steps, { account: "work", page: PAGE });
  assert.deepEqual(done, { account: "work", done: { name: IDENTITY.name } });
  const row = await rowNow(steps);
  assert.deepEqual(undated(row?.accounts), [
    {
      account: "work",
      display_name: "work",
      name: IDENTITY.name,
      status: "connected",
      title: "work",
    },
  ]);
  const kept = await recordOf(steps, "work");
  assert.equal(kept?.named, true);
});

test("an account started without a name has no title until the person names it", async () => {
  const steps = opened();
  await step(steps, { page: PAGE });
  const row = await rowNow(steps);
  assert.deepEqual(undated(row?.accounts), [
    {
      account: "main",
      display_name: IDENTITY.name,
      name: IDENTITY.name,
      status: "connected",
    },
  ]);
  const kept = await recordOf(steps, "main");
  assert.equal(kept?.named, undefined);
});

test("Rename changes only the title: the account stays as it is, and its worker is never asked, even while it is away", async () => {
  const steps = opened();
  await step(steps, { account: "work", page: PAGE });
  const before = askedOfWorker(steps);
  steps.worker.down = true;
  steps.worker.running = false;
  const out = await rename(steps, "work", "Work phone");
  assert.ok(Exit.isSuccess(out), String(out));
  assert.deepEqual(out.value, { renamed: true });
  assert.equal(askedOfWorker(steps), before);
  const kept = await recordOf(steps, "work");
  assert.equal(kept?.account, "work");
  assert.equal(kept?.title, "Work phone");
  assert.equal(kept?.named, true);
  assert.equal(kept?.status, "connected");
  const row = await rowNow(steps);
  assert.deepEqual(undated(row?.accounts), [
    {
      account: "work",
      display_name: "Work phone",
      name: IDENTITY.name,
      status: "connected",
      title: "Work phone",
    },
  ]);
});

test("Rename of an account connect does not keep answers renamed: false and keeps nothing", async () => {
  const steps = opened();
  const out = await rename(steps, "nobody", "Work phone");
  assert.ok(Exit.isSuccess(out), String(out));
  assert.deepEqual(out.value, { renamed: false });
  assert.equal(await recordOf(steps, "nobody"), undefined);
});

test("Rename refuses a title that is empty, padded, too long or holds a control character, and changes nothing", async () => {
  const steps = opened();
  await step(steps, { account: "work", page: PAGE });
  const refused = ["", " work", "work ", "w".repeat(65), "wo\u0007rk"];
  const outs = await Promise.all(
    refused.map(async (title) => await rename(steps, "work", title))
  );
  for (const [at, out] of outs.entries()) {
    assert.ok(Exit.isFailure(out), JSON.stringify(refused[at]));
  }
  const fits = await rename(steps, "work", "w".repeat(64));
  assert.ok(Exit.isSuccess(fits) && fits.value.renamed);
  const kept = await recordOf(steps, "work");
  assert.equal(kept?.title, "w".repeat(64));
  assert.equal(kept?.account, "work");
});

test("a sign-in again keeps the name the person gave", async () => {
  const steps = opened();
  await step(steps, { account: "work", page: PAGE });
  await rename(steps, "work", "Work phone");
  await needsSignIn(steps, "work");
  const again = await step(steps, { account: "work", page: PAGE });
  assert.ok("done" in again, JSON.stringify(again));
  const kept = await recordOf(steps, "work");
  assert.equal(kept?.status, "connected");
  assert.equal(kept?.title, "Work phone");
  assert.equal(kept?.named, true);
});

test("another person signed in on a named account is refused, and the account keeps its name", async () => {
  const steps = opened();
  await step(steps, { account: "work", page: PAGE });
  await rename(steps, "work", "Work phone");
  await needsSignIn(steps, "work");
  steps.worker.identity = { id: "chat:+41790000999", name: "+41 79 000 09 99" };
  const again = await step(steps, { account: "work", page: PAGE });
  assert.ok("refused" in again, JSON.stringify(again));
  const kept = await recordOf(steps, "work");
  assert.equal(kept?.title, "Work phone");
  assert.equal(kept?.named, true);
  assert.equal(kept?.identity.id, IDENTITY.id);
});

test("the same person under a named account whose sign-out went unanswered keeps that account's name", async () => {
  const steps = opened();
  const named: StepAccount = {
    account: "work",
    connected_at: "2026-12-01T09:00:00.000Z",
    identity: IDENTITY,
    named: true,
    service: SERVICE,
    status: "needs_sign_in",
    title: "Work phone",
  };
  const seeded = await steps.run(
    Effect.all([
      stepAccounts.set(accountKey(SERVICE, "main"), {
        account: "main",
        connected_at: "2026-12-01T09:00:00.000Z",
        identity: IDENTITY,
        service: SERVICE,
        status: "connected",
      }),
      stepAccounts.set(accountKey(SERVICE, "work"), named),
    ])
  );
  assert.ok(Exit.isSuccess(seeded), String(seeded));
  steps.worker.forgetDown = true;
  const again = await step(steps, { account: "work", page: PAGE });
  assert.ok("refused" in again, JSON.stringify(again));
  const kept = await recordOf(steps, "work");
  assert.equal(kept?.reason?.id, "steps.sign-out-unanswered");
  assert.equal(kept?.title, "Work phone");
  assert.equal(kept?.named, true);
});

test("a new account the same person signed in under a name is kept, its sign-out unanswered, under the name given", async () => {
  const steps = opened();
  await step(steps, { page: PAGE });
  steps.worker.forgetDown = true;
  const second = await step(steps, { account: "work", page: PAGE });
  assert.ok("refused" in second, JSON.stringify(second));
  const kept = await recordOf(steps, "work");
  assert.equal(kept?.named, true);
  assert.equal(kept?.title, undefined);
  const row = await rowNow(steps);
  assert.equal(
    row?.accounts.find((each) => each.account === "work")?.title,
    "work"
  );
});

test("another worker cannot rename an account through the page", async () => {
  const steps = stepsWorld({ caller: "gateway" });
  onTestFinished(steps.close);
  const result = await rename(steps, "work", "Other");
  assert.ok(Exit.isFailure(result));
  const [reason] = result.cause.reasons;
  assert.ok(reason?._tag === "Fail");
  assert.equal(reason.error._tag, "CallFailed");
});
