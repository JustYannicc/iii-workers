// The sign-in of the person's own browser at a service whose own worker signs it in: its cookies
// reach that worker alone, and connect keeps the account only after the person's yes.
import assert from "node:assert/strict";

import { Exit } from "effect";
import { call } from "iii-effect";
import { onTestFinished, test } from "vitest";

import {
  stepsBring,
  stepsConfirm,
  stepsDropBrought,
  stepsStep,
} from "../src/contracts.ts";
import { IDENTITY, SERVICE } from "./steps-stand-in.ts";
import { accountsNow, PAGE, rowNow, stepsWorld } from "./steps-world.ts";
import type { StepsWorld } from "./steps-world.ts";

/** Made up, and searched for in everything connect answers. */
const VALUE = "marked-session-value";
const HOST = "chat.example.com";
const cookie = (domain: string, name: string, alone = true) => ({
  domain,
  host_only: alone,
  name,
  value: VALUE,
});
const COOKIES = [
  cookie(HOST, "sid"),
  cookie("example.com", "shared", false),
  cookie("example.com", "parent alone"),
  cookie("com", "suffix", false),
  cookie("bank.example.org", "elsewhere"),
];

const opened = () => {
  const steps = stepsWorld();
  steps.worker.availability = "yes";
  steps.worker.brings = [HOST];
  onTestFinished(steps.close);
  return steps;
};

const bring = async (steps: StepsWorld, cookies = COOKIES) => {
  const exit = await steps.run(
    call(stepsBring, { secret_cookies: cookies, service: SERVICE })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value;
};

const start = async (steps: StepsWorld) => {
  const exit = await steps.run(
    call(stepsStep, { page: PAGE, service: SERVICE })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value;
};

const answer = async (
  steps: StepsWorld,
  yes: boolean,
  signIn = "brought-1"
) => {
  const exit = await steps.run(
    call(stepsConfirm, {
      account: "main",
      service: SERVICE,
      sign_in: signIn,
      yes,
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value;
};

/** What the row says of the sign-ins of the person's own browser. */
const ownOf = async (steps: StepsWorld) => {
  const row = await rowNow(steps);
  return { hosts: row?.own_hosts, waits: row?.unconfirmed };
};

test("only the service's own cookies reach its worker, and the account is connected only by the person's yes", async () => {
  const steps = opened();
  assert.deepEqual(await ownOf(steps), { hosts: [HOST], waits: undefined });
  assert.deepEqual(await bring(steps), { brought: true, mark: "mark-1" });
  assert.deepEqual(steps.worker.brought, [
    [
      { name: "sid", value: VALUE },
      { name: "shared", value: VALUE },
    ],
  ]);
  const asked = await start(steps);
  assert.deepEqual(asked, { account: "main", whose: { name: IDENTITY.name } });
  assert.deepEqual(await accountsNow(steps), [], "nobody has it yet");
  // As after a reload: the row says it for as long as there is no answer.
  const row = await rowNow(steps);
  assert.deepEqual(row?.unconfirmed, [
    { account: "main", name: IDENTITY.name, sign_in: "brought-1" },
  ]);
  assert.ok(!JSON.stringify([asked, row]).includes(VALUE));
  assert.deepEqual(await answer(steps, true), {
    account: "main",
    done: { name: IDENTITY.name },
  });
  assert.deepEqual(await accountsNow(steps), ["main"]);
  assert.deepEqual(await ownOf(steps), { hosts: [HOST], waits: undefined });
});

test("a no connects nothing and is told to the worker", async () => {
  const steps = opened();
  await bring(steps);
  await start(steps);
  assert.deepEqual(await answer(steps, false), { over: true });
  assert.deepEqual(steps.worker.answers, ["main: no"]);
  assert.deepEqual(await accountsNow(steps), []);
  assert.deepEqual(await ownOf(steps), { hosts: [HOST], waits: undefined });
});

for (const yes of [true, false]) {
  test(`a ${yes ? "yes" : "no"} from a page that shows an older one is to nobody`, async () => {
    const steps = opened();
    await bring(steps);
    await start(steps);
    assert.deepEqual(await answer(steps, yes, "brought-0"), { over: true });
    assert.deepEqual(await accountsNow(steps), [], "it connects nothing");
    const { waits } = await ownOf(steps);
    assert.equal(waits?.[0]?.sign_in, "brought-1", "the newer one still asks");
  });
}

test("one the person left before it was used is dropped at its worker by its mark", async () => {
  const steps = opened();
  const brought = await bring(steps);
  assert.ok("mark" in brought && brought.mark !== undefined);
  const exit = await steps.run(
    call(stepsDropBrought, { mark: brought.mark, service: SERVICE })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, { dropped: true });
  assert.deepEqual(steps.worker.dropped, ["mark-1"]);
});

test("an answer the worker did not take decides nothing: the question stays", async () => {
  const steps = opened();
  await bring(steps);
  await start(steps);
  steps.worker.down = true;
  assert.ok("unavailable" in (await answer(steps, true)));
  steps.worker.down = false;
  assert.deepEqual(await accountsNow(steps), []);
  assert.deepEqual(await ownOf(steps), {
    hosts: [HOST],
    waits: [{ account: "main", name: IDENTITY.name, sign_in: "brought-1" }],
  });
});

test("a service that takes no such sign-in is given none", async () => {
  const steps = opened();
  delete steps.worker.brings;
  assert.ok("unavailable" in (await bring(steps)));
  assert.deepEqual(steps.worker.brought, []);
});
