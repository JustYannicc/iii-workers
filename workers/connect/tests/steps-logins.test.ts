// Which login a sign-in a worker drives may touch, as connect holds it from its side of the
// contract: a live login is never replaced (a start for an account connect keeps as connected is
// refused before the worker is asked anything), connect asks the worker to sign out only the name
// a refused sign-in was for, and a sign-out the worker did not answer is not one: the name stays as
// an account needing the person, saying the sign-in may still be on, and Remove asks again. Also
// the guards around a step: the engine must list the steps once as their own worker's, connected
// now; an answer for another sign-in ends it; removing an account stops its sign-in in progress;
// a QR code too large to scan is never drawn; and a worker's words are drawn only when plain.
import assert from "node:assert/strict";

import { Effect, Exit, Option } from "effect";
import { call } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { reportAccount, stepsForget, stepsStep } from "../src/contracts.ts";
import type { StepShown } from "../src/contracts.ts";
import { sayingOf } from "../src/said.ts";
import { MOST_QR_BYTES } from "../src/step-shapes.ts";
import { accountKey, saidOf, stepAccounts } from "../src/steps-records.ts";
import type { StepService } from "../src/steps-records.ts";
import { plain } from "../src/steps-words.ts";
import { workerSteps } from "../src/worker-steps.ts";
import { expectEnded } from "./attempt-checks.ts";
import { IDENTITY, SERVICE, WORKER } from "./steps-stand-in.ts";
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

const step = async (
  steps: StepsWorld,
  input: Omit<typeof stepsStep.input.Type, "service">
): Promise<StepShown> => {
  const exit = await steps.run(call(stepsStep, { service: SERVICE, ...input }));
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value;
};

const forget = async (steps: StepsWorld, account: string) => {
  const exit = await steps.run(
    call(stepsForget, { account, service: SERVICE })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value;
};

const signInIdOf = (shown: StepShown): string => {
  assert.ok("sign_in_id" in shown, JSON.stringify(shown));
  return shown.sign_in_id;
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

/** Connects `main` as IDENTITY. */
const connected = async (steps: StepsWorld) => {
  steps.worker.confirmed = true;
  const done = await step(steps, { page: PAGE });
  assert.deepEqual(done, { account: "main", done: { name: IDENTITY.name } });
};

const CHAT: StepService = {
  id: SERVICE,
  kept: "on_machine",
  name: "Chat",
  worker: WORKER,
};

test("a sign-in for an account connected now is refused before its worker is asked anything", async () => {
  const steps = opened();
  await connected(steps);
  const asked = steps.worker.asked.length;
  const again = await step(steps, { account: "main", page: PAGE });
  assert.deepEqual(again, {
    refused: {
      why: `Chat is already connected as ${IDENTITY.name}. To link a different one, remove this one first.`,
    },
  });
  assert.equal(steps.worker.asked.length, asked);
  assert.deepEqual(steps.worker.cancelled, []);
  assert.deepEqual(steps.worker.forgetsAsked, []);
  const row = await rowNow(steps);
  assert.deepEqual(undated(row?.accounts), [
    {
      account: "main",
      display_name: IDENTITY.name,
      name: IDENTITY.name,
      status: "connected",
    },
  ]);
});

test("a refused sign-in is signed out only under its own name: connect never asks the worker to forget the other name", async () => {
  const steps = opened();
  await connected(steps);
  const second = await step(steps, { page: PAGE });
  assert.ok("refused" in second);
  assert.deepEqual(steps.worker.forgetsAsked, [`${SERVICE}/account-2`]);
  // Removing the first name asks for that name alone.
  assert.deepEqual(await forget(steps, "main"), { removed: true });
  assert.deepEqual(steps.worker.forgetsAsked, [
    `${SERVICE}/account-2`,
    `${SERVICE}/main`,
  ]);
});

test("the contract tells a worker which login forget ends and which login done replaces", () => {
  const { forget: forgets, step: steps } = workerSteps(WORKER);
  assert.match(
    forgets.description,
    /ends only that name's login, never one another name also keeps, and a worker never leaves a login that no name keeps/u
  );
  assert.match(
    forgets.description,
    /A sign-out that got no answer is not a sign-out/u
  );
  assert.match(steps.description, /A live login is never replaced/u);
});

test("the same person under a new name, whose sign-out the worker did not answer: the name stays, saying so, and Remove asks again", async () => {
  const steps = opened();
  await connected(steps);
  steps.worker.forgetDown = true;
  const second = await step(steps, { page: PAGE });
  assert.deepEqual(second, {
    refused: {
      why: "Chat signed in as someone already connected here under another account. Nothing was added, but Chat did not answer when asked to sign that out, so it may still be on. Remove it below.",
    },
  });
  const row = await rowNow(steps);
  assert.deepEqual(undated(row?.accounts), [
    {
      account: "main",
      display_name: IDENTITY.name,
      name: IDENTITY.name,
      status: "connected",
    },
    {
      account: "account-2",
      display_name: IDENTITY.name,
      name: IDENTITY.name,
      reason:
        "Chat did not answer, so this sign-in may still be on. Remove it.",
      reason_key: "steps.sign-out-unanswered",
      status: "needs_sign_in",
    },
  ]);
  // Remove asks the worker again; while it does not answer, the name stays.
  const still = await forget(steps, "account-2");
  assert.equal(still.removed, false);
  assert.deepEqual(await accountsNow(steps), ["main", "account-2"]);
  steps.worker.forgetDown = false;
  assert.deepEqual(await forget(steps, "account-2"), { removed: true });
  assert.deepEqual(await accountsNow(steps), ["main"]);
  assert.deepEqual(steps.worker.forgetsAsked, [
    `${SERVICE}/account-2`,
    `${SERVICE}/account-2`,
    `${SERVICE}/account-2`,
  ]);
  assert.deepEqual(steps.worker.forgotten, [`${SERVICE}/account-2`]);
});

test("another person on an account that needs a sign-in, whose sign-out the worker did not answer: the account keeps who it was, saying the sign-in may still be on", async () => {
  const steps = opened();
  await connected(steps);
  await needsSignIn(steps, "main");
  steps.worker.forgetDown = true;
  steps.worker.identity = { id: "chat:+41790000999", name: "+41 79 000 09 99" };
  const again = await step(steps, { account: "main", page: PAGE });
  const reason =
    "Chat signed in as someone other than this account, and did not answer when asked to sign that out, so it may still be on. Remove it, then sign it in again as the same person.";
  assert.deepEqual(again, { refused: { why: reason } });
  const row = await rowNow(steps);
  assert.deepEqual(undated(row?.accounts), [
    {
      account: "main",
      display_name: IDENTITY.name,
      name: IDENTITY.name,
      reason,
      reason_key: "steps.wrong-person-unanswered",
      status: "needs_sign_in",
    },
  ]);
  assert.deepEqual(steps.worker.forgetsAsked, [`${SERVICE}/main`]);
});

test("steps are asked only while the engine lists them once, as their own worker's, and that worker is connected", async () => {
  const steps = opened();
  const refusedAs = async (why: string) => {
    const asked = steps.worker.asked.length;
    const shown = await step(steps, { page: PAGE });
    assert.deepEqual(shown, { unavailable: { why } });
    assert.equal(steps.worker.asked.length, asked);
    // Never offered: left out, as a service whose worker does not run and that has no account.
    assert.equal(await rowNow(steps), undefined);
  };
  const notRunning =
    "Chat cannot sign in right now: it is not running here. Try again once it is.";
  // Listed as another worker's.
  steps.worker.listedBy = ["someone-else"];
  await refusedAs(notRunning);
  // Listed twice: its own and another's.
  steps.worker.listedBy = [WORKER, "someone-else"];
  await refusedAs(notRunning);
  // Listed as its own, while the engine has no such worker connected.
  steps.worker.listedBy = undefined;
  steps.worker.connected = false;
  await refusedAs(notRunning);
  // Listed once as its own, connected: asked.
  steps.worker.connected = undefined;
  const shown = await step(steps, { page: PAGE });
  assert.ok("show" in shown);
  const row = await rowNow(steps);
  assert.equal(row?.reach, "running");
});

test("an answer for another sign-in than the one held ends it, and both are stopped at the worker", async () => {
  const steps = opened();
  const id = signInIdOf(await step(steps, { page: PAGE }));
  steps.worker.answerAs = "si-not-this-one";
  const mixed = await step(steps, { page: PAGE, sign_in_id: id });
  assert.deepEqual(mixed, {
    ended: { why: "This sign-in has ended. Start again." },
  });
  assert.deepEqual(steps.worker.cancelled, [id, "si-not-this-one"]);
  steps.worker.answerAs = undefined;
  const gone = await step(steps, { page: PAGE, sign_in_id: id });
  assert.ok("ended" in gone);
});

test("removing an account stops its sign-in in progress at the worker", async () => {
  const steps = opened();
  await connected(steps);
  await needsSignIn(steps, "main");
  steps.worker.confirmed = false;
  const first = await step(steps, { account: "main", page: PAGE });
  assert.ok("sign_in_id" in first && first.attempt !== undefined);
  const id = first.sign_in_id;
  assert.deepEqual(await forget(steps, "main"), { removed: true });
  const ended = await steps.run(
    expectEnded(first.attempt, SERVICE, { key: "steps.removed" })
  );
  assert.ok(Exit.isSuccess(ended), String(ended));
  assert.deepEqual(steps.worker.cancelled, [id]);
  const next = await step(steps, { page: PAGE, sign_in_id: id });
  assert.ok("ended" in next);
  assert.deepEqual(await accountsNow(steps), []);
});

test("a QR code too large to scan is never drawn: the other way the step offers goes on, else the sign-in stops", async () => {
  const steps = opened();
  steps.worker.qr = "€".repeat(Math.floor(MOST_QR_BYTES / 3) + 1);
  const followed = await step(steps, { page: PAGE });
  assert.ok("ask" in followed, JSON.stringify(followed));
  assert.deepEqual(steps.worker.asked.at(-1), { input: { use: "code" } });
  // Without another way it stops, and the worker is told.
  steps.worker.offersInstead = false;
  const stopped = await step(steps, { page: PAGE, replace: true });
  assert.deepEqual(stopped, {
    refused: {
      why: "Chat showed a QR code this page cannot draw. Try again in a moment.",
    },
  });
  assert.equal(steps.worker.cancelled.length, 2);
  assert.equal(steps.everything().includes("€€€"), false);
  // One at the limit is drawn.
  steps.worker.qr = "a".repeat(MOST_QR_BYTES);
  const drawn = await step(steps, { page: PAGE });
  assert.ok("show" in drawn && drawn.show === "qr");
});

test("a name for who signed in that says how the sign-in is built is never shown: the account is kept without one", async () => {
  const steps = opened();
  steps.worker.confirmed = true;
  steps.worker.identity = {
    id: "chat:+41790000001",
    name: "@whatsapp_41790000001:bridge.example.ch",
  };
  const done = await step(steps, { page: PAGE });
  assert.deepEqual(done, { account: "main", done: {} });
  const row = await rowNow(steps);
  assert.deepEqual(undated(row?.accounts), [
    { account: "main", display_name: "Chat", name: "", status: "connected" },
  ]);
  const again = await step(steps, { account: "main", page: PAGE });
  assert.deepEqual(again, {
    refused: {
      why: "Chat is already connected. To link a different one, remove this one first.",
    },
  });
});

test("a connected account its network said it will end is signed in again as the same person, and has no end day after", async () => {
  const steps = opened();
  steps.worker.confirmed = true;
  assert.ok("done" in (await step(steps, { page: PAGE })));
  const key = accountKey(SERVICE, "main");
  const ending = async (at: string) => {
    const kept = await steps.run(
      stepAccounts.modify(key, (record) =>
        Option.some({ ...record, ends_at: at })
      )
    );
    assert.ok(Exit.isSuccess(kept), String(kept));
  };
  // A day that is over says nothing: the login is live and stays.
  await ending("2020-01-01T00:00:00.000Z");
  assert.ok("refused" in (await step(steps, { account: "main", page: PAGE })));
  await ending("2099-01-01T00:00:00.000Z");
  assert.deepEqual(await step(steps, { account: "main", page: PAGE }), {
    account: "main",
    done: { name: IDENTITY.name },
  });
  const after = await steps.run(stepAccounts.get(key));
  assert.ok(Exit.isSuccess(after) && Option.isSome(after.value));
  assert.equal(after.value.value.status, "connected");
  assert.equal(after.value.value.ends_at, undefined);
  assert.deepEqual(steps.worker.forgetsAsked, []);
});

test("an account kept because its sign-out went unanswered stays so when its worker reports the name working, and is no account of the person's", async () => {
  // Its worker's word that the name works says nothing of who it is: only Remove, or a sign-in
  // connect accepts, changes it.
  const reporter = stepsWorld({ caller: WORKER });
  onTestFinished(reporter.close);
  const held = {
    account: "main",
    connected_at: "2026-12-19T08:00:00.000Z",
    identity: IDENTITY,
    reason: sayingOf(saidOf("steps.wrong-person-unanswered", CHAT)),
    service: SERVICE,
    status: "needs_sign_in" as const,
  };
  const seeded = await reporter.run(
    stepAccounts.set(accountKey(SERVICE, "main"), held)
  );
  assert.ok(Exit.isSuccess(seeded), String(seeded));
  const reportedLeavesIt = async (ok: boolean) => {
    const reported = await reporter.run(
      call(reportAccount, {
        account: "main",
        kind: "sign_in_again",
        ok,
        service: SERVICE,
      })
    );
    assert.ok(Exit.isSuccess(reported), String(reported));
    assert.equal(reported.value.status, "needs_sign_in");
    const kept = await reporter.run(
      stepAccounts.get(accountKey(SERVICE, "main"))
    );
    assert.ok(Exit.isSuccess(kept) && Option.isSome(kept.value));
    assert.deepEqual(kept.value.value, held);
  };
  await reportedLeavesIt(true);
  await reportedLeavesIt(false);
  // A second name kept so does not stop the same person signing the first in again.
  const steps = opened();
  await connected(steps);
  steps.worker.forgetDown = true;
  await step(steps, { page: PAGE });
  steps.worker.forgetDown = false;
  await needsSignIn(steps, "main");
  const again = await step(steps, { account: "main", page: PAGE });
  assert.deepEqual(again, { account: "main", done: { name: IDENTITY.name } });
  assert.deepEqual(steps.worker.forgetsAsked, [`${SERVICE}/account-2`]);
});

test("a worker's words are plain unless they name an address or how the sign-in is built; its service's own name always passes", () => {
  const chat = CHAT;
  const signal: StepService = {
    id: "signal",
    kept: "on_machine",
    name: "Signal",
    worker: "signal",
  };
  const matrix: StepService = {
    id: "matrix",
    kept: "on_machine",
    name: "Matrix",
    worker: "matrix-bridge",
  };
  // A worker named for its service may say the service's name.
  assert.equal(plain("Open Signal on your phone and scan this.", signal), true);
  // Its worker's id, when it is not the service's name, is never drawn.
  assert.equal(plain("chat-bridge could not finish.", chat), false);
  // A network called Matrix may say matrix and homeserver; another may not.
  assert.equal(plain("Your Matrix homeserver refused it.", matrix), true);
  assert.equal(plain("The matrix homeserver refused it.", chat), false);
  assert.equal(plain("The bridge refused it.", matrix), false);
  // The service's own name inside a host name hides nothing.
  assert.equal(plain("Reach signal.app first.", signal), false);
  // Addresses of every kind are caught.
  for (const address of [
    "Reach localhost:29318 first.",
    "Reach [::1] first.",
    "Reach chat.example.ch first.",
    "Reach chat.example.co.uk first.",
    "Reach example.de first.",
    "Reach 192.0.2.10 first.",
    // A name and a port, joined here so the line names no machine itself.
    `Reach ${["relay", "8080"].join(":")} first.`,
    "See https://chat.example.com first.",
  ]) {
    assert.equal(plain(address, chat), false, address);
  }
  // Ordinary sentences pass.
  for (const words of [
    "Try again at 10:30.",
    "Scan the code with Chat, e.g. from Settings.",
    "Your number, with its country code.",
  ]) {
    assert.equal(plain(words, chat), true, words);
  }
});

test("a network that keeps one account starts no other while one is there: connected as whom, or that one is there", async () => {
  const steps = stepsWorld({ accounts: "one" });
  onTestFinished(steps.close);
  await connected(steps);
  const asked = steps.worker.asked.length;
  const second = await step(steps, { page: PAGE });
  assert.deepEqual(second, {
    refused: {
      why: `Chat is already connected as ${IDENTITY.name}. To link a different one, remove this one first.`,
    },
  });
  // By any other name too.
  const named = await step(steps, { account: "account-2", page: PAGE });
  assert.deepEqual(named, second);
  await needsSignIn(steps, "main");
  const whileDead = await step(steps, { page: PAGE });
  assert.deepEqual(whileDead, {
    refused: {
      why: "Chat takes one account on this machine for now. Sign in again or remove this account to link a different one.",
    },
  });
  assert.equal(steps.worker.asked.length, asked);
  assert.deepEqual(await accountsNow(steps), ["main"]);
  const row = await rowNow(steps);
  assert.equal(row?.accounts_kept, "one");
  assert.equal(row?.worker, WORKER);
  // The account itself is signed in again under its own name.
  const own = await step(steps, { account: "main", page: PAGE });
  assert.deepEqual(own, { account: "main", done: { name: IDENTITY.name } });
});

test("while its worker cannot be asked, an account that needs the person says when it can be signed in again; one kept for an unanswered sign-out keeps saying so", async () => {
  const steps = opened();
  await connected(steps);
  await needsSignIn(steps, "main");
  steps.worker.running = false;
  const notRunning = await rowNow(steps);
  assert.equal(notRunning?.reach, "not_running");
  assert.equal(
    notRunning?.accounts[0]?.reason,
    "Sign in again once Chat is running."
  );
  steps.worker.running = true;
  steps.worker.listsDown = true;
  const unknown = await rowNow(steps);
  assert.equal(unknown?.reach, "unknown");
  assert.equal(
    unknown?.accounts[0]?.reason,
    "Sign in again once Chat can be checked."
  );
  steps.worker.listsDown = false;
  const held = await steps.run(
    stepAccounts.modify(accountKey(SERVICE, "main"), (record) =>
      Option.some({
        ...record,
        reason: sayingOf(saidOf("steps.sign-out-unanswered", CHAT)),
      })
    )
  );
  assert.ok(Exit.isSuccess(held), String(held));
  steps.worker.running = false;
  const kept = await rowNow(steps);
  assert.equal(
    kept?.accounts[0]?.reason,
    "Chat did not answer, so this sign-in may still be on. Remove it."
  );
});

test("one connected account without a display name still explains how to switch", async () => {
  const steps = stepsWorld({ accounts: "one" });
  onTestFinished(steps.close);
  steps.worker.identity = {
    ...IDENTITY,
    name: "@whatsapp_41790000001:bridge.example.ch",
  };
  steps.worker.confirmed = true;
  await step(steps, { page: PAGE });
  assert.deepEqual(await step(steps, { page: PAGE }), {
    refused: {
      why: "Chat takes one account on this machine for now, and one is connected. To link a different one, remove this one first.",
    },
  });
});
