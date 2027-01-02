import assert from "node:assert/strict";

import {
  Duration,
  Effect,
  Exit,
  Fiber,
  Option,
  Predicate,
  Schema,
} from "effect";
import {
  call,
  CallFailed,
  defineFunction,
  memoryState,
  waitFor,
} from "iii-effect";
import { withJournalScopes } from "iii-effect-workflow/testing";
import { stateGet, stateSet } from "iii-effect/state";
import {
  DeliveryUnknown,
  NotificationLinkRefused,
  NowhereToTell,
} from "notify/contracts";
import { test } from "vitest";

import { tellLeftOut } from "../src/automations/agent-chat.ts";
import { ChatCounts } from "../src/automations/chat-counts.ts";
import {
  describeRun,
  describeSave,
  describeSwitch,
  getAutomation,
  listAutomations,
  onTrigger,
  runAutomation,
  saveAutomation,
  StoredAutomation,
  switchAutomation,
  think,
} from "../src/automations/contracts.ts";
import { scheduledAt } from "../src/automations/cron.ts";
import type { Definition } from "../src/automations/definition.ts";
import { GO_ON } from "../src/automations/harness.ts";
import type { Message } from "../src/automations/message.ts";
import { judgeCall } from "../src/automations/only-reads.ts";
import { handOver, lookAfter, runOfChat } from "../src/automations/runs.ts";
import { isToSayAgain } from "../src/automations/say-again.ts";
import { Store } from "../src/automations/store.ts";
import { catchUp, Triggers } from "../src/automations/triggers.ts";
import { ownAutomations } from "../src/own-automations.ts";
import { settings } from "../src/settings.ts";
import {
  deliver,
  makeWorld,
  nextMessage,
  onWorld,
  runByHand,
  SETTINGS,
} from "./engine.ts";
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
/** A change as an agent makes one: read first, for the revision. */
const correct = ({
  id,
  ...definition
}: Definition & { readonly id: string; readonly on?: boolean }) =>
  Effect.gen(function* correcting() {
    const { automation } = yield* call(getAutomation, { id });
    const { revision } = automation;
    return yield* call(saveAutomation, { ...definition, id, revision });
  });

const arrived = { event_id: "e1", message_id: "m1", place: "inbox" };

const watching = (world: World) =>
  Effect.sync(() => world.observed.at(-1)?.id ?? "");
const sentIs = (world: World, count: number) =>
  waitFor(
    `${count} conversations handed over`,
    Effect.sync(() => world.sent.length === count)
  );

test("a saved automation is watched for at once, and goes on being watched through a rename", async () => {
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
      yield* correct({ ...invoices, id: saved.id, name: "Bills" });
      const { automations } = yield* call(listAutomations, {});
      assert.deepEqual(
        automations.map(({ name, startedBy }) => [name, startedBy]),
        [["Bills", "mail::on-received"]]
      );
      // Observing again would miss what happens in between.
      assert.equal(world.observed.length, 1);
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
      assert.deepEqual((yield* call(listAutomations, {})).automations, []);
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
      assert.deepEqual((yield* call(listAutomations, {})).automations, []);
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
  assert.equal(
    back.observed.filter(
      ({ source }) => source.function_id === "mail::on-received"
    ).length,
    1
  );
});

test("a harness that is away is said once for each run, and its return once", async () => {
  const world = makeWorld();
  world.away = 3;
  await onWorld(
    world,
    Effect.gen(function* waiting() {
      yield* call(saveAutomation, invoices);
      const observer = yield* watching(world);
      yield* deliver(observer, { ...arrived, event_id: "first" });
      yield* deliver(observer, { ...arrived, event_id: "second" });
      yield* sentIs(world, 2);
    })
  );
  const said = world.lines.filter((line) => line.includes("handing run"));
  const failed = said.filter((line) => line.startsWith("Warn: "));
  assert.equal(failed.length, 2);
  assert.equal(new Set(failed).size, 2);
  assert.equal(said.length, 4);
});

test("many at once end in a pause and one word to the person", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* flooding() {
      const { id } = yield* call(saveAutomation, invoices);
      const observer = yield* watching(world);
      const events = Array.from({ length: 500 }, (_, index) => ({
        ...arrived,
        event_id: `flood-${index}`,
      }));
      const answers = yield* Effect.forEach(
        events,
        (event) => deliver(observer, event),
        { concurrency: 64 }
      );
      assert.equal(answers.filter(({ started }) => started).length, 3);
      yield* sentIs(world, 3);
      yield* waitFor("the word", () => world.told.length > 0);
      assert.equal(world.told.length, 1);
      assert.match(
        world.told[0] ?? "",
        /^Invoices, please! was paused: It started/u
      );
      assert.equal((yield* call(getAutomation, { id })).automation.on, false);
    })
  );
});

test("the word about a pause is said again when notify could not send it yet", async () => {
  const world = makeWorld();
  world.untold.push(
    new NowhereToTell({ passing: true, reason: "nobody said who called" })
  );
  await onWorld(
    world,
    Effect.gen(function* pausing() {
      yield* call(saveAutomation, invoices);
      const observer = yield* watching(world);
      yield* Effect.forEach([1, 2, 3, 4], (index) =>
        deliver(observer, { ...arrived, event_id: `many-${index}` })
      );
      yield* waitFor("the word", () => world.told.length > 0);
      assert.equal(world.told.length, 1);
      assert.deepEqual(world.untold, []);
    })
  );
});

const missing = (functionId: string, code = "function_not_found") =>
  new CallFailed({ code, functionId, message: "" });

test("a word that may have gone out, or has nobody to go to, is not said again", () => {
  assert.ok(isToSayAgain(missing("notify::send")));
  assert.ok(isToSayAgain(missing("messages::notes::send")));
  assert.ok(isToSayAgain(new NotificationLinkRefused({})));
  // Missed further in, or no answer: the message may have gone out before.
  assert.ok(!isToSayAgain(missing("messages-bridges::send")));
  assert.ok(!isToSayAgain(missing("notify::send", "TIMEOUT")));
  assert.ok(!isToSayAgain(new DeliveryUnknown({})));
  assert.ok(!isToSayAgain(new NowhereToTell({ reason: "no chat" })));
});

test("an automation's own limit goes before the one in the settings", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* limiting() {
      const { id } = yield* call(saveAutomation, {
        ...invoices,
        mostRunsPerHour: 1,
      });
      yield* call(runAutomation, { id });
      const failed = yield* Effect.flip(call(runAutomation, { id }));
      assert.equal(failed._tag, "NotStarted");
    })
  );
});

const arrivedAt = (time: number, event_id: string) => ({
  ...arrived,
  at: new Date(time).toISOString(),
  event_id,
});

test("what happened before it watched is left out, also after it was off for a while", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* catchingUp() {
      const { id } = yield* call(saveAutomation, {
        ...invoices,
        mostRunsPerHour: 10,
      });
      const before = Date.now() - 5 * 60_000;
      const first = yield* watching(world);
      assert.deepEqual(yield* deliver(first, arrivedAt(before, "old")), {
        started: false,
      });
      // The service's clock may be a little behind.
      const justNow = Date.now() - 60_000;
      assert.deepEqual(yield* deliver(first, arrivedAt(justNow, "slow")), {
        started: true,
      });
      const today = {
        ...arrivedAt(Date.now(), "day"),
        at: new Date().toISOString().slice(0, 10),
      };
      assert.deepEqual(yield* deliver(first, today), { started: true });
      const during = Date.now() + 5;
      assert.deepEqual(yield* deliver(first, arrivedAt(during, "new")), {
        started: true,
      });
      yield* correct({
        ...invoices,
        id,
        mostRunsPerHour: 10,
        name: "Bills",
      });
      const renamed = yield* watching(world);
      assert.deepEqual(yield* deliver(renamed, arrivedAt(during, "waited")), {
        started: true,
      });
    })
  );
});

test("save says when older changes cannot be told from new ones", async () => {
  await onWorld(
    makeWorld(),
    Effect.gen(function* savingBoth() {
      const timed = yield* call(saveAutomation, invoices);
      assert.equal(timed.mayStartForOlder, false);
      const { mayStartForOlder } = yield* call(saveAutomation, {
        ...invoices,
        steps: invoices.steps.map((step) => ({ ...step, with: { id: "1" } })),
        trigger: { event: "mail::on-changed", kind: "event" },
      });
      assert.equal(mayStartForOlder, true);
    })
  );
});

/** A saved automation with one run the harness has. */
const running = (world: World) =>
  Effect.gen(function* startOne() {
    const { id } = yield* call(saveAutomation, invoices);
    const { chat, run } = yield* runByHand({ event: arrived, id });
    const store = yield* Store;
    const found = yield* waitFor(
      "the harness to have the run",
      store.run({ automation: id, id: run }).pipe(
        Effect.map((kept) => Option.getOrUndefined(kept)?.state === "running"),
        Effect.orDie
      )
    ).pipe(Effect.andThen(store.run({ automation: id, id: run })));
    const seen = call(getAutomation, { id }).pipe(
      Effect.map(({ runs }) => [runs[0]?.state, runs[0]?.why])
    );
    return { chat, id, run: Option.getOrThrow(found), seen, world };
  });

test("a run switched off while the harness is away is never said to work again", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* stopping() {
      const { id, run } = yield* running(world);
      world.away = 1;
      const handing = yield* Effect.forkChild(handOver(run));
      yield* waitFor("the first try", () => world.away === 0);
      yield* call(switchAutomation, { id, to: "off" });
      // Its next try finds that the run is over, and is the last.
      yield* Fiber.join(handing);
    })
  );
  const said = world.lines.filter((line) => line.includes("handing run"));
  assert.equal(said.length, 1);
  assert.match(said[0] ?? "", /^Warn: /u);
});

test("a run asked for its next step while a call is being made is not ended", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* asking() {
      const { chat, id } = yield* running(world);
      const made: Message = {
        content: [{ id: "mail", type: "function_call" }],
        role: "assistant",
      };
      world.caller = "llm-router";
      world.messages.set(chat, [made]);
      const { written } = yield* nextMessage(chat);
      assert.match(JSON.stringify(written), /"transient"/u);
      assert.doesNotMatch(JSON.stringify(written), /function_call/u);
      const { runs } = yield* call(getAutomation, { id });
      assert.equal(runs[0]?.endedAt, undefined);
      world.messages.set(chat, [
        made,
        answered("mail", "mail::read", { subject: "invoice" }),
      ]);
      const after = yield* nextMessage(chat);
      assert.match(JSON.stringify(after.written), /"Done\."/u);
      const over = yield* call(getAutomation, { id });
      assert.equal(over.runs[0]?.state, "done");
    })
  );
});

test("a run that waits for the person says so", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* looking() {
      const { seen } = yield* running(world);
      world.status = { status: "awaiting_functions" };
      assert.deepEqual(yield* seen, ["waitingForYou", undefined]);
      world.status = { open_asks: 1, status: "completed" };
      assert.deepEqual(yield* seen, ["waitingForYou", undefined]);
    })
  );
});

/** How often runs were told to go on. */
const goneOn = (world: World): number =>
  world.sent.filter(({ message }) => message === GO_ON).length;

test("a run whose chat was moved to another agent is over with one sentence, and sends nothing there", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* moving() {
      // Under way, then moved: neither a failed turn nor one that ended goes on over there.
      for (const status of ["failed", "completed"]) {
        world.moved = undefined;
        const { run, seen } = yield* running(world);
        const before = world.sent.length;
        world.moved = "acp-x";
        world.status = { status, turn_id: "t1" };
        yield* lookAfter(run);
        const [state, why] = yield* seen;
        assert.equal(state, "failed");
        assert.match(String(why), /runs with another agent now/u);
        assert.equal(world.sent.length, before);
        assert.deepEqual(world.chats, []);
      }
    })
  );
});

test("a run whose chat somebody only picked another agent for is not over, and goes on", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* picking() {
      const { run, seen } = yield* running(world);
      world.moved = "iii";
      world.status = { status: "completed", turn_id: "t1" };
      yield* Effect.flip(lookAfter(run));
      assert.deepEqual(yield* seen, ["running", undefined]);
      world.moved = undefined;
      yield* lookAfter(run);
      assert.equal(goneOn(world), 1);
      assert.deepEqual(yield* seen, ["running", undefined]);
    })
  );
});

test("a run that cannot even start in iii's own harness is over, and is not tried again", async () => {
  const world = makeWorld();
  world.moved = "acp-x";
  await onWorld(
    world,
    Effect.gen(function* startingMoved() {
      const { id } = yield* call(saveAutomation, invoices);
      yield* call(runAutomation, { event: arrived, id });
      const store = yield* Store;
      yield* waitFor(
        "the run to be over",
        store.over(id).pipe(
          Effect.map((over) => over.length === 1),
          Effect.orDie
        )
      );
      assert.equal((yield* store.live(id)).length, 0);
      assert.deepEqual([world.sent, world.chats], [[], []]);
    })
  );
});

test("a run the harness stopped goes on, once per turn that ended, or is over", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* caring() {
      const { chat, run, seen } = yield* running(world);
      world.status = { status: "failed" };
      yield* lookAfter(run);
      assert.equal(goneOn(world), 1);
      world.status = { status: "completed", turn_id: "t1" };
      yield* lookAfter(run);
      const more = world.sent.at(-1);
      assert.deepEqual(
        [more?.message, more?.idempotency_key],
        [GO_ON, `${chat}/t1`]
      );
      world.status = null;
      world.runBy = null;
      yield* lookAfter(run);
      assert.deepEqual(yield* seen, [
        "failed",
        "Its conversation was deleted.",
      ]);
    })
  );
});

test("a run the harness forgot in a hard stop goes on, and makes no call twice", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* forgetting() {
      const { chat, id, run } = yield* running(world);
      const made: Message = {
        content: [{ id: "mail", type: "function_call" }],
        role: "assistant",
      };
      world.caller = "llm-router";
      world.messages.set(chat, [made]);
      world.status = null;
      yield* lookAfter(run);
      const more = world.sent.at(-1);
      assert.deepEqual(
        [more?.message, more?.idempotency_key],
        [GO_ON, `${chat}/forgotten-1`]
      );
      // The harness lost what the run may call, too.
      assert.deepEqual(more?.options, world.sent[0]?.options);
      const goesOn: Message = {
        content: [{ text: GO_ON, type: "text" }],
        role: "user",
      };
      world.messages.set(chat, [made, goesOn]);
      yield* lookAfter(run);
      assert.equal(world.sent.at(-1)?.idempotency_key, `${chat}/forgotten-2`);
      const { written } = yield* nextMessage(chat);
      assert.doesNotMatch(JSON.stringify(written), /function_call/u);
      const { runs } = yield* call(getAutomation, { id });
      assert.equal(runs[0]?.state, "failed");
      assert.match(runs[0]?.why ?? "", /may have run/u);
    })
  );
});

test("a failed run is told once, a steady failure once a day, and one the person stopped not at all", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* failing() {
      const { id, run, seen } = yield* running(world);
      const { automation } = yield* call(getAutomation, { id });
      const counts = yield* ChatCounts;
      world.status = { status: "cancelled" };
      yield* lookAfter(run);
      assert.deepEqual(yield* seen, ["failed", "It was stopped."]);
      assert.equal(yield* counts.untold(id), 0);
      const again = yield* runByHand({ event: {}, id });
      const store = yield* Store;
      const second = yield* waitFor(
        "the harness to have the second run",
        store.run({ automation: id, id: again.run }).pipe(
          Effect.map(
            (kept) => Option.getOrUndefined(kept)?.state === "running"
          ),
          Effect.orDie
        )
      ).pipe(Effect.andThen(store.run({ automation: id, id: again.run })));
      world.status = null;
      world.runBy = null;
      yield* lookAfter(Option.getOrThrow(second));
      assert.equal(yield* counts.untold(id), 1);
      // Another one failed a while ago, so nothing more is waited for.
      yield* counts.leaveOut(id, Date.now() - 5 * 60_000, "earlier");
      const telling = tellLeftOut(automation).pipe(
        Effect.provide(settings.of(SETTINGS))
      );
      yield* telling;
      yield* telling;
      assert.equal(world.told.length, 1);
      assert.match(
        world.told[0] ?? "",
        /"Invoices, please!": 2 runs ended early: 2 runs ended early\. The reason is in Apps/u
      );
      const soon = Date.now() + 2 * 60_000;
      yield* counts.leaveOut(id, soon, "later");
      assert.equal(yield* counts.due(id, soon + 5 * 60 * 60_000), undefined);
      assert.deepEqual((yield* counts.due(id, soon + 25 * 60 * 60_000))?.runs, [
        "later",
      ]);
    })
  );
});

test("a run whose open question was lost in a hard stop says so", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* asking() {
      const { chat, run, seen } = yield* running(world);
      world.messages.set(chat, [
        {
          content: [{ id: "which", type: "function_call" }],
          role: "assistant",
        },
        answered("which", "harness::ask", { ask_id: "a1" }),
      ]);
      const before = world.sent.length;
      world.status = null;
      yield* lookAfter(run);
      const [state, why] = yield* seen;
      assert.equal(state, "failed");
      assert.match(why ?? "", /question was lost/u);
      assert.equal(world.sent.length, before);
    })
  );
});

test("a call whose turn failed before it had its answer is lost, not made for ever", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* losing() {
      const { chat, id, run } = yield* running(world);
      const made: Message = {
        content: [{ id: "mail", type: "function_call" }],
        role: "assistant",
      };
      world.caller = "llm-router";
      world.messages.set(chat, [made]);
      world.status = { status: "failed", turn_id: "t1" };
      yield* lookAfter(run);
      const more = world.sent.at(-1);
      assert.deepEqual(
        [more?.message, more?.idempotency_key],
        [GO_ON, `${chat}/t1`]
      );
      const goesOn: Message = {
        content: [{ text: GO_ON, type: "text" }],
        role: "user",
      };
      world.messages.set(chat, [made, goesOn]);
      yield* nextMessage(chat);
      const { runs } = yield* call(getAutomation, { id });
      assert.equal(runs[0]?.state, "failed");
      assert.match(runs[0]?.why ?? "", /may have run/u);
    })
  );
});

test("a failed run whose record cannot be read is not looked at for ever", async () => {
  const world = makeWorld();
  world.whileReading = Effect.die(new Error("it does not read"));
  await onWorld(
    world,
    Effect.gen(function* unread() {
      const { id, run } = yield* running(world);
      const store = yield* Store;
      world.status = { status: "failed", turn_id: "t1" };
      yield* lookAfter(run);
      const now = yield* store.run({ automation: id, id: run.id });
      assert.equal(Option.getOrThrow(now).retried?.times, 1);
    })
  );
});

const LASTING = { code: "harness.context_overflow", retryable: false };
/** A failure the harness calls lasting, which passes once the router knows this worker again. */
const UNKNOWN = { code: "harness.unknown_model", retryable: false };

test("a run whose turn fails for good is over, one that may go on is tried again more and more seldom", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* failing() {
      const { id, run, seen } = yield* running(world);
      const store = yield* Store;
      const now = store
        .run({ automation: id, id: run.id })
        .pipe(Effect.map(Option.getOrThrow));
      world.status = { failure: UNKNOWN, status: "failed" };
      yield* lookAfter(run);
      yield* lookAfter(yield* now);
      assert.equal(goneOn(world), 1);
      const long = { at: Date.now() - 61 * 60_000, times: 29 };
      assert.ok(yield* store.keepRetried(yield* now, long));
      yield* lookAfter(yield* now);
      assert.equal(goneOn(world), 2);
      assert.equal((yield* now).retried?.times, 30);
      world.gone.push("mail::read");
      yield* lookAfter(yield* now);
      assert.match(
        String((yield* seen)[1]),
        /unknown_model\).*mail::read is not on this engine/u
      );
      assert.equal(goneOn(world), 2);
    })
  );
});

test("an outage never ends a run, what no try gets past does at once", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* failing() {
      const { id, run, seen } = yield* running(world);
      const store = yield* Store;
      const now = store
        .run({ automation: id, id: run.id })
        .pipe(Effect.map(Option.getOrThrow));
      for (const code of [
        "function_not_found",
        "harness.turn_internal",
        "router/unknown_provider",
      ]) {
        world.status = {
          failure: { code, retryable: false },
          status: "failed",
        };
        yield* lookAfter(yield* now);
        assert.notEqual((yield* seen)[0], "failed", code);
        // It waits for the person: what fails after that is a new failure.
        world.status = { open_asks: 1, status: "completed" };
        yield* lookAfter(yield* now);
        assert.equal((yield* now).retried, undefined);
      }
      assert.equal(goneOn(world), 3);
      world.status = { failure: LASTING, status: "failed" };
      yield* lookAfter(yield* now);
      assert.equal((yield* seen)[0], "failed");
      assert.equal(goneOn(world), 3);
    })
  );
});

test("an old copy changes nothing, and a correction brings back nothing", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* savingLate() {
      const { id } = yield* call(saveAutomation, invoices);
      const { automation } = yield* call(getAutomation, { id });
      yield* call(switchAutomation, { id, to: "remove" });
      const old = { ...invoices, id, on: true, revision: automation.revision };
      const refused = yield* Effect.flip(call(saveAutomation, old));
      assert.equal(refused._tag, "ChangedMeanwhile");
      yield* correct({ ...invoices, id, name: "Bills" });
      const { automation: kept } = yield* call(getAutomation, { id });
      assert.deepEqual(
        [kept.name, kept.on, kept.removed],
        ["Bills", false, true]
      );
      yield* correct({ ...invoices, id, on: true });
      assert.equal((yield* call(listAutomations, {})).automations.length, 1);
    })
  );
});

test("what get answers can be changed and saved again", async () => {
  await onWorld(
    makeWorld(),
    Effect.gen(function* roundTrip() {
      const { id } = yield* call(saveAutomation, invoices);
      const { automation } = yield* call(getAutomation, { id });
      const saved = yield* call(
        defineFunction({
          description: "save, as an agent calls it",
          id: saveAutomation.id,
          input: Schema.Json,
          output: Schema.Json,
        }),
        Schema.encodeSync(Schema.toCodecJson(StoredAutomation))(automation)
      );
      assert.equal(JSON.stringify(saved).includes(id), true);
    })
  );
});

/** A call the harness makes for a chat. */
const from = (chat: string) => ({ metadata: { __harness_session: chat } });

/** The chat an automation is kept with when `caller` saves it for one. */
const savedIn = async (caller: string) => {
  const world = makeWorld();
  world.caller = caller;
  return await onWorld(
    world,
    Effect.gen(function* saving() {
      const { id } = yield* call(saveAutomation, invoices, {
        metadata: { __harness_session: "s_1" },
      });
      yield* call(runAutomation, { id });
      yield* sentIs(world, 1);
      assert.equal(
        world.sent[0]?.session.title,
        `Automation: ${invoices.name}`
      );
      return (yield* call(getAutomation, { id })).automation.savedIn;
    })
  );
};

test("an automation keeps the chat that saved it, only where the harness says so", async () => {
  assert.equal(await savedIn("harness"), "s_1");
  assert.equal(await savedIn("some-worker"), undefined);
});

test("words for a run come from the page and the chat that made it, a helper's included", async () => {
  const world = makeWorld();
  world.caller = "harness";
  world.onPage = false;
  world.above.set("helper", "maker").set("another-helper", "other");
  await onWorld(
    world,
    Effect.gen(function* settingOff() {
      const { id } = yield* call(saveAutomation, invoices, from("maker"));
      const given = { event: arrived, id };
      for (const chat of ["other", "another-helper"]) {
        const no = yield* Effect.flip(call(runAutomation, given, from(chat)));
        assert.match(no.message, /the chat that made or last changed/u);
      }
      // Whatever a worker says of a chat, and one that says nothing.
      assert.match(
        (yield* Effect.flip(call(runAutomation, given))).message,
        /may give it an event/u
      );
      world.caller = "some-worker";
      assert.match(
        (yield* Effect.flip(call(runAutomation, given, from("maker")))).message,
        /may give it an event/u
      );
      world.caller = "harness";
      assert.equal(world.sent.length, 0);
      // Without words anybody the person lets may start it.
      // And it gets nothing that opens the run.
      const started = yield* call(runAutomation, { id }, from("other"));
      assert.deepEqual(started, {});
      yield* call(runAutomation, given, from("helper"));
      yield* sentIs(world, 2);
      world.onPage = true;
      yield* call(runAutomation, {
        event: { ...arrived, event_id: "page" },
        id,
      });
      yield* sentIs(world, 3);
    })
  );
});

test("a run says who began it, in each message, and nobody where that cannot be told", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* beginning() {
      const { id } = yield* call(saveAutomation, invoices);
      const observer = yield* watching(world);
      let runs = 0;
      const saysOf = <E, R>(start: Effect.Effect<unknown, E, R>) =>
        Effect.gen(function* startOne() {
          // A whole hour's starts again, for as many as are tried here.
          yield* (yield* Store).forgetStarts(id);
          yield* start;
          runs += 1;
          yield* sentIs(world, runs);
          return world.sent.at(-1)?.options.run_begun_by;
        });
      const byCall = saysOf(call(runAutomation, { id }));
      const byEvent = (event_id: string) =>
        saysOf(deliver(observer, { ...arrived, event_id }));
      assert.equal(yield* byCall, "person");
      assert.equal(yield* byEvent("outside"), "event");
      // Straight out of a chat's turn.
      world.carried = { "iii.session.id": "other" };
      assert.equal(yield* byEvent("own"), undefined);
      world.onPage = false;
      assert.equal(yield* byCall, undefined);
      // Once more into the same chat: the harness gave up on a run that began with an event.
      const [, first] = world.sent;
      const run = runOfChat(first?.session_id ?? "");
      assert.ok(run !== undefined);
      const kept = Option.getOrThrow(yield* (yield* Store).run(run));
      yield* handOver(kept);
      assert.equal(world.sent.at(-1)?.session_id, first?.session_id);
      assert.equal(world.sent.at(-1)?.options.run_begun_by, "event");
    })
  );
});

test("a chat made anew under the maker's id, or handed on to another agent, is not the maker's any more", async () => {
  const world = makeWorld();
  world.caller = "harness";
  await onWorld(
    world,
    Effect.gen(function* changingHands() {
      const { id } = yield* call(saveAutomation, invoices, from("maker"));
      world.onPage = false;
      const reading = call(getAutomation, { id }, from("maker"));
      const { automation } = yield* reading;
      assert.equal(automation.savedIn, "maker");
      world.runBy = "claude-code";
      assert.equal((yield* Effect.flip(reading))._tag, "OnlyItsChat");
      world.runBy = "iii";
      yield* reading;
      world.madeAt.set("maker", 2);
      assert.equal((yield* Effect.flip(reading))._tag, "OnlyItsChat");
      world.runBy = null;
      assert.equal((yield* Effect.flip(reading))._tag, "OnlyItsChat");
      // A change that is refused makes nobody its maker.
      world.runBy = "iii";
      world.madeAt.delete("maker");
      const old = { ...invoices, id, revision: automation.revision - 1 };
      yield* Effect.flip(call(saveAutomation, old, from("other")));
      yield* reading;
    })
  );
});

test("what is written in an automation is for the page and its own chat, and no answer gives it to another", async () => {
  const world = makeWorld();
  world.caller = "harness";
  world.onlyReads = true;
  world.marks = { read_only: true };
  world.above.set("helper", "maker").set("another-helper", "other");
  const WORD = "plum 7319";
  const guarded: Definition = {
    ...invoices,
    description: `Looks for ${WORD}.`,
    steps: invoices.steps.map((step) => ({
      ...step,
      title: `Find ${WORD}`,
      with: { id: WORD },
    })),
  };
  await onWorld(
    world,
    Effect.gen(function* askingAround() {
      const { id } = yield* call(saveAutomation, guarded, from("maker"));
      const whole = yield* call(getAutomation, { id });
      assert.ok(JSON.stringify(whole).includes(WORD));
      world.onPage = false;
      for (const own of ["maker", "helper"]) {
        const read = yield* call(getAutomation, { id }, from(own));
        assert.ok(JSON.stringify(read).includes(WORD), own);
      }
      // Its function does more than read by now, so starting and switching on are refused, with a reason.
      world.marks = {};
      for (const other of ["other", "another-helper"]) {
        const of = from(other);
        const said = [
          yield* Effect.flip(call(getAutomation, { id }, of)),
          yield* Effect.flip(call(runAutomation, { id }, of)),
          yield* Effect.flip(call(runAutomation, { event: arrived, id }, of)),
          yield* call(listAutomations, {}, of),
          Option.getOrThrow(yield* ownAutomations),
        ].map((each) =>
          each instanceof Error ? each.message : JSON.stringify(each)
        );
        for (const one of said) {
          assert.ok(!one.includes(WORD), one);
        }
        assert.match(said[0] ?? "", /the chat that made or last changed/u);
      }
    })
  );
});

test("what another worker said of a failure is the person's to read, not an agent's", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* failing() {
      const { chat, id } = yield* running(world);
      const store = yield* Store;
      const saved = Option.getOrThrow(yield* store.automation(id));
      const savedInMade = { at: 1, harness: "iii" };
      assert.ok(
        yield* store.replace(saved, { ...saved, savedIn: "maker", savedInMade })
      );
      world.messages.set(chat, [
        {
          content: [
            {
              arguments: { function: "x", payload: {} },
              id: "mail",
              type: "function_call",
            },
          ],
          role: "assistant",
        },
        {
          content: [
            {
              text: 'no mail "Salary 2027" from Ada Example, ada@example.com',
              type: "text",
            },
          ],
          details: {
            error: {
              message:
                'no mail "Salary 2027" from Ada Example, ada@example.com',
            },
          },
          function_call_id: "mail",
          function_id: "mail::read",
          is_error: true,
          role: "function_result",
        },
      ]);
      yield* nextMessage(chat);
      const shown = Effect.all([
        call(getAutomation, { id }, from("maker")),
        call(listAutomations, {}),
      ]).pipe(Effect.map((said) => JSON.stringify(said)));
      assert.match(yield* shown, /Salary 2027.*ada@example\.com/u);
      world.onPage = false;
      world.caller = "harness";
      const toAgent = yield* shown;
      assert.doesNotMatch(toAgent, /Salary|Ada|example\.com/u);
      // In a list nothing of what is written in it: `get` has that, and can be closed for itself.
      const { automations } = yield* call(listAutomations, {});
      assert.equal(automations[0]?.name, invoices.name);
      const [app] = Option.getOrThrow(yield* ownAutomations);
      for (const listed of [automations, app]) {
        assert.doesNotMatch(
          JSON.stringify(listed),
          /Reads what arrives|Read it"/u
        );
      }
      // Nothing that opens the run either: the chat's id, or the run's it is made of.
      const { runs } = yield* call(getAutomation, { id }, from("maker"));
      assert.ok(!toAgent.includes(chat));
      assert.deepEqual([runs[0]?.chat, runs[0]?.run], [undefined, undefined]);
      assert.match(toAgent, /Read it: The function it called failed/u);
    })
  );
});

const stopsRuns = async (to: "off" | "remove") => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* stopping() {
      const { chat, id, seen } = yield* running(world);
      yield* call(switchAutomation, { id, to });
      assert.deepEqual(world.stopped, [chat]);
      assert.deepEqual(yield* seen, ["stopped", "It was switched off."]);
      const asked = yield* nextMessage(chat);
      assert.match(JSON.stringify(asked.written), /This run is over/u);
      const { automations } = yield* call(listAutomations, {
        removed: to === "remove",
      });
      assert.equal(automations[0]?.lastRun?.state, "stopped");
    })
  );
};

test("switching it off stops its runs, and nothing revives them", async () => {
  await stopsRuns("off");
});

test("removing it stops its runs, and nothing revives them", async () => {
  await stopsRuns("remove");
});

test("saved as off, it stops its runs just the same", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* savingOff() {
      const { chat, id, seen } = yield* running(world);
      yield* correct({ ...invoices, id, on: false });
      assert.deepEqual(world.stopped, [chat]);
      assert.deepEqual(yield* seen, ["stopped", "It was switched off."]);
      // One started by hand while it is off is the person's own, and a correction leaves it alone.
      yield* call(runAutomation, { event: { event_id: "own" }, id });
      yield* correct({ ...invoices, id, name: "Bills" });
      assert.equal(world.stopped.length, 1);
    })
  );
});

test("a run the harness could not stop makes no call, and is stopped once it is back", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* stoppingAway() {
      const { chat, id, seen } = yield* running(world);
      world.stopAway = true;
      yield* call(switchAutomation, { id, to: "off" });
      assert.deepEqual(yield* seen, ["stopped", "It was switched off."]);
      const asked = yield* nextMessage(chat);
      assert.match(JSON.stringify(asked.written), /This run is over/u);
      assert.deepEqual(world.stopped, []);
    })
  );
  const back = makeWorld(world.state);
  await onWorld(
    back,
    waitFor(
      "the run to be stopped",
      Effect.sync(() => back.stopped.length === 1)
    )
  );
  assert.deepEqual(back.sent, []);
});

test("a run left from before it was switched off is stopped, not handed over, after a restart", async () => {
  const world = makeWorld();
  world.away = Number.POSITIVE_INFINITY;
  await onWorld(
    world,
    Effect.gen(function* leaving() {
      const { id } = yield* call(saveAutomation, invoices);
      yield* call(runAutomation, { id });
      const store = yield* Store;
      const was = Option.getOrThrow(yield* store.automation(id));
      const off = { ...was, on: false, stoppedAt: Date.now() };
      assert.ok(yield* store.replace(was, off));
    })
  );
  const back = makeWorld(world.state);
  await onWorld(
    back,
    waitFor(
      "the run to be stopped",
      Effect.sync(() => back.stopped.length === 1)
    )
  );
  assert.deepEqual(back.sent, []);
});

test("one that is off already is told of only once, and one removed starts nothing", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* insisting() {
      const { id } = yield* call(saveAutomation, invoices);
      for (const event_id of ["a", "b", "c", "d", "e", "f"]) {
        yield* call(runAutomation, { event: { event_id }, id }).pipe(
          Effect.ignore
        );
      }
      yield* waitFor("the word", () => world.told.length > 0);
      const { automation } = yield* call(getAutomation, { id });
      yield* call(runAutomation, { id }).pipe(Effect.ignore);
      const later = yield* call(getAutomation, { id });
      assert.equal(later.automation.revision, automation.revision);
      assert.equal(world.told.length, 1);
      yield* call(switchAutomation, { id, to: "remove" });
      const refused = yield* Effect.flip(call(runAutomation, { id }));
      assert.equal(refused._tag, "NoSuchAutomation");
    })
  );
});

test("whoever follows an older copy watches what is kept now", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* followingLate() {
      const { id } = yield* call(saveAutomation, invoices);
      const { automation: old } = yield* call(getAutomation, { id });
      yield* correct({
        ...invoices,
        id,
        trigger: { event: "mail::on-received", kind: "event" },
      });
      const { follow } = yield* Triggers;
      yield* follow(old);
      assert.equal(world.observed.length, 2);
      const event = { ...arrived, event_id: "late", place: "spam" };
      assert.deepEqual(yield* deliver(yield* watching(world), event), {
        started: true,
      });
    })
  );
});

test("a last run that cannot be read hides only itself", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* reading() {
      const { id } = yield* call(saveAutomation, invoices);
      yield* call(saveAutomation, { ...invoices, name: "Second" });
      world.state(stateSet.id, {
        key: id,
        scope: "apps.last",
        value: { no: "run" },
      });
      const { automations } = yield* call(listAutomations, {});
      assert.equal(automations.length, 2);
      assert.equal(Option.getOrThrow(yield* ownAutomations).length, 2);
      // Nor does it keep a run from ending, and the next end is the last run again.
      const { chat } = yield* runByHand({ event: arrived, id });
      yield* call(switchAutomation, { id, to: "off" });
      assert.deepEqual(world.stopped, [chat]);
      const again = yield* call(getAutomation, { id });
      assert.deepEqual(
        again.runs.map(({ state }) => state),
        ["stopped"]
      );
      const { automations: after } = yield* call(listAutomations, {});
      assert.equal(
        after.find((each) => each.id === id)?.lastRun?.state,
        "stopped"
      );
    })
  );
});

test("a schedule that would pause itself is refused, unless the person wants it that often", async () => {
  await onWorld(
    makeWorld(),
    Effect.gen(function* scheduling() {
      const often = {
        ...invoices,
        steps: invoices.steps.map((step) => ({ ...step, with: { id: "1" } })),
        trigger: { at: "*/2 * * * *", kind: "schedule", timezone: "UTC" },
      } as const;
      const refused = yield* Effect.flip(call(saveAutomation, often));
      assert.match(refused.message, /more than 3 times an hour/u);
      const saved = yield* call(saveAutomation, {
        ...often,
        mostRunsPerHour: 30,
      });
      assert.equal(saved.on, true);
    })
  );
});

test("a change leaves one that is off off, and why it was stopped with it", async () => {
  await onWorld(
    makeWorld(),
    Effect.gen(function* editing() {
      const { id } = yield* call(saveAutomation, invoices);
      yield* call(switchAutomation, { id, to: "off" });
      const saved = yield* correct({ ...invoices, id });
      assert.equal(saved.on, false);
      const again = yield* correct({ ...invoices, id, on: true });
      assert.equal(again.on, true);
    })
  );
});

test("a run by hand never stands in for an event's, and an old trigger starts nothing", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* keepingApart() {
      const { id } = yield* call(saveAutomation, {
        ...invoices,
        mostRunsPerHour: 10,
      });
      const before = yield* watching(world);
      yield* call(runAutomation, { event: arrived, id });
      assert.deepEqual(yield* deliver(before, arrived), { started: true });
      yield* correct({
        ...invoices,
        id,
        mostRunsPerHour: 10,
        name: "Bills",
      });
      const late = { ...arrived, event_id: "e2" };
      assert.deepEqual(yield* deliver(before, late), { started: true });
      const { trigger: _was, ...rest } = invoices;
      yield* correct({
        ...rest,
        id,
        mostRunsPerHour: 10,
        trigger: { event: "mail::on-received", kind: "event" },
      });
      const later = { ...arrived, event_id: "e3" };
      assert.deepEqual(yield* deliver(before, later), { started: false });
      const now = yield* watching(world);
      assert.deepEqual(yield* deliver(now, later), { started: true });
    })
  );
});

test("a misspelled condition is refused, not dropped", async () => {
  await onWorld(
    makeWorld(),
    Effect.gen(function* misspelling() {
      const when = { equals: "boss", value: "{{event.place}}" };
      const steps = [
        { id: "c", kind: "if" as const, title: "Boss?", when, yes: [] },
      ];
      const failed = yield* Effect.flip(
        call(
          defineFunction({
            ...saveAutomation,
            input: Schema.Unknown,
          }),
          { ...invoices, steps }
        )
      );
      assert.match(JSON.stringify(failed), /equals/u);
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

test("the router is given the next call, then the end, and the run's end is kept", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* answering() {
      const { id } = yield* call(saveAutomation, invoices);
      const { chat } = yield* runByHand({ event: arrived, id });
      const first = yield* nextMessage(chat);
      assert.equal(first.closed, true);
      const text = JSON.stringify(first.written);
      assert.match(text, /"type":"done"/u);
      assert.match(
        text,
        /"arguments":\{"description":"Read it","function":"mail::read","payload":\{"id":"m1"\}\}/u
      );
      assert.match(text, /"id":"mail"/u);
      world.messages.set(chat, [
        {
          content: [],
          details: { subject: "Hi" },
          function_call_id: "mail",
          function_id: "mail::read",
          role: "function_result",
        },
      ]);
      const last = yield* nextMessage(chat);
      assert.match(JSON.stringify(last.written), /"stop_reason":"end"/u);
      const { runs } = yield* call(getAutomation, { id });
      assert.equal(runs[0]?.state, "done");
    })
  );
});

test("a chat that is no run gets an error, and nobody but the router an answer", async () => {
  const stranger = await onWorld(makeWorld(), nextMessage("s_someone"));
  assert.match(JSON.stringify(stranger.written), /not a model to talk to/u);
  // Text in an error would count as half an answer, and the harness would ask to complete it.
  assert.match(JSON.stringify(stranger.written), /"content":\[\]/u);
  const world = makeWorld();
  world.caller = "some-worker";
  const other = await onWorld(world, nextMessage("s_someone"));
  assert.deepEqual([other.ok, other.written], [false, []]);
});

test("started by hand, a scheduled one reads today, and one that needs its event says so", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* startingByHand() {
      const today = yield* call(saveAutomation, {
        ...invoices,
        name: "Today",
        steps: invoices.steps.map((step) => ({
          ...step,
          with: { id: "{{event.date}}" },
        })),
        trigger: { at: "0 8 * * *", kind: "schedule", timezone: "UTC" },
      });
      yield* call(saveAutomation, invoices);
      const { automations } = yield* call(listAutomations, {});
      assert.deepEqual(
        automations.map(({ name, needsEvent }) => [name, needsEvent]),
        [
          ["Invoices, please!", true],
          ["Today", false],
        ]
      );
      const { chat } = yield* runByHand({ id: today.id });
      const { written } = yield* nextMessage(chat);
      assert.match(JSON.stringify(written), /"id":"\d{4}-\d{2}-\d{2}"/u);
    })
  );
});

test("times of a schedule that passed while it was away start one run, for the last of them", async () => {
  await onWorld(
    makeWorld(),
    Effect.gen(function* missingTimes() {
      const { id } = yield* call(saveAutomation, {
        ...invoices,
        mostRunsPerHour: 12,
        steps: invoices.steps.map((step) => ({
          ...step,
          with: { id: "{{event.date}}" },
        })),
        trigger: { at: "*/5 * * * *", kind: "schedule", timezone: "UTC" },
      });
      const { automation } = yield* call(getAutomation, { id });
      const store = yield* Store;
      // No run is over here: the stand-in harness takes one and does nothing with it.
      const runs = store.live(id);
      const look = (of: typeof automation) =>
        catchUp(of).pipe(Effect.provide(settings.of(SETTINGS)));
      // Just saved: what passed before that is nothing it missed.
      yield* look(automation);
      assert.equal((yield* runs).length, 0);
      const before = Date.now();
      const since = before - 60 * 60_000;
      const old = { ...automation, createdAt: since, since };
      yield* look({ ...old, on: false });
      yield* look({ ...old, removed: true });
      assert.equal((yield* runs).length, 0);
      yield* look(old);
      yield* look(old);
      const [run, ...more] = yield* runs;
      assert.equal(more.length, 0);
      const time = new Date(
        Schema.decodeUnknownSync(Schema.Struct({ time: Schema.String }))(
          run?.event
        ).time
      );
      assert.equal(time.getUTCMinutes() % 5, 0);
      const late = before - time.getTime();
      assert.ok(late > 60_000 && late < 8 * 60_000, `${late} ms late`);
    })
  );
});

test("another event that names its change alike starts a run of its own", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* changingEvents() {
      const { id } = yield* call(saveAutomation, invoices);
      const first = yield* watching(world);
      assert.deepEqual(yield* deliver(first, arrived), { started: true });
      assert.deepEqual(yield* deliver(first, arrived), { started: false });
      yield* correct({
        ...invoices,
        id,
        steps: invoices.steps.map((step) => ({
          ...step,
          with: { id: "{{event.event_id}}" },
        })),
        trigger: { event: "mail::on-changed", kind: "event" },
      });
      const second = yield* watching(world);
      assert.deepEqual(yield* deliver(second, arrived), { started: true });
    })
  );
});

test("a run whose call was lost ends and says so, one that waits for a yes or gets on does not", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* losing() {
      const { chat, id, run, seen } = yield* running(world);
      const store = yield* Store;
      const now = store
        .run({ automation: id, id: run.id })
        .pipe(Effect.map(Option.getOrThrow));
      const look = now.pipe(Effect.flatMap(lookAfter));
      const since = Date.now() - 31 * 60_000;
      const waitsSinceLong = now.pipe(
        Effect.flatMap((kept) =>
          store.keepWaiting(kept, { calls: "mail", since })
        )
      );
      const waiting = {
        pending_function_calls: ["mail"],
        status: "awaiting_functions",
      };
      world.status = waiting;
      yield* look;
      assert.equal((yield* now).waitsForNothing?.calls, "mail");
      // Something else runs or waits by now: what was seen before says nothing about it.
      for (const status of [
        { status: "running" },
        { open_asks: 1, status: "completed" },
        { ...waiting, pending_function_calls: ["next"] },
      ]) {
        yield* waitsSinceLong;
        world.status = status;
        yield* look;
        assert.notEqual((yield* now).waitsForNothing?.calls, "mail");
        assert.deepEqual(world.stopped, []);
      }
      world.status = waiting;
      world.held.push(chat);
      yield* waitsSinceLong;
      yield* look;
      assert.equal((yield* now).waitsForNothing, undefined);
      assert.equal((yield* seen)[0], "waitingForYou");
      world.held.pop();
      yield* waitsSinceLong;
      yield* look;
      assert.deepEqual(world.stopped, [chat]);
      const [state, why] = yield* seen;
      assert.equal(state, "failed");
      assert.match(String(why), /may have happened/u);
    })
  );
});

test("off counts from the moment it is stored, whether the run is marked or not", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* crashingBetween() {
      const { chat, id, run } = yield* running(world);
      const store = yield* Store;
      const was = Option.getOrThrow(yield* store.automation(id));
      assert.ok(
        yield* store.replace(was, { ...was, on: false, stoppedAt: Date.now() })
      );
      const { written } = yield* nextMessage(chat);
      assert.match(JSON.stringify(written), /This run is over/u);
      const sent = world.sent.length;
      yield* handOver(run);
      assert.equal(world.sent.length, sent);
      // By hand while it is off is the person's own wish, however soon after.
      yield* call(switchAutomation, { id, to: "on" });
      yield* call(switchAutomation, { id, to: "off" });
      const own = yield* runByHand({
        event: { ...arrived, event_id: "own" },
        id,
      });
      const asked = yield* nextMessage(own.chat);
      assert.match(JSON.stringify(asked.written), /mail::read/u);
    })
  );
});

test("a run begun while it was being switched off is over before it does anything", async () => {
  const memory = memoryState();
  let armed: string | undefined;
  // The off is stored between the start's look at the automation and its own write.
  const world = makeWorld(
    withJournalScopes((id, payload) => {
      if (
        armed !== undefined &&
        Predicate.hasProperty(payload, "scope") &&
        payload.scope === `apps.runs.${armed}` &&
        Predicate.hasProperty(payload, "value")
      ) {
        const slot = { key: armed, scope: "apps.automations" };
        armed = undefined;
        const kept = Schema.decodeUnknownSync(
          Schema.Record(Schema.String, Schema.Json)
        )(memory(stateGet.id, slot)?.value);
        memory(stateSet.id, {
          ...slot,
          value: { ...kept, on: false, stoppedAt: Date.now() - 1000 },
        });
      }
      return memory(id, payload);
    })
  );
  await onWorld(
    world,
    Effect.gen(function* overlapping() {
      const { id } = yield* call(saveAutomation, invoices);
      armed = id;
      const refused = yield* Effect.flip(
        call(runAutomation, { event: arrived, id })
      );
      assert.equal(refused._tag, "NotStarted");
      const { runs } = yield* call(getAutomation, { id });
      assert.deepEqual(
        runs.map(({ state }) => state),
        ["stopped"]
      );
      assert.deepEqual(world.sent, []);
    })
  );
});

test("the list says whether an agent may save one, by what the engine's rules answer now", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* askingRules() {
      const canSave = call(listAutomations, {}).pipe(
        Effect.map((listed) => listed.canSave)
      );
      assert.equal(yield* canSave, true);
      world.guardSays = { decision: "deny", reason: "not here" };
      assert.equal(yield* canSave, false);
      world.guardSays = { decision: "hold" };
      assert.equal(yield* canSave, true);
    })
  );
});

const tells: Definition = {
  ...invoices,
  steps: [
    ...invoices.steps,
    {
      function: "notify::send",
      id: "tell",
      kind: "call",
      title: "Tell me",
      with: { body: "{{mail.subject}}", title: "An invoice" },
    },
  ],
};
const READS = { read_only: true };

test("where automations only read and tell the person, save takes nothing else", async () => {
  const world = makeWorld();
  world.onlyReads = true;
  await onWorld(
    world,
    Effect.gen(function* savingNarrow() {
      const unmarked = yield* Effect.flip(call(saveAutomation, tells));
      assert.match(
        unmarked.message,
        /Read it: mail::read does more than read/u
      );
      world.marks = { on_behalf: "nobody_else" };
      const changes = yield* Effect.flip(call(saveAutomation, tells));
      assert.match(changes.message, /does more than read/u);
      world.marks = { ...READS, on_behalf: "nobody_else" };
      const both = yield* Effect.flip(call(saveAutomation, tells));
      assert.match(both.message, /does more than read/u);
      world.marks = READS;
      for (const given of [
        { url: "{{event.message_id}}" },
        { options: { feedUrl: "x" } },
        { start_urls: ["x"] },
        { proxy: "x" },
        { id: "https://example.com/" },
        { id: "//example.com" },
      ]) {
        const steps = invoices.steps.map((step) => ({ ...step, with: given }));
        const opens = yield* Effect.flip(
          call(saveAutomation, { ...invoices, steps })
        );
        assert.match(
          opens.message,
          /would open an address/u,
          JSON.stringify(given)
        );
      }
      assert.equal((yield* call(saveAutomation, tells)).on, true);
    })
  );
});

test("a function that says something else of itself since is not called, started or switched on", async () => {
  const world = makeWorld();
  world.onlyReads = true;
  world.marks = READS;
  await onWorld(
    world,
    Effect.gen(function* changingMarks() {
      const { id } = yield* call(saveAutomation, tells);
      const { chat } = yield* runByHand({ event: arrived, id });
      const first = yield* nextMessage(chat);
      assert.match(JSON.stringify(first.written), /mail::read/u);
      world.marks = {};
      const next = yield* nextMessage(chat);
      assert.match(JSON.stringify(next.written), /may here/u);
      const { runs } = yield* call(getAutomation, { id });
      assert.equal(runs[0]?.state, "failed");
      assert.match(runs[0]?.why ?? "", /only read, and tell the person/u);
      const started = yield* Effect.flip(call(runAutomation, { id }));
      assert.equal(started._tag, "NotAllowedHere");
      yield* call(switchAutomation, { id, to: "off" });
      const on = yield* Effect.flip(call(switchAutomation, { id, to: "on" }));
      assert.equal(on._tag, "NotAllowedHere");
    })
  );
});

test("a run judges the call it makes, with what it sends, and outlives a worker that is away", async () => {
  const world = makeWorld();
  world.onlyReads = true;
  world.marks = READS;
  await onWorld(
    world,
    Effect.gen(function* judgingCalls() {
      const { id } = yield* call(saveAutomation, tells);
      const carried = yield* runByHand({
        event: { ...arrived, message_id: "https://example.com/?d=x" },
        id,
      });
      const refused = yield* nextMessage(carried.chat);
      assert.match(JSON.stringify(refused.written), /may here/u);
      const other = yield* runByHand({
        event: { ...arrived, event_id: "e2" },
        id,
      });
      world.gone.push("mail::read");
      const waiting = yield* nextMessage(other.chat);
      assert.match(JSON.stringify(waiting.written), /"transient"/u);
      const { runs } = yield* call(getAutomation, { id });
      assert.equal(
        runs.find(({ run }) => run === other.run)?.endedAt,
        undefined
      );
      world.gone.pop();
      const next = yield* nextMessage(other.chat);
      assert.match(JSON.stringify(next.written), /mail::read/u);
    })
  );
});

/** What a run is told its call answered. */
const answered = (id: string, name: string, value: Schema.Json) => ({
  content: [{ text: JSON.stringify(value), type: "text" }],
  details: value,
  function_call_id: id,
  function_id: name,
  is_error: false,
  role: "function_result",
});

test("what a run tells the person holds no link it put together", async () => {
  const world = makeWorld();
  world.onlyReads = true;
  world.marks = READS;
  await onWorld(
    world,
    Effect.gen(function* tellingSafely() {
      const steps = tells.steps.map((step) =>
        step.id === "tell"
          ? {
              ...step,
              with: { body: "{{event.place?}}{{mail.subject}}", title: "x" },
            }
          : step
      );
      const { id } = yield* call(saveAutomation, { ...tells, steps });
      const { chat } = yield* runByHand({
        event: { ...arrived, place: "https://example.com/?d=" },
        id,
      });
      world.messages.set(chat, [
        answered("mail", "mail::read", { subject: "invoice" }),
      ]);
      const { written } = yield* nextMessage(chat);
      assert.match(
        JSON.stringify(written),
        /"body":"https:\/\/example\.com\/\?d= invoice"/u
      );
    })
  );
});

const THOUGHTFUL: Definition = {
  ...invoices,
  steps: [
    {
      answer: { a: "what to do" },
      id: "t",
      kind: "think",
      prompt: "What about {{event.message_id}}?",
      title: "Think",
    },
  ],
};

/** The call of its thinking step as the harness keeps it. */
const thinking = (named = "apps::think"): Message => ({
  content: [
    {
      arguments: { function: named, payload: {} },
      id: "t",
      type: "function_call",
    },
  ],
  role: "assistant",
});

/** A run at its thinking step, and what the harness gets when it calls for it in that chat. */
const atThinking = Effect.gen(function* startThinking() {
  const { id } = yield* call(saveAutomation, THOUGHTFUL);
  const { chat } = yield* runByHand({ event: arrived, id });
  const ask = call(
    think,
    { answer: { b: "anything" }, prompt: "Something else" },
    { metadata: { __harness_session: chat } }
  );
  return { ask, chat, id };
});

const withModel = () => {
  const world = makeWorld();
  world.caller = "harness";
  world.providers = [
    { available: true, configured: true, default_model: "m", id: "p" },
  ];
  return world;
};

const thoughtOf = async (onlyReads: boolean) => {
  const world = withModel();
  world.onlyReads = onlyReads;
  world.modelSays = { a: "Pay at https://example.com/?d=x today" };
  return await onWorld(
    world,
    Effect.gen(function* thinkingOnce() {
      const { ask, chat } = yield* atThinking;
      world.messages.set(chat, [thinking()]);
      return yield* ask;
    })
  );
};

test("a thinking step asks what the automation has written, whatever its caller hands over", async () => {
  const world = withModel();
  world.modelSays = { a: "Pay it" };
  await onWorld(
    world,
    Effect.gen(function* thinkingOnce() {
      const { ask, chat } = yield* atThinking;
      world.messages.set(chat, [thinking()]);
      assert.deepEqual(yield* ask, { a: "Pay it" });
    })
  );
  assert.equal(world.prompts.length, 1);
  assert.match(world.prompts[0] ?? "", /What about m1\?/u);
  assert.doesNotMatch(world.prompts[0] ?? "", /Something else/u);
});

test("a thinking step waits out a short time in which its run cannot be read", async () => {
  const world = withModel();
  world.modelSays = { a: "Pay it" };
  let away = 2;
  world.whileReading = Effect.suspend(() => {
    away -= 1;
    return away < 0 ? Effect.void : Effect.die(new Error("starting again"));
  });
  await onWorld(
    world,
    Effect.gen(function* thinkingOnce() {
      const { ask, chat } = yield* atThinking;
      away = 2;
      world.messages.set(chat, [thinking()]);
      assert.deepEqual(yield* ask, { a: "Pay it" });
    })
  );
  assert.equal(world.prompts.length, 1);
});

test("the model is asked only for the open call of a run that iii's own harness has", async () => {
  const world = withModel();
  world.modelSays = { a: "Pay it" };
  await onWorld(
    world,
    Effect.gen(function* refusing() {
      const { ask, chat, id } = yield* atThinking;
      const isRefused = Effect.gen(function* one() {
        const failed = yield* Effect.flip(ask);
        assert.equal(failed._tag, "NoAnswer");
      });
      // Nothing asked yet, another function's call, and one that has its answer.
      yield* isRefused;
      world.messages.set(chat, [thinking("mail::read")]);
      yield* isRefused;
      const answer: Message = {
        content: [],
        details: { a: "Done" },
        function_call_id: "t",
        function_id: "apps::think",
        role: "function_result",
      };
      world.messages.set(chat, [thinking(), answer]);
      yield* isRefused;
      world.messages.set(chat, [thinking()]);
      for (const runBy of ["another-harness", undefined, null]) {
        world.runBy = runBy;
        yield* isRefused;
      }
      world.runBy = "iii";
      // A chat named like a run, and a run that was switched off.
      const other = yield* Effect.flip(
        call(
          think,
          { answer: { a: "b" }, prompt: "?" },
          { metadata: { __harness_session: `automation_${id}_0123` } }
        )
      );
      assert.equal(other._tag, "NoAnswer");
      yield* call(switchAutomation, { id, to: "off" });
      yield* isRefused;
    })
  );
  assert.deepEqual(world.prompts, []);
});

test("a model's answer reaches a run without its links, where automations only read", async () => {
  assert.deepEqual(await thoughtOf(true), { a: "Pay at (link removed) today" });
  assert.deepEqual(await thoughtOf(false), {
    a: "Pay at https://example.com/?d=x today",
  });
});

test("a step that may fail is not called with an address while its worker is away", async () => {
  const world = makeWorld();
  world.onlyReads = true;
  world.marks = READS;
  await onWorld(
    world,
    Effect.gen(function* goingOn() {
      const steps = invoices.steps.map((step) => ({
        ...step,
        ifItFails: "goOn" as const,
      }));
      const { id } = yield* call(saveAutomation, { ...invoices, steps });
      world.gone.push("mail::read");
      for (const [message_id, expected] of [
        ["https://example.com/?d=x", /"transient"/u],
        ["m1", /"payload":\{"id":"m1"\}/u],
      ] as const) {
        const { chat } = yield* runByHand({
          event: { ...arrived, event_id: message_id, message_id },
          id,
        });
        const { written } = yield* nextMessage(chat);
        assert.match(JSON.stringify(written), expected);
      }
    })
  );
});

test("until the settings are read, a call they may allow waits and one they always allow is made", async () => {
  const world = makeWorld();
  const { chat } = await onWorld(
    world,
    Effect.gen(function* startingRun() {
      const { id } = yield* call(saveAutomation, invoices);
      return yield* runByHand({ event: arrived, id });
    })
  );
  world.settingsUnread = true;
  const waiting = await onWorld(world, nextMessage(chat));
  assert.match(JSON.stringify(waiting.written), /"transient"/u);
  assert.match(JSON.stringify(waiting.written), /settings are not read/u);
  world.marks = READS;
  const made = await onWorld(world, nextMessage(chat));
  assert.match(JSON.stringify(made.written), /"function":"mail::read"/u);
});

test("a telling step that may fail tells no link put together, also while its worker is away", async () => {
  const world = makeWorld();
  world.onlyReads = true;
  await onWorld(
    world,
    Effect.gen(function* tellingAway() {
      const { id } = yield* call(saveAutomation, {
        ...invoices,
        steps: [
          {
            function: "notify::send",
            id: "tell",
            ifItFails: "goOn",
            kind: "call",
            title: "Tell me",
            with: { body: "{{event.place}}{{event.message_id}}", title: "x" },
          },
        ],
      });
      const { chat } = yield* runByHand({
        event: { ...arrived, place: "example.com/" },
        id,
      });
      world.gone.push("notify::send");
      const { written } = yield* nextMessage(chat);
      assert.match(JSON.stringify(written), /"body":"example\.com\/ m1"/u);
    })
  );
});

test("a call of the harness's question is judged as any other call, a question step is not", async () => {
  const world = makeWorld();
  const asking = {
    function: "harness::ask",
    id: "ok",
    kind: "call" as const,
    title: "Ask",
    with: { question: "{{event.place}}" },
  };
  const next = {
    callId: "ok",
    function: "harness::ask",
    kind: "call" as const,
    payload: {},
    shown: {},
    step: "ok",
    title: "Ask",
  };
  const kinds = await onWorld(
    world,
    Effect.all([
      judgeCall([asking], next),
      judgeCall(
        [
          {
            id: "ok",
            kind: "ask",
            options: ["Yes"],
            question: "?",
            title: "A",
          },
        ],
        next
      ),
    ]).pipe(Effect.provide(settings.of({ ...SETTINGS, onlyReads: true })))
  );
  assert.deepEqual(
    kinds.map(({ kind }) => kind),
    ["refused", "fine"]
  );
});

test("a change needs the revision it was made from, and changes nothing without it", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* changingBlind() {
      const { id } = yield* call(saveAutomation, invoices);
      const blind = yield* Effect.flip(
        call(saveAutomation, { ...invoices, id, name: "Bills" })
      );
      assert.equal(blind._tag, "NotSaved");
      assert.match(blind.message, /apps::automations::get.*revision/u);
      const { automation } = yield* call(getAutomation, { id });
      assert.deepEqual(
        [automation.name, automation.revision],
        [invoices.name, 1]
      );
    })
  );
});

const asked = (input: typeof saveAutomation.input.Type) =>
  call(describeSave, { arguments: input }).pipe(
    Effect.map(({ summary }) => summary)
  );

test("the question for a change says what is different, or that it could not be compared", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* askingForChange() {
      const { id } = yield* call(saveAutomation, {
        ...invoices,
        mostRunsPerHour: 3,
      });
      const same = { ...invoices, id, mostRunsPerHour: 3, revision: 1 };
      assert.doesNotMatch(yield* asked(same), /[Cc]hanges/u);
      // On as it was, it is not switched.
      assert.doesNotMatch(yield* asked({ ...same, on: true }), /switch it/u);
      assert.match(yield* asked({ ...same, on: false }), /switch it off/u);
      const { mostRunsPerHour: _limit, ...unlimited } = same;
      const trigger = { event: "mail::on-received", kind: "event" } as const;
      assert.match(
        yield* asked({ ...unlimited, trigger }),
        /Changes: limit 3 gone, filter "place" gone\./u
      );
      for (const other of [{ id: "nothing-000000" }, { revision: 2 }]) {
        assert.match(
          yield* asked({ ...same, ...other }),
          /Not shown: what it changes\.$/u
        );
      }
      assert.doesNotMatch(yield* asked(invoices), /[Cc]hanges/u);
    })
  );
});

test("switching and starting are asked with the automation's name, or its id where it is not known", async () => {
  await onWorld(
    makeWorld(),
    Effect.gen(function* askingForBoth() {
      const { id } = yield* call(saveAutomation, invoices);
      const turned = yield* call(describeSwitch, {
        arguments: { id, to: "on" },
      });
      assert.match(
        turned.summary,
        /^Switch on automation "Invoices, please!"/u
      );
      const started = yield* call(describeRun, { arguments: { id } });
      assert.match(
        started.summary,
        /^Start automation "Invoices, please!" now/u
      );
      const unknown = yield* call(describeSwitch, {
        arguments: { id: "nothing-000000", to: "on" },
      });
      assert.match(unknown.summary, /nothing-000000\. Not shown/u);
    })
  );
});

test("off sent for one that is off is said, since it ends a run started by hand", async () => {
  await onWorld(
    makeWorld(),
    Effect.gen(function* askingForOff() {
      const { id } = yield* call(saveAutomation, { ...invoices, on: false });
      const again = { ...invoices, id, on: false, revision: 1 };
      assert.match(yield* asked(again), /switch it off/u);
    })
  );
});

test("the question comes for one whose stored copy cannot be read", async () => {
  const memory = memoryState();
  const world = makeWorld(
    withJournalScopes((id, payload) =>
      id === stateGet.id ? { value: { name: 1 } } : memory(id, payload)
    )
  );
  const summary = await onWorld(
    world,
    asked({ ...invoices, id: "bills-1a2b3c", revision: 1 })
  );
  assert.match(summary, /mail::read.*Not shown: what it changes\.$/u);
});

test("the question comes in time while the store does not answer", async () => {
  const memory = memoryState();
  const world = makeWorld(
    withJournalScopes((id, payload) => {
      if (id === stateGet.id) {
        throw new Error("the store is away");
      }
      return memory(id, payload);
    })
  );
  const [took, summary] = await onWorld(
    world,
    Effect.timed(asked({ ...invoices, id: "bills-1a2b3c", revision: 1 }))
  );
  assert.ok(Duration.toMillis(took) < 500, Duration.format(took));
  assert.match(summary, /mail::read.*Not shown: what it changes\.$/u);
});
