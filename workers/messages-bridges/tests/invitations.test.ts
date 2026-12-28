// A bridge invites this worker into each chat's room; the worker accepts by itself, and only then
// can the chat be read. Against the stand-in homeserver, which invites as a bridge's bot does and
// gives a room's content only to who is in it. Times are the test clock's.
import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { call, eventText } from "iii-effect";
import { stateSet, stateSwap } from "iii-effect/state";
import { test, vi } from "vitest";

import * as c from "../src/contracts.ts";
import { events } from "../src/events.ts";
import { reportHealth } from "../src/health.ts";
import { SCOPE } from "../src/raising.ts";
import { ROOMS_KEY } from "../src/rooms-noted.ts";
import { LOGIN, PHONE } from "./bridge.ts";
import {
  ALICE,
  BOT,
  GROUP,
  MANAGEMENT,
  ROOM,
  SERVER,
  SPACE,
} from "./homeserver.ts";
import { world } from "./world.ts";
import type { World } from "./world.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;
/** When the account was signed in, days before the worker first looks at START. */
const KEPT = Date.parse("2026-12-01T00:00:00.000Z");
const START = KEPT + 10 * DAY;
const text = (body: string) => ({ body, msgtype: "m.text" });

/** An account signed in days ago whose bridge's invitations nobody answered. */
const waiting = async (given: Parameters<typeof world>[0] = {}) => {
  const w = await world({ invited: true, receiver: LOGIN, ...given });
  w.hs.longPoll.on = false;
  w.wa.logins.push({
    id: LOGIN,
    name: PHONE,
    state: { state_event: "CONNECTED" },
  });
  await w.keep("main", LOGIN, "whatsapp", new Date(KEPT).toISOString());
  return w;
};

const at = async <A, E>(
  w: World,
  time: number,
  effect: Effect.Effect<A, E, Layer.Success<ReturnType<World["layer"]>>>,
  caller = "messages"
) => {
  const result = await Effect.runPromise(
    Effect.result(
      TestClock.setTime(time).pipe(
        Effect.andThen(effect),
        Effect.provide(Layer.provideMerge(w.layer(caller), TestClock.layer()))
      )
    )
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success;
};

const lookAt = async (
  w: World,
  time: number,
  input: typeof c.look.input.Type = {}
) => await at(w, time, call(c.look, input));
const chatIds = async (w: World) => {
  const { chats } = await at(w, START, call(c.chats, { limit: 100 }));
  return chats.map((each) => each.id).toSorted();
};
const waitingRooms = async (w: World) => {
  const checked = await at(w, START, call(c.accountCheck, {}), "iii-cli:call");
  return checked.waiting_rooms;
};
/** One after another, as the worker's timer runs its looks. */
const inTurn = async <A, B>(
  items: readonly A[],
  run: (item: A) => Promise<B>
) =>
  await Effect.runPromise(
    Effect.all(items.map((item) => Effect.promise(async () => await run(item))))
  );
const writes = (w: World) =>
  w.hs.recorded.filter((each) => each.method !== "GET");
const triesOf = (w: World, room: string) =>
  writes(w).filter((each) => each.path.includes(encodeURIComponent(room)))
    .length;

test("chats nobody could read are read after one look, and the bridge's space and management room are no chats", async () => {
  const w = await waiting();
  assert.deepEqual(await chatIds(w), []);
  // Connected, and yet no chat can be read: the account check says so.
  assert.deepEqual(await waitingRooms(w), {
    networks: [{ network: "whatsapp", rooms: 3 }],
    unchecked: [],
  });
  await lookAt(w, START);
  assert.deepEqual(await chatIds(w), [ROOM, GROUP].toSorted());
  assert.equal(w.hs.isJoined(MANAGEMENT), true);
  assert.equal(w.hs.isJoined(SPACE), false);
  assert.deepEqual(await waitingRooms(w), { networks: [], unchecked: [] });
});

test("a space that was joined some other way is still no chat", async () => {
  const w = await waiting();
  await lookAt(w, START);
  const own = w.hs
    .stateOf(SPACE)
    .find((each) => each.content.membership === "invite");
  assert.ok(own);
  own.content = { membership: "join" };
  assert.equal(w.hs.isJoined(SPACE), true);
  assert.deepEqual(await chatIds(w), [ROOM, GROUP].toSorted());
});

test("accepting is only this account's member event, marked so that the bridge drops it: no receipt, no typing, nothing else", async () => {
  const w = await waiting({ secondBridge: true });
  const signal = `!signal:${SERVER}`;
  w.hs.portal(signal, "s", "elsewhere", `@signalbot:${SERVER}`);
  await lookAt(w, START);
  await lookAt(w, START + MINUTE);
  assert.equal(w.hs.isJoined(signal), true);
  assert.deepEqual(w.hs.seenByBridge, []);
  const sent = writes(w);
  assert.equal(sent.length, 4);
  for (const each of sent) {
    assert.equal(each.method, "PUT");
    assert.match(each.path, /\/state\/m\.room\.member\/[^/]+$/u);
  }
  assert.deepEqual(
    sent.find((each) => each.path.includes(encodeURIComponent(signal)))?.body,
    {
      displayname: "iii",
      "fi.mau.double_puppet_source": "mautrix-signal",
      membership: "join",
    }
  );
});

test("only a configured bridge's bot or ghosts on this homeserver are answered; every other invitation stays as it is", async () => {
  const w = await waiting();
  const strangers = [
    `@mallory:${SERVER}`,
    "@whatsappbot:elsewhere.example",
    `@whatsappbot2:${SERVER}`,
    `@whatsapp:${SERVER}`,
    // A bridge this worker is not configured with.
    `@signalbot:${SERVER}`,
  ];
  for (const [index, sender] of strangers.entries()) {
    w.hs.portal(`!stranger${index}:${SERVER}`, LOGIN, "stranger", sender);
  }
  const byGhost = `!ghost:${SERVER}`;
  w.hs.portal(byGhost, LOGIN, "added by someone", ALICE);
  await lookAt(w, START);
  await lookAt(w, START + MINUTE);
  assert.equal(w.hs.isJoined(byGhost), true);
  for (const index of strangers.keys()) {
    assert.equal(triesOf(w, `!stranger${index}:${SERVER}`), 0);
  }
});

for (const recent of [false, true]) {
  const how = recent ? "its recent history" : "only what is new";
  test(`what came while nobody could read a chat is listed and not raised, on a homeserver that answers a join with ${how}`, async () => {
    const w = await waiting();
    w.hs.joins.recent = recent;
    // The worker has looked for days, its token past the invitations it did not answer.
    for (const room of [ROOM, GROUP]) {
      w.hs.refusedJoins.set(room, { error: "Not now", status: 500 });
    }
    await lookAt(w, START - 3 * DAY);
    const old = w.hs.arriveAt(START - 2 * DAY, ROOM, ALICE, text("days old"));
    await lookAt(w, START - 2 * DAY + SECOND);
    w.hs.refusedJoins.clear();
    w.restart();
    const accepting = await lookAt(w, START);
    const after = await lookAt(w, START + SECOND);
    assert.deepEqual(
      [accepting.raised, after.raised, accepting.codes, after.codes],
      [0, 0, [], []]
    );
    const { messages } = await at(w, START, call(c.list, { chat: ROOM }));
    assert.deepEqual(
      messages.map((each) => each.id),
      [old.event_id]
    );
    const fresh = w.hs.arriveAt(START + MINUTE, ROOM, ALICE, text("new"));
    await lookAt(w, START + MINUTE + SECOND);
    assert.deepEqual(
      w.handed.map((each) => each.message_id),
      [fresh.event_id]
    );
  });

  for (const down of [false, true]) {
    const when = down ? "while the worker is down" : "while the worker runs";
    test(`a new chat's first message, come with its invitation ${when}, is raised once, on a homeserver that answers a join with ${how}`, async () => {
      const w = await waiting();
      w.hs.joins.recent = recent;
      await lookAt(w, START);
      await lookAt(w, START + SECOND);
      const room = `!new:${SERVER}`;
      w.hs.portal(room, LOGIN, "someone new");
      const hello = w.hs.arriveAt(START + MINUTE, room, ALICE, text("hello"));
      if (down) {
        w.restart();
      }
      const looked = await lookAt(w, START + 10 * MINUTE);
      assert.deepEqual([looked.raised, looked.codes], [1, []]);
      const again = await lookAt(w, START + 11 * MINUTE);
      assert.deepEqual([again.raised, again.codes], [0, []]);
      assert.deepEqual(
        w.handed.map((each) => each.message_id),
        [hello.event_id]
      );
    });
  }
}

test("a new chat with more messages than one answer holds says it was cut short", async () => {
  const w = await waiting({ settings: { mostWaiting: 1000 } });
  await lookAt(w, START);
  const room = `!busy:${SERVER}`;
  w.hs.portal(room, LOGIN, "busy");
  for (let i = 0; i < 101; i += 1) {
    w.hs.arriveAt(START + MINUTE + i, room, ALICE, text("one of many"));
  }
  const looked = await lookAt(w, START + 2 * MINUTE);
  // The hundredth of the newest events is the join itself.
  assert.deepEqual([looked.new, looked.codes], [99, ["cut_short"]]);
});

test("a refused invitation waits longer each time and holds up neither the other chats nor the look", async () => {
  const w = await waiting();
  w.hs.refusedJoins.set(ROOM, {
    errcode: "M_FORBIDDEN",
    error: "The room is gone",
    status: 403,
  });
  await lookAt(w, START);
  assert.equal(w.hs.isJoined(GROUP), true);
  const fresh = w.hs.arriveAt(START + SECOND, GROUP, ALICE, text("hi"));
  // Tried at 0, 30 and 90 seconds, and not in between.
  const tries = await inTurn([2, 29, 31, 60, 90, 92, 200], async (seconds) => {
    await lookAt(w, START + seconds * SECOND);
    return triesOf(w, ROOM);
  });
  assert.deepEqual(tries, [1, 1, 2, 2, 2, 3, 3]);
  assert.deepEqual(
    w.handed.map((each) => each.message_id),
    [fresh.event_id]
  );
  const said = eventText(w.events);
  assert.match(said, /"invitations_refused":1/u);
  assert.match(said, /"invitations_waiting":1/u);
  assert.match(said, /cannot be read yet/u);
  for (const kept of [ROOM, "!alice", "Alice", LOGIN, "The room is gone"]) {
    assert.ok(!said.includes(kept), `${kept} is on a wide event`);
  }
  w.hs.refusedJoins.clear();
  await lookAt(w, START + 10 * MINUTE);
  assert.deepEqual(await chatIds(w), [ROOM, GROUP].toSorted());
});

test("a homeserver that asks for a pause gets it, for every invitation", async () => {
  const w = await waiting();
  const limit = {
    errcode: "M_LIMIT_EXCEEDED",
    error: "Slow down",
    retry_after_ms: 2 * MINUTE,
    status: 429,
  };
  for (const room of [ROOM, GROUP, MANAGEMENT]) {
    w.hs.refusedJoins.set(room, limit);
  }
  await lookAt(w, START);
  const asked = writes(w).length;
  w.hs.refusedJoins.clear();
  w.hs.portal(`!later:${SERVER}`, LOGIN, "later");
  await lookAt(w, START + MINUTE);
  assert.equal(writes(w).length, asked);
  await lookAt(w, START + 3 * MINUTE);
  const read = await chatIds(w);
  assert.equal(read.length, 3);
});

test("172 invitations are accepted over a few looks, a few at a time; then a look costs one request again, and nothing is ever sent or marked as read", async () => {
  const w = await waiting();
  for (let i = 0; i < 169; i += 1) {
    const room = `!many${i}:${SERVER}`;
    w.hs.portal(room, LOGIN, `chat ${i}`);
    w.hs.arriveAt(START - DAY + i, room, ALICE, text("from before"));
  }
  const perLook = await inTurn([0, 1, 2, 3, 4, 5, 6, 7], async (second) => {
    const already = writes(w).length;
    await lookAt(w, START + second * SECOND);
    return writes(w).length - already;
  });
  assert.deepEqual(perLook, [25, 25, 25, 25, 25, 25, 22, 0]);
  assert.ok(w.hs.joins.most <= 4, `${w.hs.joins.most} at once`);
  await lookAt(w, START + MINUTE);
  const before = w.hs.recorded.length;
  await lookAt(w, START + 2 * MINUTE);
  assert.equal(w.hs.recorded.length - before, 1);
  // What comes next in rooms just joined: they are listed and read, and a new message is raised.
  const room = `!many7:${SERVER}`;
  const fresh = w.hs.arriveAt(START + 3 * MINUTE, room, ALICE, text("new"));
  await lookAt(w, START + 3 * MINUTE + SECOND);
  const read = await chatIds(w);
  assert.equal(read.length, 100);
  await at(w, START + 4 * MINUTE, call(c.list, { chat: room }));
  assert.deepEqual(
    w.handed.map((each) => each.message_id),
    [fresh.event_id]
  );
  // In all of that, every write was a join the bridge drops: no receipt, no read marker, no typing.
  // And no sync showed the account online.
  assert.equal(writes(w).length, 172);
  assert.ok(
    writes(w).every((each) =>
      /^\/_matrix\/client\/v3\/rooms\/[^/]+\/state\/m\.room\.member\//u.test(
        each.path
      )
    )
  );
  assert.deepEqual(w.hs.seenByBridge, []);
  assert.deepEqual(
    [
      ...new Set(
        w.hs.recorded
          .filter((each) => each.path.endsWith("/sync"))
          .map((each) => each.query.set_presence)
      ),
    ],
    ["offline"]
  );
});

test("a room this account was removed from is joined again only on a new invitation", async () => {
  const w = await waiting();
  await lookAt(w, START);
  const joinedOnce = triesOf(w, ROOM);
  w.hs.setMembership(ROOM, "leave");
  await lookAt(w, START + MINUTE);
  w.restart();
  await lookAt(w, START + 2 * MINUTE);
  assert.equal(triesOf(w, ROOM), joinedOnce);
  assert.deepEqual(await chatIds(w), [GROUP]);
  w.hs.setMembership(ROOM, "invite", BOT);
  await lookAt(w, START + 3 * MINUTE);
  assert.deepEqual(await chatIds(w), [ROOM, GROUP].toSorted());
});

test("an invitation taken back before it could be accepted is not tried again", async () => {
  const w = await waiting();
  w.hs.refusedJoins.set(ROOM, { error: "Not now", status: 500 });
  await lookAt(w, START);
  w.hs.setMembership(ROOM, "leave");
  await lookAt(w, START + SECOND);
  await lookAt(w, START + 60 * MINUTE);
  assert.equal(triesOf(w, ROOM), 1);
});

test("with new messages not passed on, invitations are accepted all the same and nothing is raised", async () => {
  const w = await waiting();
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* running() {
        yield* Layer.build(events);
        yield* Effect.promise(
          async () => await Promise.all([ROOM, GROUP].map(w.hs.whenJoined))
        );
      })
    ).pipe(
      // On the real clock: closing lets the look finish, and looks by the clock whether it has.
      Effect.provide(w.layer("messages"))
    )
  );
  assert.deepEqual(w.handed, []);
  assert.deepEqual(await chatIds(w), [ROOM, GROUP].toSorted());
});

/** As a version that answered no invitation left it: looking for days, and nothing noted of rooms. */
const fromBefore = async (recent: boolean) => {
  const w = await waiting();
  w.hs.joins.recent = recent;
  const later = { error: "Not now", status: 500 };
  for (const room of [ROOM, GROUP, MANAGEMENT]) {
    w.hs.refusedJoins.set(room, later);
  }
  await lookAt(w, START - 3 * DAY);
  w.hs.arriveAt(START - 2 * DAY, ROOM, ALICE, text("days old"));
  await lookAt(w, START - DAY);
  await at(
    w,
    START,
    call(stateSet, { key: ROOMS_KEY, scope: SCOPE, value: null })
  );
  w.hs.refusedJoins.clear();
  w.restart();
  return w;
};

for (const recent of [false, true]) {
  const how = recent ? "its recent history" : "only what is new";

  test(`stopped between the join and noting the look, what was old stays old, on a homeserver that answers a join with ${how}`, async () => {
    const w = await fromBefore(recent);
    w.hs.arriveAt(START - MINUTE, ROOM, ALICE, text("before the join"));
    // The rooms are joined, and the look's own record is never written.
    w.stateDown.add(stateSwap.id);
    await lookAt(w, START);
    assert.equal(w.hs.isJoined(ROOM), true);
    w.stateDown.clear();
    w.restart();
    await lookAt(w, START + MINUTE);
    await lookAt(w, START + 2 * MINUTE);
    assert.equal(w.handed.length, 0);
    const fresh = w.hs.arriveAt(START + 3 * MINUTE, ROOM, ALICE, text("new"));
    await lookAt(w, START + 4 * MINUTE);
    assert.deepEqual(
      w.handed.map((each) => each.message_id),
      [fresh.event_id]
    );
  });

  test(`accepted only on the second try, after a restart, what was old stays old, on a homeserver that answers a join with ${how}`, async () => {
    const w = await fromBefore(recent);
    w.hs.refusedJoins.set(ROOM, { error: "Not now", status: 500 });
    await lookAt(w, START);
    // The bridge invites again while the first invitation still waits.
    w.hs.setMembership(ROOM, "invite");
    await lookAt(w, START + SECOND);
    w.restart();
    w.hs.setMembership(ROOM, "invite");
    w.hs.refusedJoins.clear();
    await lookAt(w, START + MINUTE);
    await lookAt(w, START + 2 * MINUTE);
    assert.equal(w.hs.isJoined(ROOM), true);
    assert.equal(w.handed.length, 0);
  });

  for (const restarted of [false, true]) {
    const when = restarted ? "after a restart" : "by the same process";
    test(`a new chat accepted only on the second try ${when} still has its first message raised once, on a homeserver that answers a join with ${how}`, async () => {
      const w = await waiting();
      w.hs.joins.recent = recent;
      await lookAt(w, START);
      const room = `!new:${SERVER}`;
      w.hs.portal(room, LOGIN, "someone new");
      const hello = w.hs.arriveAt(START + MINUTE, room, ALICE, text("hello"));
      w.hs.refusedJoins.set(room, { error: "Not now", status: 500 });
      await lookAt(w, START + 2 * MINUTE);
      // Something else moves the token past the invitation.
      const other = w.hs.arriveAt(START + 2 * MINUTE, GROUP, ALICE, text("hi"));
      await lookAt(w, START + 2 * MINUTE + SECOND);
      w.hs.refusedJoins.clear();
      if (restarted) {
        w.restart();
      }
      await lookAt(w, START + 5 * MINUTE);
      await lookAt(w, START + 6 * MINUTE);
      w.restart();
      const reply = w.hs.arriveAt(START + 7 * MINUTE, room, ALICE, text("?"));
      const last = await lookAt(w, START + 8 * MINUTE);
      assert.deepEqual(last.codes, []);
      assert.deepEqual(
        w.handed.map((each) => each.message_id),
        [other.event_id, hello.event_id, reply.event_id]
      );
    });
  }

  test(`a join whose answer was lost counts: the old chat stays old and the new one is raised once, on a homeserver that answers a join with ${how}`, async () => {
    const w = await fromBefore(recent);
    const room = `!new:${SERVER}`;
    w.hs.portal(room, LOGIN, "someone new");
    const hello = w.hs.arriveAt(START - SECOND, room, ALICE, text("hello"));
    w.hs.joins.lost = true;
    await lookAt(w, START);
    w.hs.joins.lost = false;
    w.restart();
    await lookAt(w, START + MINUTE);
    await lookAt(w, START + 2 * MINUTE);
    assert.deepEqual(
      w.handed.map((each) => each.message_id),
      [hello.event_id]
    );
  });
}

test("nothing is joined while iii's state cannot note it", async () => {
  const w = await waiting();
  await lookAt(w, START);
  const joined = writes(w).length;
  w.hs.portal(`!later:${SERVER}`, LOGIN, "later");
  w.stateDown.add(stateSet.id);
  const looked = await lookAt(w, START + SECOND);
  assert.deepEqual(looked.codes, ["state_unavailable"]);
  assert.equal(writes(w).length, joined);
  w.stateDown.clear();
  await lookAt(w, START + 2 * SECOND);
  assert.equal(w.hs.isJoined(`!later:${SERVER}`), true);
});

test("many joins, refused or not answered for half an hour, never make a connected account look unreachable to connect", async () => {
  const w = await waiting({ settings: { reportMinutes: 90 } });
  for (let i = 0; i < 169; i += 1) {
    w.hs.portal(`!many${i}:${SERVER}`, LOGIN, `chat ${i}`);
  }
  await inTurn([0, 5, 10, 15, 20, 25, 30], async (minute) => {
    // Joined at first, then refused, then no homeserver at all.
    w.hs.down.now = minute >= 20;
    if (minute === 10) {
      for (let i = 0; i < 169; i += 1) {
        w.hs.refusedJoins.set(`!many${i}:${SERVER}`, {
          error: "Slow down",
          status: 429,
        });
      }
    }
    await lookAt(w, START + minute * MINUTE);
    await at(w, START + minute * MINUTE + SECOND, reportHealth);
  });
  assert.deepEqual(w.reports, [
    { account: "main", ok: true, service: "messages-bridges-whatsapp" },
  ]);
});

/** Reactions, which a homeserver may count against the most events of a room it answers. */
const reactTo = (w: World, room: string, time: number, count: number) => {
  for (let i = 0; i < count; i += 1) {
    w.hs.arriveAt(time + i, room, ALICE, { "m.relates_to": {} }, "m.reaction");
  }
};

test("a chat just joined shows its last message, though the join and reactions came after it", async () => {
  const w = await waiting();
  const last = w.hs.arriveAt(START - DAY, ROOM, ALICE, text("the last one"));
  reactTo(w, ROOM, START - DAY + SECOND, 3);
  await lookAt(w, START);
  const { chats } = await at(w, START, call(c.chats, {}));
  const chat = chats.find((each) => each.id === ROOM);
  assert.equal(chat?.last_message?.id, last.event_id);
});

for (const second of [false, true]) {
  const when = second ? "on the second try" : "at once";
  test(`a new chat accepted ${when} says when reactions pushed messages out of the answer, and only then`, async () => {
    const w = await waiting({ settings: { mostWaiting: 1000 } });
    await lookAt(w, START);
    const seen = async (room: string, messages: number, time: number) => {
      w.hs.portal(room, LOGIN, "busy");
      for (let i = 0; i < messages; i += 1) {
        w.hs.arriveAt(time + i, room, ALICE, text("one of many"));
      }
      reactTo(w, room, time + SECOND, 40);
      if (second) {
        w.hs.refusedJoins.set(room, { error: "Not now", status: 500 });
        await lookAt(w, time + MINUTE);
        w.hs.refusedJoins.clear();
      }
      const looked = await lookAt(w, time + 5 * MINUTE);
      return looked.codes;
    };
    assert.deepEqual(await seen(`!many:${SERVER}`, 80, START + 10 * MINUTE), [
      "cut_short",
    ]);
    assert.deepEqual(await seen(`!few:${SERVER}`, 50, START + 60 * MINUTE), []);
  });
}

/** A new chat whose first message came with an invitation that was refused; the token is past both. */
const refusedOnce = async (given: Parameters<typeof world>[0] = {}) => {
  const w = await waiting(given);
  await lookAt(w, START);
  const room = `!new:${SERVER}`;
  w.hs.portal(room, LOGIN, "someone new");
  const hello = w.hs.arriveAt(START + MINUTE, room, ALICE, text("hello"));
  w.hs.refusedJoins.set(room, { error: "Not now", status: 500 });
  await lookAt(w, START + 2 * MINUTE);
  w.hs.arriveAt(START + 2 * MINUTE, GROUP, ALICE, text("moves the token"));
  await lookAt(w, START + 2 * MINUTE + SECOND);
  w.hs.refusedJoins.clear();
  return {
    hello,
    raised: () =>
      w.handed.filter((each) => each.message_id === hello.event_id).length,
    room,
    w,
  };
};
/** Looks from `from` on, every 20 seconds, so a held network is due each time. */
const lookOn = async (w: World, from: number, count = 8) =>
  await inTurn(
    Array.from({ length: count }, (_, i) => i),
    async (i) => await lookAt(w, from + i * 20 * SECOND)
  );
/** The look as the worker's two timers run it. */
const lookInTurns = async (w: World, from: number, count = 8) =>
  await inTurn(
    Array.from({ length: count * 2 }, (_, i) => i),
    async (i) =>
      await lookAt(w, from + i * 10 * SECOND, {
        only: i % 2 === 0 ? "main" : "held",
      })
  );
/** A room of the only account that names no receiver: whose it is, only the bridge can say. */
const withoutReceiver = (w: World, room: string) => {
  const info = w.hs.stateOf(room).find((each) => each.type === "m.bridge");
  assert.ok(info);
  info.content = { ...info.content, channel: { id: room } };
};

test("a new chat's first message survives a second try in a look whose queue is full", async () => {
  const { raised, w } = await refusedOnce({ settings: { mostWaiting: 3 } });
  for (let i = 0; i < 5; i += 1) {
    w.hs.arriveAt(START + 3 * MINUTE + i, GROUP, ALICE, text("other"));
  }
  const looked = await lookAt(w, START + 5 * MINUTE);
  assert.ok(looked.codes.includes("full"));
  await lookOn(w, START + 6 * MINUTE);
  assert.equal(raised(), 1);
  assert.equal(w.handed.length, 7);
});

test("a new chat's first message survives a second try beside 101 other messages", async () => {
  const { raised, w } = await refusedOnce();
  for (let i = 0; i < 101; i += 1) {
    const room = i < 60 ? GROUP : ROOM;
    w.hs.arriveAt(START + 3 * MINUTE + i, room, ALICE, text("other"));
  }
  const looked = await lookAt(w, START + 5 * MINUTE);
  assert.deepEqual(looked.codes, ["full"]);
  await lookOn(w, START + 6 * MINUTE, 12);
  assert.equal(raised(), 1);
  assert.equal(w.handed.length, 103);
});

for (const [how, looks] of [
  ["one look for both", lookOn],
  ["separate main and held looks", lookInTurns],
] as const) {
  for (const restarted of [false, true]) {
    const then = restarted ? "and a restart" : "in one process";
    test(`a new chat's first message survives a second try while the bridge is silent, with ${how} ${then}`, async () => {
      const { raised, room, w } = await refusedOnce();
      withoutReceiver(w, room);
      w.wa.whoamiFails.now = true;
      const looked = await lookAt(w, START + 5 * MINUTE, { only: "main" });
      assert.deepEqual(looked.codes, ["logins_unread"]);
      w.wa.whoamiFails.now = false;
      if (restarted) {
        w.restart();
      }
      await looks(w, START + 6 * MINUTE);
      assert.equal(raised(), 1);
    });
  }

  test(`a new chat's first message survives a second try while its network was already held, with ${how}`, async () => {
    const { raised, w } = await refusedOnce();
    withoutReceiver(w, GROUP);
    w.wa.whoamiFails.now = true;
    const other = w.hs.arriveAt(
      START + 3 * MINUTE,
      GROUP,
      ALICE,
      text("other")
    );
    const held = await lookAt(w, START + 3 * MINUTE, { only: "main" });
    assert.deepEqual(held.codes, ["logins_unread"]);
    // The room is joined during the hold, by a look that skips its network, and the token moves.
    await lookAt(w, START + 5 * MINUTE, { only: "main" });
    w.hs.arriveAt(START + 5 * MINUTE, GROUP, ALICE, text("another"));
    await lookAt(w, START + 5 * MINUTE + SECOND, { only: "main" });
    w.wa.whoamiFails.now = false;
    await looks(w, START + 6 * MINUTE);
    assert.equal(raised(), 1);
    assert.ok(w.handed.some((each) => each.message_id === other.event_id));
  });
}

test("a new chat that waits for its held network does not hurry the looks", async () => {
  const { raised, room, w } = await refusedOnce();
  withoutReceiver(w, room);
  w.wa.whoamiFails.now = true;
  await lookAt(w, START + 5 * MINUTE, { only: "main" });
  // The next look asks the joined room in full once more, since its token is from before the join.
  await lookAt(w, START + 5 * MINUTE + SECOND, { only: "main" });
  w.hs.recorded.length = 0;
  await lookAt(w, START + 5 * MINUTE + 2 * SECOND, { only: "main" });
  await lookAt(w, START + 5 * MINUTE + 3 * SECOND, { only: "main" });
  assert.deepEqual(
    w.hs.recorded.map((each) => each.query.timeout),
    ["1000", "1000"]
  );
  assert.equal(raised(), 0);
});

for (const receiver of [true, false]) {
  const whose = receiver ? "naming its receiver" : "without a receiver";
  test(`a new chat ${whose}, joined at once while a held look is past its first message, still raises it`, async () => {
    const w = await waiting();
    await lookAt(w, START);
    withoutReceiver(w, GROUP);
    w.wa.whoamiFails.now = true;
    w.hs.arriveAt(START + MINUTE, GROUP, ALICE, text("other"));
    const held = await lookAt(w, START + 2 * MINUTE, { only: "main" });
    assert.deepEqual(held.codes, ["logins_unread"]);
    w.wa.whoamiFails.now = false;
    const room = `!new:${SERVER}`;
    w.hs.portal(room, LOGIN, "someone new");
    if (!receiver) {
      withoutReceiver(w, room);
    }
    const hello = w.hs.arriveAt(START + 3 * MINUTE, room, ALICE, text("hello"));
    // The held look has its answer, without the room, and waits for the bridge.
    const asked = () =>
      w.wa.recorded.filter((each) => each.path === "/whoami").length;
    const before = asked();
    const gate = Promise.withResolvers<undefined>();
    w.wa.whoamiWait.until = gate.promise;
    const slow = lookAt(w, START + 4 * MINUTE, { only: "held" });
    await vi.waitFor(() => {
      assert.ok(asked() > before);
    });
    await lookAt(w, START + 4 * MINUTE, { only: "main" });
    gate.resolve(undefined);
    await slow;
    const reply = w.hs.arriveAt(START + 5 * MINUTE, room, ALICE, text("again"));
    await lookInTurns(w, START + 6 * MINUTE);
    for (const { event_id } of [hello, reply]) {
      assert.equal(
        w.handed.filter((each) => each.message_id === event_id).length,
        1
      );
    }
  });
}
