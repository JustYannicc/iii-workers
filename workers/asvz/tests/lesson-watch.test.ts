// A chat's observer can leave between looks, or while ASVZ is answering one.
import assert from "node:assert/strict";

import { Effect, Result, Schema } from "effect";
import { call } from "iii-effect";
import { afterEach, beforeEach, test, vi } from "vitest";

import {
  checkFollowsNow,
  follow,
  lessonEvent,
  lessonWatchStatus,
  lookAtLessons,
  unwatchLesson,
  watchLesson,
} from "../src/contracts.ts";
import { lesson, ok, standIn } from "./support.ts";
import type { LessonFields } from "./support.ts";

const NOW = "2026-12-14T09:00:00+01:00";
const ID = { watch_id: "lesson-1" };
const start = {
  ...ID,
  expires_at: "2026-12-16T12:00:00Z",
  thing: { lesson_id: 800_001 },
};
const begin = call(watchLesson, start);
const look = call(lookAtLessons, {});
const status = call(lessonWatchStatus, ID);
const minutesLater = (minutes: number) => {
  vi.setSystemTime(Date.now() + minutes * 60_000);
};

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(NOW), toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

const watching = (fields: LessonFields = {}) => {
  const observers = new Set([ID.watch_id]);
  let current: LessonFields = { participantCount: 60, ...fields };
  let leaving = false;
  const { raised, run, sent } = standIn(
    ({ method, path, signedIn }) => {
      assert.deepEqual(
        [method, path, signedIn],
        ["GET", "/Lessons/800001", false]
      );
      if (leaving) {
        observers.clear();
        leaving = false;
      }
      return ok(lesson(current));
    },
    {
      gapMs: 0,
      observers: (id) =>
        id === lessonEvent.id
          ? [...observers].map((watchId) => ({ "input.watch_id": watchId }))
          : [],
      settings: { checkEveryMinutes: 5 },
    }
  );
  return {
    change: (next: LessonFields) => {
      current = { ...current, ...next };
    },
    events: () =>
      raised.map(({ dispatch, event, id }) => {
        assert.equal(id, lessonEvent.id);
        assert.equal(dispatch, "remote");
        return Schema.decodeUnknownSync(lessonEvent.input)(event);
      }),
    leaveDuringLook: () => {
      leaving = true;
    },
    observers,
    raised,
    run,
    sent,
  };
};

test("a full lesson has a place when the chat comes back, with no polling while away", async () => {
  const at = watching();
  Result.getOrThrow(
    await at.run(
      Effect.gen(function* away() {
        const first = yield* begin;
        assert.equal(first.snapshot.free, 0);
        at.observers.clear();
        at.change({ participantCount: 59 });
        minutesLater(5);
        yield* look;
        assert.equal(at.sent.length, 1);
        assert.deepEqual(at.events(), []);
        at.observers.add(ID.watch_id);
        yield* look;
        minutesLater(5);
        yield* look;
        assert.deepEqual((yield* status).untold, []);
      })
    )
  );
  assert.equal(at.events().length, 1);
  assert.partialDeepStrictEqual(at.events()[0], {
    ...ID,
    final_event: false,
    items: [{ kind: "place_freed" }],
    snapshot: { enrolment_open: true, free: 1, lesson_id: 800_001 },
  });
});

for (const taken of [false, true]) {
  test(`the observer left during a look and the place ${taken ? "was taken again" : "is still free"}`, async () => {
    const at = watching();
    const waiting = Result.getOrThrow(
      await at.run(
        Effect.gen(function* interrupted() {
          yield* begin;
          at.change({ participantCount: 59 });
          at.leaveDuringLook();
          minutesLater(5);
          yield* look;
          const { untold } = yield* status;
          assert.deepEqual(
            untold.map(({ kind }) => kind),
            ["place_freed"]
          );
          assert.deepEqual(at.events(), []);
          yield* look;
          if (taken) {
            at.change({ participantCount: 60 });
          }
          minutesLater(1);
          at.observers.add(ID.watch_id);
          yield* look;
          assert.deepEqual((yield* status).untold, []);
          return untold;
        })
      )
    );
    assert.deepEqual(
      at.events().map(({ items }) => items),
      taken ? [] : [waiting]
    );
  });
}

test("two chats share a scheduled look and hear when enrolment opened and the room moved", async () => {
  const at = watching({ enrollmentFrom: "2026-12-14T09:02:00+01:00" });
  at.observers.add("lesson-2");
  Result.getOrThrow(
    await at.run(
      Effect.gen(function* shared() {
        yield* begin;
        yield* call(watchLesson, { ...start, watch_id: "lesson-2" });
        const before = at.sent.length;
        minutesLater(4);
        yield* look;
        assert.equal(at.sent.length, before);
        minutesLater(1);
        at.change({ rooms: ["Hall B"] });
        yield* look;
        assert.equal(at.sent.length, before + 1);
      })
    )
  );
  assert.deepEqual(
    at
      .events()
      .map((event) => event.watch_id)
      .toSorted(),
    [...at.observers]
  );
  for (const event of at.events()) {
    assert.deepEqual(
      event.items.map(({ kind }) => kind),
      ["enrolment_opened", "moved"]
    );
  }
});

test("a free place after enrolment closed is silent, then cancellation ends the watch", async () => {
  const at = watching({ enrollmentUntil: "2026-12-14T09:05:00+01:00" });
  Result.getOrThrow(
    await at.run(
      Effect.gen(function* cancelled() {
        yield* begin;
        minutesLater(5);
        at.change({ participantCount: 59 });
        yield* look;
        assert.deepEqual(at.events(), []);
        minutesLater(5);
        at.change({ status: 3, rooms: ["Hall B"] });
        yield* look;
        assert.equal((yield* status).status, "completed");
        minutesLater(5);
        assert.equal((yield* look).looked, 0);
      })
    )
  );
  assert.equal(at.events().length, 1);
  assert.partialDeepStrictEqual(at.events()[0], {
    final_event: true,
    items: [{ kind: "cancelled" }],
    stopped_because: "done",
  });
});

test("the end time alone ends the watch", async () => {
  const at = watching();
  Result.getOrThrow(
    await at.run(
      Effect.gen(function* over() {
        yield* begin;
        vi.setSystemTime(new Date(lesson().data.ends));
        yield* look;
      })
    )
  );
  assert.partialDeepStrictEqual(at.events()[0], {
    final_event: true,
    items: [{ kind: "over" }],
    stopped_because: "done",
  });
});

test("an unknown lesson starts no watch", async () => {
  const at = standIn(() => ({ body: null, status: 404 }));
  const failure = Result.getOrThrow(Result.flip(await at.run(begin)));
  assert.equal(failure._tag, "WatchUnreadable");
  const missing = Result.getOrThrow(Result.flip(await at.run(status)));
  assert.equal(missing._tag, "WatchUnknown");
});

test("unwatch stops without an event or another read", async () => {
  const at = watching();
  Result.getOrThrow(
    await at.run(
      Effect.gen(function* stop() {
        yield* begin;
        const ended = yield* call(unwatchLesson, ID);
        assert.equal(ended.stopped_because, "unwatched");
        minutesLater(5);
        yield* look;
      })
    )
  );
  assert.equal(at.sent.length, 1);
  assert.deepEqual(at.events(), []);
});

test("a follow found a place while the chat was away, but it was taken before the chat returned", async () => {
  const at = watching();
  Result.getOrThrow(
    await at.run(
      Effect.gen(function* taken() {
        yield* call(follow, start.thing);
        yield* begin;
        at.observers.clear();
        at.change({ participantCount: 59 });
        minutesLater(5);
        yield* look;
        yield* call(checkFollowsNow, {});
        minutesLater(1);
        at.change({ participantCount: 60 });
        at.observers.add(ID.watch_id);
        yield* look;
        assert.equal((yield* status).snapshot.free, 0);
      })
    )
  );
  assert.deepEqual(
    at.raised.map(({ id }) => id),
    ["asvz::on-place-freed"]
  );
});
