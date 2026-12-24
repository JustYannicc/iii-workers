import assert from "node:assert/strict";

import { Effect, Exit, Option } from "effect";
import { call, waitFor } from "iii-effect";
import { test } from "vitest";

import {
  getAutomation,
  listAutomations,
  onTrigger,
  runAutomation,
  saveAutomation,
  switchAutomation,
  think,
} from "../src/automations/contracts.ts";
import type { Definition } from "../src/automations/definition.ts";
import { runOfChat } from "../src/automations/runs.ts";
import { Store } from "../src/automations/store.ts";
import { scheduledAt } from "../src/automations/triggers.ts";
import { deliver, makeWorld, onWorld } from "./engine.ts";
import type { World } from "./engine.ts";

const invoices: Definition = {
  description: "Reads what arrives.",
  name: "Invoices, please!",
  steps: [
    {
      function: "mail::read",
      id: "mail",
      kind: "call",
      title: "Read it",
      with: { id: "{{event.message_id}}" },
    },
  ],
  trigger: {
    event: "mail::on-received",
    kind: "event",
    where: { place: "inbox" },
  },
};
const arrived = { event_id: "e1", message_id: "m1", place: "inbox" };

const watching = (world: World) =>
  Effect.sync(() => world.observed.at(-1)?.id ?? "");
const sentIs = (world: World, count: number) =>
  waitFor(
    `${count} conversations handed over`,
    Effect.sync(() => world.sent.length === count)
  );

test("a saved automation is watched for at once, and a change of it once", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* saving() {
      const saved = yield* call(saveAutomation, invoices);
      assert.match(saved.id, /^invoices-please-[0-9a-f]{6}$/u);
      assert.equal(saved.on, true);
      assert.deepEqual(world.observed.at(-1)?.source, {
        capture: ["input"],
        filters: { "input.place": { $eq: "inbox" } },
        function_id: "mail::on-received",
      });
      yield* call(saveAutomation, { ...invoices, id: saved.id, name: "Bills" });
      const { automations } = yield* call(listAutomations, {});
      assert.deepEqual(
        automations.map(({ name, startedBy }) => [name, startedBy]),
        [["Bills", "mail::on-received"]]
      );
      assert.equal(world.observed.length, 2);
    })
  );
});

test("a definition that cannot work saves nothing and names every problem", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* refusing() {
      const failed = yield* Effect.flip(
        call(saveAutomation, {
          ...invoices,
          steps: [
            {
              function: "mail::reed",
              id: "mail",
              kind: "call",
              title: "Read it",
            },
            {
              answer: { a: "b" },
              id: "t",
              kind: "think",
              prompt: "?",
              title: "T",
            },
          ],
          trigger: { at: "every day", kind: "schedule", timezone: "Mars/Base" },
        })
      );
      assert.equal(failed._tag, "NotSaved");
      assert.equal(failed._tag === "NotSaved" ? failed.problems.length : 0, 3);
      assert.deepEqual(yield* call(listAutomations, {}), { automations: [] });
    })
  );
});

test("an event starts one run, whatever often it is delivered, with only its own functions", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* running() {
      const { id } = yield* call(saveAutomation, invoices);
      const observer = yield* watching(world);
      assert.deepEqual(yield* deliver(observer, arrived), { started: true });
      assert.deepEqual(yield* deliver(observer, arrived), { started: false });
      yield* sentIs(world, 1);
      const [sent] = world.sent;
      assert.deepEqual(sent?.options.functions.allow, ["mail::read"]);
      assert.equal(sent?.session.kind, "automation");
      assert.deepEqual(sent?.session.metadata.started_by, {
        id,
        name: invoices.name,
      });
      assert.equal(runOfChat(sent?.session_id ?? "")?.automation, id);
    })
  );
});

test("a call that is not the engine's delivery starts nothing", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* forging() {
      yield* call(saveAutomation, invoices);
      assert.deepEqual(yield* call(onTrigger, { input: arrived }), {
        started: false,
      });
      assert.deepEqual(yield* deliver("somebody-elses", arrived), {
        started: false,
      });
    })
  );
  assert.equal(world.sent.length, 0);
});

test("switched off it starts by hand only, removed it leaves the list and comes back", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* switching() {
      const { id } = yield* call(saveAutomation, invoices);
      const observer = yield* watching(world);
      yield* call(switchAutomation, { id, to: "off" });
      assert.deepEqual(yield* deliver(observer, arrived), { started: false });
      yield* call(runAutomation, { event: arrived, id });
      yield* sentIs(world, 1);
      yield* call(switchAutomation, { id, to: "remove" });
      assert.deepEqual(yield* call(listAutomations, {}), { automations: [] });
      yield* call(switchAutomation, { id, to: "on" });
      assert.equal((yield* call(listAutomations, {})).automations.length, 1);
    })
  );
});

test("one that starts too often is switched off, by hand too, and says why", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* braking() {
      const { id } = yield* call(saveAutomation, invoices);
      for (const event_id of ["a", "b", "c"]) {
        yield* call(runAutomation, { event: { event_id }, id });
      }
      const failed = yield* Effect.flip(call(runAutomation, { id }));
      assert.equal(failed._tag === "NotStarted" && failed.reason, "tooMany");
      const { automation } = yield* call(getAutomation, { id });
      assert.equal(automation.on, false);
      assert.match(automation.stoppedBecause ?? "", /3 times within an hour/u);
      yield* call(switchAutomation, { id, to: "on" });
      const again = yield* call(getAutomation, { id });
      assert.equal(again.automation.stoppedBecause, undefined);
    })
  );
});

test("a run the harness had not taken when the worker stopped starts after it is back", async () => {
  const world = makeWorld();
  world.away = Number.POSITIVE_INFINITY;
  await onWorld(
    world,
    Effect.gen(function* stopping() {
      yield* call(saveAutomation, invoices);
      yield* deliver(yield* watching(world), arrived);
    })
  );
  const back = makeWorld(world.state);
  await onWorld(back, sentIs(back, 1));
  assert.equal(back.observed.length, 1);
});

test("a run that waits for the person says so, and one the harness stopped says why", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* looking() {
      const { id } = yield* call(saveAutomation, invoices);
      const { run } = yield* call(runAutomation, { event: arrived, id });
      const store = yield* Store;
      yield* waitFor(
        "the harness to have the run",
        store.run(id, run).pipe(
          Effect.map(
            (found) => Option.getOrUndefined(found)?.state === "running"
          ),
          Effect.orDie
        )
      );
      const seen = call(getAutomation, { id }).pipe(
        Effect.map(({ runs }) => [runs[0]?.state, runs[0]?.why])
      );
      world.status = { status: "awaiting_functions" };
      assert.deepEqual(yield* seen, ["waitingForYou", undefined]);
      world.status = { open_asks: 1, status: "completed" };
      assert.deepEqual(yield* seen, ["waitingForYou", undefined]);
      world.status = { result_error: "no model", status: "failed" };
      assert.deepEqual(yield* seen, ["failed", "no model"]);
    })
  );
});

test("only a running automation's step can have the model asked", async () => {
  const exit = await onWorld(
    makeWorld(),
    Effect.exit(call(think, { answer: { a: "b" }, prompt: "?" }))
  );
  assert.ok(Exit.isFailure(exit));
});

test("a scheduled run reads its day on the clock of its time zone, also on the day it changes", () => {
  assert.deepEqual(
    scheduledAt(new Date("2026-12-24T23:30:00Z"), "Europe/Paris"),
    {
      clock: "00:30",
      date: "2026-12-25",
      dayEnds: "2026-12-26T00:00:00.000+01:00",
      dayStarts: "2026-12-25T00:00:00.000+01:00",
      event_id: "2026-12-24T23:30:00.000Z",
      time: "2026-12-24T23:30:00.000Z",
    }
  );
  const change = scheduledAt(new Date("2027-03-28T07:00:00Z"), "Europe/Paris");
  assert.equal(change.dayStarts, "2027-03-28T00:00:00.000+01:00");
  assert.equal(change.dayEnds, "2027-03-29T00:00:00.000+02:00");
  assert.equal(change.clock, "09:00");
});
