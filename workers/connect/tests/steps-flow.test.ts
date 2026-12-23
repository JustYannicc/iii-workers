// A sign-in a worker drives, as connect's page drives it (connect::steps::*): what a step shows
// reaches the page that asked and nothing else, a second page gets a refusal and never a copy, the
// account is named by who signed in, and a step that was not answered is never shown as connected
// or as gone.
import assert from "node:assert/strict";

import { Deferred, Effect, Exit } from "effect";
import { call, waitFor } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { stepsCancel, stepsStep } from "../src/contracts.ts";
import type { StepShown } from "../src/contracts.ts";
import { expectEnded, expectWaiting } from "./attempt-checks.ts";
import {
  CODE,
  IDENTITY,
  OWN_WORDS,
  PASSWORD,
  QR,
  SERVICE,
} from "./steps-stand-in.ts";
import {
  accountsNow,
  OTHER_PAGE,
  PAGE,
  rowNow,
  stepsWorld,
  undated,
} from "./steps-world.ts";
import type { StepsWorld } from "./steps-world.ts";

const opened = (given?: Parameters<typeof stepsWorld>[0]) => {
  const steps = stepsWorld(given);
  onTestFinished(steps.close);
  return steps;
};

/** One step, as a page asks for it; it must answer. */
const step = async (
  steps: StepsWorld,
  input: Omit<typeof stepsStep.input.Type, "service">
): Promise<StepShown> => {
  const exit = await steps.run(call(stepsStep, { service: SERVICE, ...input }));
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value;
};

const signInIdOf = (shown: StepShown): string => {
  assert.ok("sign_in_id" in shown, JSON.stringify(shown));
  return shown.sign_in_id;
};

test("a QR code reaches the page that asked and nothing else; done keeps the account, named by who signed in", async () => {
  const steps = opened();
  const first = await step(steps, { page: PAGE });
  assert.ok("show" in first && first.show === "qr");
  assert.equal(first.data, QR);
  assert.equal(first.account, "main");
  assert.deepEqual(first.instead, {
    input: { use: "code" },
    label: "Use a code instead",
  });
  const id = signInIdOf(first);
  const again = await step(steps, { page: PAGE, sign_in_id: id });
  assert.ok("show" in again && again.show === "qr");
  assert.deepEqual(await accountsNow(steps), []);
  steps.worker.confirmed = true;
  const done = await step(steps, { page: PAGE, sign_in_id: id });
  assert.deepEqual(done, { account: "main", done: { name: IDENTITY.name } });
  const row = await rowNow(steps);
  assert.deepEqual(undated(row?.accounts), [
    {
      account: "main",
      display_name: IDENTITY.name,
      name: IDENTITY.name,
      status: "connected",
    },
  ]);
  assert.equal(row?.reach, "running");
  // Kept: the identity, and nothing the step showed.
  const everything = steps.everything();
  assert.equal(everything.includes(QR), false);
  assert.ok(everything.includes(IDENTITY.id));
  // The sign-in is over: the same id goes nowhere.
  const gone = await step(steps, { page: PAGE, sign_in_id: id });
  assert.ok("ended" in gone);
});

test("a code typed instead, then a password: neither is kept, logged or raised, and a code's link is never drawn", async () => {
  const steps = opened();
  const id = signInIdOf(await step(steps, { page: PAGE }));
  const phone = await step(steps, {
    input: { use: "code" },
    page: PAGE,
    sign_in_id: id,
  });
  assert.ok("ask" in phone);
  assert.deepEqual(phone.ask, [
    { kind: "phone", label: "Phone number", name: "phone" },
  ]);
  const code = await step(steps, {
    input: { phone: "+41795550199" },
    page: PAGE,
    sign_in_id: id,
  });
  assert.ok("show" in code && code.show === "code");
  assert.equal(code.code, CODE);
  assert.equal("link" in code, false);
  steps.worker.confirmed = true;
  const password = await step(steps, { page: PAGE, sign_in_id: id });
  assert.ok("ask" in password && password.ask[0]?.kind === "password");
  const done = await step(steps, {
    input: { password: PASSWORD },
    page: PAGE,
    sign_in_id: id,
  });
  assert.ok("done" in done);
  const everything = steps.everything();
  for (const secret of [CODE, PASSWORD, QR, "+41795550199"]) {
    assert.equal(everything.includes(secret), false, secret);
  }
});

test("a second page gets a refusal, not a copy; starting there stops the first, whose next step ends", async () => {
  const steps = opened();
  const first = signInIdOf(await step(steps, { page: PAGE }));
  const second = await step(steps, { page: OTHER_PAGE });
  assert.deepEqual(Object.keys(second), ["elsewhere"]);
  assert.equal(JSON.stringify(second).includes(QR), false);
  // A reload is a page of its own: it starts again here, and the first sign-in stops.
  const taken = await step(steps, { page: OTHER_PAGE, replace: true });
  assert.ok("show" in taken && taken.show === "qr");
  assert.notEqual(taken.sign_in_id, first);
  assert.deepEqual(steps.worker.cancelled, [first]);
  const late = await step(steps, { page: PAGE, sign_in_id: first });
  assert.ok("ended" in late);
  // The first page cannot move the second's sign-in on, even with its id.
  const borrowed = await step(steps, {
    page: PAGE,
    sign_in_id: taken.sign_in_id,
  });
  assert.ok("ended" in borrowed);
});

test("cancel stops the sign-in at its worker once, and is a no-op after, or from another page", async () => {
  const steps = opened();
  const id = signInIdOf(await step(steps, { page: PAGE }));
  const cancel = async (page: string) =>
    await steps.run(
      call(stepsCancel, { page, service: SERVICE, sign_in_id: id })
    );
  const other = await cancel(OTHER_PAGE);
  assert.ok(Exit.isSuccess(other) && !other.value.cancelled);
  const once = await cancel(PAGE);
  assert.ok(Exit.isSuccess(once) && once.value.cancelled);
  const twice = await cancel(PAGE);
  assert.ok(Exit.isSuccess(twice) && !twice.value.cancelled);
  assert.deepEqual(steps.worker.cancelled, [id]);
  const gone = await step(steps, { page: PAGE, sign_in_id: id });
  assert.ok("ended" in gone);
});

test("a worker that does not answer is never shown as connected or as gone; the sign-in goes on once it does", async () => {
  const steps = opened();
  steps.worker.down = true;
  const notStarted = await step(steps, { page: PAGE });
  assert.ok("unavailable" in notStarted);
  assert.equal(
    notStarted.unavailable.why,
    "Chat did not answer, so nothing changed. Try again."
  );
  steps.worker.down = false;
  const id = signInIdOf(await step(steps, { page: PAGE }));
  steps.worker.down = true;
  const away = await step(steps, { page: PAGE, sign_in_id: id });
  assert.ok("unavailable" in away);
  assert.deepEqual(await accountsNow(steps), []);
  steps.worker.down = false;
  const back = await step(steps, { page: PAGE, sign_in_id: id });
  assert.ok("show" in back && back.sign_in_id === id);
  // The worker's own words, and the code they named, reached nothing.
  const everything = `${steps.everything()}${JSON.stringify([notStarted, away])}`;
  assert.equal(everything.includes(OWN_WORDS), false);
});

test("a worker that restarts mid-step ends the sign-in, and the row can start again", async () => {
  const steps = opened();
  const id = signInIdOf(await step(steps, { page: PAGE }));
  steps.worker.restart();
  const ended = await step(steps, { page: PAGE, sign_in_id: id });
  assert.deepEqual(ended, {
    refused: { why: "This sign-in ended; start again." },
  });
  assert.deepEqual(await accountsNow(steps), []);
  const again = await step(steps, { page: PAGE });
  assert.ok("show" in again);
});

test("connect restarting mid-step forgets the sign-in: the page is told to start again, and can", async () => {
  const steps = opened();
  const id = signInIdOf(await step(steps, { page: PAGE }));
  await steps.restart();
  const ended = await step(steps, { page: PAGE, sign_in_id: id });
  assert.deepEqual(ended, {
    ended: { why: "This sign-in has ended. Start again." },
  });
  const again = await step(steps, { page: PAGE });
  assert.ok("show" in again);
});

test("the engine losing the worker mid-step says it is not running; the sign-in goes on once it is back", async () => {
  const steps = opened();
  const id = signInIdOf(await step(steps, { page: PAGE }));
  steps.worker.running = false;
  const away = await step(steps, { page: PAGE, sign_in_id: id });
  assert.deepEqual(away, {
    unavailable: {
      why: "Chat cannot sign in right now: it is not running here. Try again once it is.",
    },
  });
  // Its sign-in is still held, so the row stays, offering nothing new until the worker is back.
  const row = await rowNow(steps);
  assert.equal(row?.reach, "not_running");
  steps.worker.running = true;
  const back = await step(steps, { page: PAGE, sign_in_id: id });
  assert.ok("show" in back);
});

test("a refusal that names how the sign-in is built, or where, is said in connect's words", async () => {
  const steps = opened();
  steps.worker.refuseWith = "The bridge at https://hub.example.com refused it";
  assert.deepEqual(await step(steps, { page: PAGE }), {
    refused: { why: "Chat did not finish the sign-in. Start again." },
  });
  steps.worker.refuseWith = "chat-bridge gave up";
  assert.deepEqual(await step(steps, { page: PAGE }), {
    refused: { why: "Chat did not finish the sign-in. Start again." },
  });
  steps.worker.refuseWith = "The code was wrong three times.";
  assert.deepEqual(await step(steps, { page: PAGE }), {
    refused: { why: "The code was wrong three times." },
  });
});

test("a browser step names a tab iii's browser has open; a tab it does not have ends the sign-in", async () => {
  const steps = opened({});
  steps.worker.mode = "browser";
  const shown = await step(steps, { page: PAGE });
  assert.deepEqual(shown, {
    attempt: "attempt" in shown ? shown.attempt : undefined,
    account: "main",
    browser: { tab: "tab-sign-in" },
    sign_in_id: signInIdOf(shown),
  });
  steps.worker.tabs.clear();
  const gone = await step(steps, {
    page: PAGE,
    sign_in_id: signInIdOf(shown),
  });
  assert.deepEqual(gone, {
    ended: {
      why: "The sign-in page did not open in iii's browser. Start again.",
    },
  });
  assert.deepEqual(steps.worker.cancelled, [signInIdOf(shown)]);
});

test("an unknown service is refused before anything is asked", async () => {
  const steps = opened();
  const exit = await steps.run(
    call(stepsStep, { page: PAGE, service: "nothing-here" })
  );
  assert.ok(Exit.isFailure(exit));
  assert.match(String(exit.cause), /UnknownService/u);
  assert.deepEqual(steps.worker.asked, []);
});

test("a sign-in stopped while its first step is still on its way is stopped at the worker when that step answers", async () => {
  const steps = opened();
  const gate = Effect.runSync(Deferred.make<boolean>());
  steps.worker.firstStepWaits = gate;
  const first = steps.run(call(stepsStep, { page: PAGE, service: SERVICE }));
  await Effect.runPromise(
    waitFor(
      "the worker asked for its first step",
      () => steps.worker.asked.length === 1
    )
  );
  // Cancel before the worker said anything: no id yet, this page's sign-in all the same.
  const cancelled = await steps.run(
    call(stepsCancel, { page: PAGE, service: SERVICE })
  );
  assert.ok(Exit.isSuccess(cancelled) && cancelled.value.cancelled);
  await Effect.runPromise(Deferred.succeed(gate, true));
  const late = await first;
  assert.ok(Exit.isSuccess(late));
  assert.ok("ended" in late.value, JSON.stringify(late.value));
  // What the worker started for it was stopped, not left running.
  assert.equal(steps.worker.cancelled.length, 1);
  assert.equal(steps.worker.signIns.size, 0);
});

test("when the engine cannot say whether the worker runs, the row stays and nothing is decided", async () => {
  const steps = opened();
  steps.worker.listsDown = true;
  const row = await rowNow(steps);
  assert.deepEqual(row && { id: row.id, reach: row.reach }, {
    id: SERVICE,
    reach: "unknown",
  });
  const shown = await step(steps, { page: PAGE });
  assert.deepEqual(shown, {
    unavailable: { why: "Chat did not answer, so nothing changed. Try again." },
  });
});

test("an answer overtaken by a later step moves nothing: another way picked while the last step waited goes on", async () => {
  const steps = opened();
  const id = signInIdOf(await step(steps, { page: PAGE }));
  const gate = Effect.runSync(Deferred.make<boolean>());
  steps.worker.pollWaits = gate;
  const waiting = steps.run(
    call(stepsStep, { page: PAGE, service: SERVICE, sign_in_id: id })
  );
  await Effect.runPromise(
    waitFor(
      "the poll reached the worker",
      () => steps.worker.asked.length === 2
    )
  );
  const asked = await step(steps, {
    input: { use: "code" },
    page: PAGE,
    sign_in_id: id,
  });
  assert.ok("ask" in asked, JSON.stringify(asked));
  // The worker ends the waiting step its own way; connect takes nothing from it.
  steps.worker.refuseWith = "This sign-in ended; start again.";
  await Effect.runPromise(Deferred.succeed(gate, true));
  const stale = await waiting;
  assert.ok(Exit.isSuccess(stale) && "ended" in stale.value);
  steps.worker.refuseWith = undefined;
  steps.worker.pollWaits = undefined;
  const code = await step(steps, {
    input: { phone: "+41795550199" },
    page: PAGE,
    sign_in_id: id,
  });
  assert.ok("show" in code && code.show === "code", JSON.stringify(code));
});

for (const stopped of [true, false]) {
  test(`the page sees a worker's sign-in ${stopped ? "refused" : "complete"} without the worker's words`, async () => {
    const steps = opened();
    const first = await step(steps, { page: PAGE });
    assert.ok("sign_in_id" in first && first.attempt !== undefined);
    const { attempt } = first;
    assert.notEqual(attempt, first.sign_in_id);
    const before = await steps.run(expectWaiting(attempt, SERVICE));
    assert.ok(Exit.isSuccess(before), String(before));
    if (stopped) {
      steps.worker.restart();
    } else {
      steps.worker.confirmed = true;
    }
    await step(steps, { page: PAGE, sign_in_id: first.sign_in_id });
    const after = await steps.run(
      expectEnded(
        attempt,
        SERVICE,
        stopped ? { key: "steps.refused" } : { account: "main" }
      )
    );
    assert.ok(Exit.isSuccess(after), String(after));
    if (after.value.state === "failed") {
      assert.ok(after.value.reason.text.includes("did not finish"));
    }
  });
}
