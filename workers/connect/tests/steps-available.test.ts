// Whether a sign-in a worker drives can start on this machine now: connect asks the running
// worker each time the page reads the list, and a row its worker says no to offers no start and
// says why, in the worker's own words when they are plain, else in connect's. A worker that serves
// no answer, or fails, leaves the row as it always was.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { stepsCancel, stepsStep } from "../src/contracts.ts";
import { removalSays } from "../ui/src/steps.ts";
import { NAME, OWN_WORDS, SERVICE } from "./steps-stand-in.ts";
import { PAGE, rowNow, stepsWorld } from "./steps-world.ts";

const opened = () => {
  const steps = stepsWorld();
  onTestFinished(steps.close);
  return steps;
};

test("a worker that serves no answer, or says yes, leaves its row startable", async () => {
  const steps = opened();
  const unasked = await rowNow(steps);
  assert.equal(unasked?.unavailable, undefined);
  steps.worker.availability = "yes";
  const yes = await rowNow(steps);
  assert.equal(yes?.unavailable, undefined);
});

test("a worker's plain no is said on its row as it wrote it", async () => {
  const steps = opened();
  const why = `${NAME}'s browser sign-in isn't available on this machine.`;
  steps.worker.availability = { why };
  const row = await rowNow(steps);
  assert.equal(row?.unavailable, why);
});

test("a no in words the page may not show is said in connect's own words", async () => {
  const steps = opened();
  steps.worker.availability = { why: `the bridge has no ${OWN_WORDS} flow` };
  const said = await rowNow(steps);
  assert.equal(
    said?.unavailable,
    `${NAME} can't be signed in on this machine right now.`
  );
});

test("a worker that is not running is not asked", async () => {
  const steps = opened();
  steps.worker.availability = { why: "Not here." };
  steps.worker.running = false;
  const row = await rowNow(steps);
  assert.equal(row?.unavailable, undefined);
});

test("what a removal does beyond the machine is passed on when plain, whether a sign-in can start or not", async () => {
  const steps = opened();
  const removing = `${NAME} signs you out in your browser too.`;
  steps.worker.removing = removing;
  steps.worker.availability = "yes";
  const startable = await rowNow(steps);
  assert.equal(startable?.removing, removing);
  // Connect holds an answer for a while; one that starts again asks anew.
  await steps.restart();
  steps.worker.availability = { why: "Not here." };
  const blocked = await rowNow(steps);
  assert.equal(blocked?.unavailable, "Not here.");
  assert.equal(blocked?.removing, removing);
  await steps.restart();
  steps.worker.removing = `the bridge ends the ${OWN_WORDS} flow`;
  const unsaid = await rowNow(steps);
  assert.equal(unsaid?.removing, undefined);
});

const NOTE = `A recent ${NAME} sign-in did not finish.`;

test.each(["is cancelled", "is refused by its worker"])(
  "what the worker says of the row once a sign-in %s is on it at once, though a yes was held",
  async (ends) => {
    const steps = opened();
    steps.worker.availability = "yes";
    const before = await rowNow(steps);
    assert.equal(before?.note, undefined);
    if (ends === "is refused by its worker") {
      steps.worker.refuseWith = "Not now.";
    }
    await steps.run(call(stepsStep, { page: PAGE, service: SERVICE }));
    steps.worker.note = NOTE;
    if (ends === "is cancelled") {
      // The yes is still held: nothing asks the worker again until the sign-in is over.
      const during = await rowNow(steps);
      assert.equal(during?.note, undefined);
      await steps.run(call(stepsCancel, { page: PAGE, service: SERVICE }));
    }
    const after = await rowNow(steps);
    assert.equal(after?.note, NOTE);
  }
);

test("a note in words the page may not show is left out", async () => {
  const steps = opened();
  steps.worker.availability = "yes";
  steps.worker.note = `the bridge left an ${OWN_WORDS} flow`;
  const row = await rowNow(steps);
  assert.ok(row !== undefined);
  assert.equal(row.note, undefined);
});

test("the Remove dialog says it after what every removal does", () => {
  const here = "Chat signs @you out on this machine, and iii stops using it.";
  assert.equal(removalSays("Chat", undefined, "@you"), here);
  assert.equal(removalSays("Chat", "And there.", "@you"), `${here} And there.`);
});
