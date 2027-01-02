// What `apps::automations::check` says once a function takes other arguments than when the automation that
// calls it was saved. On stand-ins of the engine and the harness (engine.ts).
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  checkAutomations,
  getAutomation,
  runAutomation,
  saveAutomation,
  switchAutomation,
} from "../src/automations/contracts.ts";
import { makeWorld, onWorld } from "./engine.ts";

const reading = (names: Readonly<Record<string, string>>) => ({
  function: "mail::read",
  id: "mail",
  kind: "call" as const,
  title: "Read it",
  with: names,
});
type Definition = typeof saveAutomation.input.Type;
const filed: Definition = {
  description: "Reads a mail that arrives.",
  name: "Mails",
  steps: [
    {
      id: "early",
      when: { is: "inbox", value: "{{event.place}}" },
      kind: "if",
      title: "In the inbox",
      yes: [
        reading({
          account: "work",
          folder: "a private word",
          id: "{{event.message_id}}",
        }),
      ],
    },
  ],
  trigger: { event: "mail::on-received", kind: "event" },
};
/** `mail::read` as its worker describes it: whether it says that it takes nothing else, and what it needs. */
const mailRead = (isClosed: boolean, needs: readonly string[] = ["id"]) => ({
  ...(isClosed && { additionalProperties: false }),
  properties: { account: {}, id: {} },
  required: needs,
});

test("a step is named once its function does not list an argument, or needs one it does not get", async () => {
  const world = makeWorld();
  world.changed.set("mail::read", mailRead(false));
  await onWorld(
    world,
    Effect.gen(function* checking() {
      const { id } = yield* call(saveAutomation, filed);
      const misfit = {
        automation: id,
        function: "mail::read",
        missing: [],
        notListed: ["folder"],
        on: true,
        step: "mail",
      };
      const open = yield* call(checkAutomations, {});
      assert.deepEqual(open, {
        automations: 1,
        runs: 0,
        steps: [misfit],
        unjudged: [],
      });
      // Names alone: what a step fills in can be the person's.
      assert.ok(!JSON.stringify(open).includes("a private word"));
      world.changed.set("mail::read", mailRead(true, ["box", "id"]));
      const { steps } = yield* call(checkAutomations, {});
      assert.deepEqual(steps, [{ ...misfit, missing: ["box"] }]);
    })
  );
});

test("a run under way is looked at with the steps it started with, also once the automation is corrected", async () => {
  const world = makeWorld();
  world.changed.set("mail::read", mailRead(false));
  await onWorld(
    world,
    Effect.gen(function* running() {
      const { id } = yield* call(saveAutomation, filed);
      yield* call(runAutomation, {
        event: { event_id: "e1", message_id: "m1", place: "inbox" },
        id,
      });
      const { automation } = yield* call(getAutomation, { id });
      yield* call(saveAutomation, {
        ...filed,
        id,
        revision: automation.revision,
        steps: [reading({ account: "work", id: "{{event.message_id}}" })],
      });
      const { runs, steps } = yield* call(checkAutomations, {});
      assert.equal(runs, 1);
      assert.deepEqual(
        steps.map((step) => [step.underWay, step.notListed]),
        [[true, ["folder"]]]
      );
    })
  );
});

test("one that is off is looked at, one taken out is not, and a function that cannot be judged is named", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* switching() {
      const fits: Definition = {
        ...filed,
        steps: [reading({ id: "{{event.message_id}}" })],
      };
      const { id } = yield* call(saveAutomation, fits);
      const clean = { automations: 1, runs: 0, steps: [], unjudged: [] };
      assert.deepEqual(yield* call(checkAutomations, {}), clean);
      yield* call(switchAutomation, { id, to: "off" });
      world.changed.set("mail::read", { type: "object" });
      assert.deepEqual(yield* call(checkAutomations, {}), {
        ...clean,
        unjudged: [{ function: "mail::read", why: "lists_none" }],
      });
      world.gone.push("mail::read");
      assert.deepEqual(yield* call(checkAutomations, {}), {
        ...clean,
        unjudged: [{ function: "mail::read", why: "not_there" }],
      });
      yield* call(switchAutomation, { id, to: "remove" });
      assert.deepEqual(yield* call(checkAutomations, {}), {
        ...clean,
        automations: 0,
      });
    })
  );
});
