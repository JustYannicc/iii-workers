import assert from "node:assert/strict";
import { test } from "node:test";

import { request } from "connect/contracts";
import { Effect, Layer } from "effect";
import { call, implement, serve, testLayer } from "iii-effect";
import type { MemoryState } from "iii-effect";
import { memoryState, stateGet } from "iii-effect/state";
import { deliver, NotRaised } from "messages/backend";
import type { BackendEvent } from "messages/backend";

import * as c from "../src/contracts.ts";
import { eventIdOf } from "../src/followed.ts";
import { functions } from "../src/functions.ts";
import { settings } from "../src/settings.ts";
import { message, ROOM, route } from "./stand-in.ts";

// The look against stand-ins of the workers around it: iii's state (in memory, shared between
// looks, so each look is also a restart), connect answering as Beeper Desktop would, and the hub's
// messages::backends::deliver answering as the hub does. Each look runs on a fresh worker.

type Event = typeof BackendEvent.Type;
type HubAnswer = "takes" | "refuses" | "may_have";
type BeeperMessage = ReturnType<typeof message>;

/** How the stand-in hub answers, and whether it is there at all. */
interface Hub {
  answer: HubAnswer;
  served: boolean;
}

const PAGE = 50;
const SECOND = 1000;

/** Beeper Desktop's message search, newest first, within dateAfter and dateBefore, paged. */
const search = (
  inbox: readonly BeeperMessage[],
  query: Record<string, string>
) => {
  const after =
    query.dateAfter === undefined
      ? Number.NEGATIVE_INFINITY
      : Date.parse(query.dateAfter);
  const before =
    query.dateBefore === undefined
      ? Number.POSITIVE_INFINITY
      : Date.parse(query.dateBefore);
  const within = inbox
    .filter((each) => {
      const at = Date.parse(each.timestamp);
      return at > after && at < before;
    })
    .toSorted((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
  const from = query.cursor === undefined ? 0 : Number(query.cursor);
  const items = within.slice(from, from + PAGE);
  const more = from + PAGE < within.length;
  return {
    hasMore: more,
    items,
    newestCursor: null,
    oldestCursor: more ? String(from + PAGE) : null,
  };
};

/** A world: what Beeper holds, how the hub answers, what it was handed, and iii's state. */
const world = (settings_: {
  readonly mostWaiting: number;
  readonly raiseAttempts: number;
}) => {
  const inbox: BeeperMessage[] = [
    message("old", "from before", "2026-01-01T00:00:00.000Z"),
  ];
  const handed: Event[] = [];
  const state: MemoryState = memoryState();
  const hub: Hub = {
    answer: "takes",
    served: true,
  };
  const connect = implement(request, (sent) =>
    Effect.sync(() => {
      const url = new URL(`http://beeper${sent.path}`);
      for (const [key, value] of Object.entries(sent.query ?? {})) {
        url.searchParams.set(key, value);
      }
      if (sent.path === "/v1/messages/search") {
        return {
          account: "work",
          body: search(inbox, Object.fromEntries(url.searchParams)),
          status: 200,
        };
      }
      const answer = route(sent.method, url);
      return {
        account: "work",
        body: "json" in answer ? answer.json : null,
        status: answer.status,
      };
    })
  );
  const standInHub = implement(deliver, ({ event }) => {
    if (hub.answer === "refuses") {
      return Effect.fail(
        new NotRaised({
          code: "function_not_found",
          event_id: event.event_id,
          landed: "no",
          reason: "the engine has no messages::on-message",
        })
      );
    }
    if (hub.answer === "may_have") {
      return Effect.fail(
        new NotRaised({
          code: "TIMEOUT",
          event_id: event.event_id,
          landed: "unknown",
          reason: "no answer in time",
        })
      );
    }
    handed.push(event);
    return Effect.succeed({ event_id: `beeper:${event.event_id}` });
  });
  const look = async () => {
    const served = hub.served
      ? serve(...functions, connect, standInHub)
      : serve(...functions, connect);
    const layer = served.pipe(
      Layer.provide(
        settings.of({
          events: false,
          mostAttachmentMegabytes: 1,
          pollSeconds: 15,
          ...settings_,
        })
      ),
      Layer.provideMerge(testLayer({ state }))
    );
    return await Effect.runPromise(
      call(c.look, {}).pipe(Effect.provide(layer))
    );
  };
  const record = async () =>
    await Effect.runPromise(
      call(stateGet, { key: "events", scope: "messages-beeper" }).pipe(
        Effect.provide(testLayer({ state }))
      )
    );
  /** Messages sent from now on, one a second, after the starting point. */
  const arrive = (count: number, prefix = "n") => {
    const start = Date.now() + 60 * SECOND + inbox.length * SECOND;
    for (let index = 0; index < count; index += 1) {
      inbox.push(
        message(
          `${prefix}${index}`,
          `a private hello ${index}`,
          new Date(start + index * SECOND).toISOString()
        )
      );
    }
  };
  return { arrive, handed, hub, inbox, look, record };
};

const defaults = { mostWaiting: 100, raiseAttempts: 3 };

type World = ReturnType<typeof world>;
type Looked = Awaited<ReturnType<World["look"]>>;

/** `count` looks, one after another as the timer runs them. */
const looks = async (w: World, count: number): Promise<Looked[]> => {
  if (count === 0) {
    return [];
  }
  const result = await w.look();
  return [result, ...(await looks(w, count - 1))];
};

/** Looks one after another until `done` says so, at most `most`; what each look answered. */
const looksUntil = async (
  w: World,
  done: (last: Looked) => boolean,
  most: number
): Promise<Looked[]> => {
  const result = await w.look();
  return done(result) || most <= 1
    ? [result]
    : [result, ...(await looksUntil(w, done, most - 1))];
};

await test("the first look is the starting point; then each new message is raised once, ids only", async () => {
  const w = world(defaults);
  const first = await w.look();
  assert.equal(first.first, true);
  assert.equal(first.raised, 0);
  assert.deepEqual(w.handed, []);

  w.arrive(1);
  const second = await w.look();
  assert.deepEqual([second.new, second.raised, second.waiting], [1, 1, 0]);
  assert.deepEqual(second.codes, []);
  assert.deepEqual(w.handed, [
    {
      account: "whatsapp",
      chat: ROOM,
      event_id: eventIdOf(ROOM, "n0"),
      from_me: false,
      kind: "new",
      message_id: "n0",
      network: "WhatsApp",
      sent_at: w.inbox[1]?.timestamp,
    },
  ]);
  const payload = JSON.stringify(w.handed);
  assert.ok(!payload.includes("a private hello"));
  assert.ok(!payload.includes("Ada"));

  const third = await w.look();
  assert.deepEqual([third.new, third.raised], [0, 0]);
  assert.equal(w.handed.length, 1);
});

await test("a restart neither raises again what was recorded nor loses where it got to", async () => {
  const w = world(defaults);
  await w.look();
  w.arrive(2);
  await w.look();
  assert.equal(w.handed.length, 2);
  // Each look runs on a fresh worker over the same state: the next one is a restart.
  w.arrive(1, "later");
  const after = await w.look();
  assert.deepEqual([after.new, after.raised], [1, 1]);
  assert.deepEqual(
    w.handed.map((each) => each.message_id),
    ["n0", "n1", "later0"]
  );
});

await test("a raise the engine refuses gives its attempt back and is raised again at the next look", async () => {
  const w = world(defaults);
  await w.look();
  w.arrive(1);
  w.hub.served = false;
  // More looks than raiseAttempts: a refusal never counts, so it is never given up.
  for (const refused of await looks(w, 4)) {
    assert.deepEqual(refused.codes, ["not_raised"]);
    assert.equal(refused.waiting, 1);
  }
  w.hub.served = true;
  w.hub.answer = "refuses";
  const byHub = await w.look();
  assert.deepEqual([byHub.raised, byHub.waiting], [0, 1]);
  const stored = JSON.stringify(await w.record());
  assert.match(stored, /"attempts":0/u);

  w.hub.answer = "takes";
  const taken = await w.look();
  assert.deepEqual([taken.raised, taken.waiting, taken.given_up], [1, 0, []]);
  assert.deepEqual(
    w.handed.map((each) => each.message_id),
    ["n0"]
  );
});

await test("a raise that may have landed counts, and after raiseAttempts the event is given up", async () => {
  const w = world({ mostWaiting: 100, raiseAttempts: 2 });
  await w.look();
  w.arrive(1);
  w.hub.answer = "may_have";
  const once = await w.look();
  const twice = await w.look();
  assert.deepEqual([once.codes, twice.codes], [["not_raised"], ["not_raised"]]);
  w.hub.answer = "takes";
  const given = await w.look();
  assert.deepEqual(given.codes, ["gave_up"]);
  assert.deepEqual(given.given_up, [eventIdOf(ROOM, "n0")]);
  assert.deepEqual([given.raised, given.waiting], [0, 0]);
  assert.match(JSON.stringify(await w.record()), /"given_up":\["new\//u);
  const later = await w.look();
  assert.deepEqual([later.raised, later.given_up], [0, []]);
  assert.deepEqual(w.handed, []);
});

await test("a busy stretch over more pages than one look reads is passed on whole, oldest first", async () => {
  const w = world(defaults);
  await w.look();
  // Twelve pages: more than a look reads, more than may wait at once.
  w.arrive(600);
  const answered = await looksUntil(
    w,
    (last) => last.new === 0 && last.waiting === 0 && w.handed.length === 600,
    40
  );
  assert.equal(w.handed.length, 600, `not done after ${answered.length} looks`);
  const ids = w.handed.map((each) => each.message_id);
  assert.equal(new Set(ids).size, 600);
  assert.deepEqual(
    ids,
    Array.from({ length: 600 }, (_, index) => `n${index}`)
  );
  assert.ok(!answered.some((each) => each.codes.includes("cut_short")));
});

await test("with mostWaiting events waiting, a look leaves newer messages in Beeper for later", async () => {
  const w = world({ mostWaiting: 2, raiseAttempts: 5 });
  await w.look();
  w.arrive(5);
  w.hub.served = false;
  const full = await w.look();
  assert.deepEqual([full.new, full.waiting], [2, 2]);
  assert.ok(full.codes.includes("full"));
  w.hub.served = true;
  await looksUntil(w, () => w.handed.length === 5, 10);
  assert.deepEqual(
    w.handed.map((each) => each.message_id),
    ["n0", "n1", "n2", "n3", "n4"]
  );
});
