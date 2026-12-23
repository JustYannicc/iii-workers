// One account per person, as connect keeps everywhere (personConflict): a sign-in a worker drove
// that ends as someone already kept under another name, or as another person under an account's
// name, is refused, and the session the worker now holds for it is signed out there, so none
// outlives its account. And the words a worker labels its fields and its other way with are drawn
// only when they say nothing of how the sign-in is built.
import assert from "node:assert/strict";

import { Effect, Exit, Option } from "effect";
import { call } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { stepsStep } from "../src/contracts.ts";
import type { StepShown } from "../src/contracts.ts";
import { accountKey, stepAccounts } from "../src/steps-records.ts";
import { IDENTITY, SERVICE } from "./steps-stand-in.ts";
import {
  accountsNow,
  PAGE,
  rowNow,
  stepsWorld,
  undated,
} from "./steps-world.ts";
import type { StepsWorld } from "./steps-world.ts";

const opened = () => {
  const steps = stepsWorld();
  onTestFinished(steps.close);
  return steps;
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

const step = async (
  steps: StepsWorld,
  input: Omit<typeof stepsStep.input.Type, "service">
): Promise<StepShown> => {
  const exit = await steps.run(call(stepsStep, { service: SERVICE, ...input }));
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value;
};

test("the same person signed in again under a new name is refused as already connected, and that session is signed out at the worker", async () => {
  const steps = opened();
  steps.worker.confirmed = true;
  const first = await step(steps, { page: PAGE });
  assert.deepEqual(first, { account: "main", done: { name: IDENTITY.name } });
  const second = await step(steps, { page: PAGE });
  assert.deepEqual(second, {
    refused: {
      why: "Chat signed in as someone already connected here under another account. Nothing was added, and that sign-in was signed out again.",
    },
  });
  // The first account stays as it was; the second name's session went at the worker.
  assert.deepEqual(await accountsNow(steps), ["main"]);
  assert.deepEqual(steps.worker.forgotten, [`${SERVICE}/account-2`]);
});

test("another person signed in on an account that needs a sign-in is refused; the account keeps who it was and why, and that session is signed out", async () => {
  const steps = opened();
  steps.worker.confirmed = true;
  await step(steps, { page: PAGE });
  await needsSignIn(steps, "main");
  steps.worker.identity = { id: "chat:+41790000999", name: "+41 79 000 09 99" };
  const again = await step(steps, { account: "main", page: PAGE });
  const reason =
    "Chat signed in as someone other than this account. Sign it in again as the same person.";
  assert.deepEqual(again, { refused: { why: reason } });
  const row = await rowNow(steps);
  assert.deepEqual(undated(row?.accounts), [
    {
      account: "main",
      display_name: IDENTITY.name,
      name: IDENTITY.name,
      reason,
      reason_key: "steps.wrong-person",
      status: "needs_sign_in",
    },
  ]);
  assert.deepEqual(steps.worker.forgotten, [`${SERVICE}/main`]);
  assert.equal(steps.everything().includes("+41790000999"), false);
});

test("a field's label and another way's label are drawn only in plain words; any other falls back to connect's", async () => {
  const steps = opened();
  steps.worker.words = {
    instead: "Use the bridge's pairing flow (user_input)",
    phone: "phone_number for the Matrix puppet",
  };
  const qr = await step(steps, { page: PAGE });
  assert.ok("show" in qr && qr.show === "qr");
  assert.deepEqual(qr.instead, {
    input: { use: "code" },
    label: "Sign in another way",
  });
  const phone = await step(steps, {
    input: { use: "code" },
    page: PAGE,
    sign_in_id: qr.sign_in_id,
  });
  assert.ok("ask" in phone);
  assert.deepEqual(phone.ask, [
    { kind: "phone", label: "Phone number", name: "phone" },
  ]);
  // Plain words pass as the worker wrote them.
  steps.worker.words = { instead: "Use a code instead", phone: "Your number" };
  const plain = await step(steps, { page: PAGE, replace: true });
  assert.ok("show" in plain && plain.instead?.label === "Use a code instead");
  const asked = await step(steps, {
    input: { use: "code" },
    page: PAGE,
    sign_in_id: plain.sign_in_id,
  });
  assert.ok("ask" in asked && asked.ask[0]?.label === "Your number");
});
