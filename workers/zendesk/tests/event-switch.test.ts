// The switch of the ticket event: off nobody hears it, Zendesk is asked nothing and nothing is kept;
// on it works as in events.test.ts; and what a turn of it does to who listens.
import assert from "node:assert/strict";
import { setImmediate as nextTurn } from "node:timers/promises";

import { Effect, Schema } from "effect";
import { call, isObserved, memoryState, observe, waitFor } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { ticketChanged } from "../src/contracts.ts";
import { SWITCHED_OFF } from "../src/event-switch.ts";
import { ticketEvents } from "../src/events.ts";
import { settings } from "../src/settings.ts";
import { eventsWorld } from "./events-world.ts";
import type { WorldOptions } from "./events-world.ts";

const LISTENER = "listener::ticket-changed";
const ON = { reportTicketChanges: true };
const OFF = { reportTicketChanges: false };

const world = (options: WorldOptions) => {
  const made = eventsWorld(options);
  onTestFinished(made.dispose);
  return made;
};
type World = ReturnType<typeof world>;

const tryToObserve = async ({ run }: World) =>
  await run(Effect.scoped(Effect.result(observe(ticketChanged, LISTENER))));

/** What is kept for the event, whichever account's, its locks included. */
const keysOf = ({ state }: World) =>
  ["changes", "changes-looking"].flatMap((scope) => {
    const answer: unknown = state("state::list_keys", { scope })?.value;
    return Schema.decodeUnknownSync(
      Schema.Struct({ keys: Schema.Array(Schema.String) })
    )(answer).keys.filter((key) => key.startsWith("zendesk::"));
  });
/** Waits until the worker's own answer to `check` is yes. */
const until = async (
  { run }: World,
  what: string,
  check: Effect.Effect<boolean, never, IIIWorker>
) => {
  await run(
    Effect.gen(function* waitUntil() {
      const context = yield* Effect.context<IIIWorker>();
      yield* waitFor(what, Effect.provide(check, context));
    })
  );
};
const untilNothingIsKept = async (one: World) => {
  await one.run(
    waitFor("nothing to be kept", () => {
      // The next deletion is a minute off.
      one.ring();
      return keysOf(one).length === 0;
    })
  );
};

test("the event is off until somebody turns it on", () => {
  const { reportTicketChanges } = Schema.decodeUnknownSync(settings.schema)({});
  assert.equal(reportTicketChanges, false);
});

test("off: an observer is refused with the sentence, and Zendesk is asked nothing, by hand or by the clock", async () => {
  const one = world({ rings: 60, stored: () => OFF });
  one.add("work").create();
  const refused = await tryToObserve(one);
  assert.ok(refused._tag === "Failure");
  assert.deepEqual(
    [refused.failure.code, refused.failure.message],
    [SWITCHED_OFF.code, SWITCHED_OFF.message]
  );
  assert.match(SWITCHED_OFF.message, /Report ticket changes/u);
  const byHand = await one.look();
  assert.deepEqual([byHand.emitted, byHand.looks], [0, []]);
  // As the worker's own clock asks.
  await one.run(call(ticketEvents.spec, { due_only: true }));
  assert.deepEqual(one.sent, []);
  assert.deepEqual(keysOf(one), []);
});

test("on: an observer is taken, and the clock asks Zendesk", async () => {
  const one = world({ rings: 60, stored: () => ON });
  one.add("work").create();
  const taken = await tryToObserve(one);
  assert.equal(taken._tag, "Success");
  await one.run(waitFor("the clock to ask", () => one.sent.length > 0));
});

test("switched off: who listens is dropped with the sentence, nothing more is asked, and nothing stays kept", async () => {
  let stored = ON;
  const one = world({ stored: () => stored });
  const zendesk = one.add("work");
  zendesk.create(60);
  await one.look();
  zendesk.create();
  await one.later();
  assert.equal(one.take().length, 1);
  assert.ok(keysOf(one).length > 0);

  assert.equal(await one.run(isObserved(ticketChanged)), true);
  stored = OFF;
  await one.configured();
  await until(
    one,
    "who listens to be dropped",
    isObserved(ticketChanged).pipe(Effect.map((observed) => !observed))
  );
  await untilNothingIsKept(one);
  zendesk.create();
  one.sent.length = 0;
  await one.later();
  assert.deepEqual([one.sent, one.take(), keysOf(one)], [[], [], []]);
  const refused = await tryToObserve(one);
  assert.equal(refused._tag, "Failure");

  // On again: from now, not from where it stood.
  stored = ON;
  await one.configured();
  await until(
    one,
    "an observer to be taken",
    Effect.scoped(Effect.result(observe(ticketChanged, LISTENER))).pipe(
      Effect.map(({ _tag }) => _tag === "Success")
    )
  );
  await one.later();
  assert.deepEqual(one.take(), []);
  const next = zendesk.create();
  await one.later();
  assert.deepEqual(
    one.take().map(({ ticket_id }) => ticket_id),
    [next.id]
  );
});

test("switched off in the middle of a check: the next account is not asked, and what the check still wrote goes", async () => {
  let stored = ON;
  const one: World = world({
    meanwhile: async () => {
      if (stored === ON) {
        one.stateCalls.length = 0;
        stored = OFF;
        await one.configured();
        // What is there is looked up before Zendesk answers the check under way.
        await one.run(
          waitFor("what is kept to be looked up", () =>
            one.stateCalls.some(
              (each) =>
                each.includes("state::list_keys") &&
                each.includes("changes-looking")
            )
          )
        );
      }
    },
    stored: () => stored,
  });
  one.add("work").create(60);
  one.add("home").create(60);
  await one.look();
  assert.deepEqual(
    one.sent.map(({ account }) => account),
    ["work"]
  );
  // The first deletion came before the check took the second account's lock.
  assert.ok(keysOf(one).some((key) => key.endsWith("/home")));
  await untilNothingIsKept(one);
});

const KEY = "zendesk::on-ticket-changed/work";
/** Enough of the process's turns for everything under way to go as far as it can. */
const settle = async () => {
  for (let turn = 0; turn < 200; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after another.
    await nextTurn();
  }
};

test("turned off between the two records of a first check: neither stays", async () => {
  let stored = ON;
  const one: World = world({
    onState: ({ functionId, key }) =>
      functionId === "state::compare-and-set" &&
      key === `${KEY}#due` &&
      stored === ON
        ? {
            // The list is written, the bookmark not yet.
            after: async () => {
              stored = OFF;
              await one.configured();
              await settle();
            },
          }
        : undefined,
    stored: () => stored,
  });
  one.add("work").create(60);
  await one.look();
  await untilNothingIsKept(one);
});

test("turned off and on again during a check: what it kept goes before anybody is let in", async () => {
  let stored = ON;
  const { promise: answered, resolve: answer } =
    Promise.withResolvers<undefined>();
  const { promise: asked, resolve: ask } = Promise.withResolvers<undefined>();
  const one: World = world({
    meanwhile: async () => {
      ask(undefined);
      await answered;
    },
    stored: () => stored,
  });
  const zendesk = one.add("work");
  zendesk.create(60);
  await until(one, "the event to be served", isObserved(ticketChanged));
  const check = one.look();
  await asked;
  stored = OFF;
  await one.configured();
  await settle();
  stored = ON;
  await one.configured();
  await settle();
  assert.equal(await one.run(isObserved(ticketChanged)), false);
  answer(undefined);
  await check;
  await until(one, "observers to be let in", isObserved(ticketChanged));
  assert.deepEqual(keysOf(one), []);
  await one.later();
  const next = zendesk.create();
  const { codes = [] } = await one.later();
  assert.ok(!codes.includes("record_unreadable"));
  assert.deepEqual(
    one.take().map(({ ticket_id }) => ticket_id),
    [next.id]
  );
});

test("turned off, the bookmark is deleted before what waits behind it, and again when state failed", async () => {
  let stored = ON;
  let fails = 1;
  const deleted: string[] = [];
  const one: World = world({
    onState: ({ functionId, key }) => {
      const isDeletion = functionId === "state::delete";
      const isFailing = isDeletion && fails > 0;
      if (isFailing) {
        fails -= 1;
      } else if (isDeletion) {
        deleted.push(key);
      }
      return isFailing ? { fails: true } : undefined;
    },
    stored: () => stored,
  });
  one.add("work").create(60);
  await one.look();
  stored = OFF;
  await one.configured();
  await settle();
  assert.ok(keysOf(one).length > 0);
  one.ring();
  await untilNothingIsKept(one);
  assert.deepEqual(deleted.slice(0, 2), [KEY, `${KEY}#due`]);
});

test("turned off, a lock left by a copy that died goes once its lease is over", async () => {
  let stored = ON;
  const one: World = world({ stored: () => stored });
  one.add("work").create(60);
  await one.look();
  const lease = Date.now() + 300;
  one.state("state::set", {
    key: KEY,
    scope: "changes-looking",
    value: { holder: "a copy that died", until: lease },
  });
  stored = OFF;
  await one.configured();
  await untilNothingIsKept(one);
  assert.ok(Date.now() >= lease);
});

test("a restart that finds the event on keeps where the reading stood", async () => {
  const state = memoryState();
  const first = world({ state, stored: () => ON });
  const tickets = first.add("work");
  tickets.create(60);
  await first.look();
  await settle();
  const before = keysOf(first);
  await first.dispose();
  const second = world({ state, stored: () => ON });
  second.add("work");
  await until(second, "observers to be let in", isObserved(ticketChanged));
  await settle();
  assert.deepEqual(keysOf(second), before);
  assert.ok(before.length > 0);
});

test("off, the poll asks nothing though observers were let in, by hand or as the clock asks", async () => {
  const off = world({ hookless: true, stored: () => OFF });
  off.add("work").create();
  const taken = await tryToObserve(off);
  assert.equal(taken._tag, "Success");
  await off.look();
  await off.run(call(ticketEvents.spec, { due_only: true }));
  assert.deepEqual([off.sent, keysOf(off)], [[], []]);
});

test("switched off during a check, the poll itself leaves out the accounts still to come", async () => {
  let stored = ON;
  const turned: World = world({
    hookless: true,
    meanwhile: async () => {
      stored = OFF;
      await turned.configured();
    },
    stored: () => stored,
  });
  turned.add("work").create();
  turned.add("home").create();
  // Read before the check, which would else begin on the defaults.
  await turned.configured();
  await turned.look();
  assert.deepEqual(
    turned.sent.map(({ account }) => account),
    ["work"]
  );
});

test("while the settings cannot be read the event is not decided on: it is served once they are", async () => {
  let reads = 0;
  const one = world({
    rings: 60,
    stored: () => {
      reads += 1;
      return reads < 4 ? undefined : ON;
    },
  });
  one.add("work").create();
  // Begun before the settings answered; with the defaults it would have been off.
  await one.look();
  assert.equal(one.sent.length, 1);
});
