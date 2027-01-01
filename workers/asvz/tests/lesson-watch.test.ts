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
  let gone = false;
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
      return gone ? { body: null, status: 404 } : ok(lesson(current));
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
    remove: () => {
      gone = true;
    },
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
        assert.equal(first.snapshot.last_known_free, 0);
        at.observers.clear();
        at.change({ participantCount: 59 });
        minutesLater(5);
        yield* look;
        assert.equal(at.sent.length, 1);
        assert.deepEqual(at.events(), []);
        at.observers.add(ID.watch_id);
        yield* look;
        assert.equal(at.sent.length, 2);
        assert.partialDeepStrictEqual(at.events()[0], {
          ...ID,
          final_event: false,
          items: [{ kind: "place_freed" }],
          snapshot: { enrolment: "open", free: 1, lesson_id: 800_001 },
        });
        minutesLater(5);
        yield* look;
        assert.deepEqual((yield* status).untold, []);
      })
    )
  );
  assert.equal(at.events().length, 1);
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
          assert.equal(at.sent.length, 3);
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
        assert.equal((yield* status).snapshot.enrolment, "closed");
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
        assert.equal(at.sent.length, 3);
        minutesLater(1);
        at.change({ participantCount: 60 });
        at.observers.add(ID.watch_id);
        yield* look;
        assert.equal(at.sent.length, 4);
        assert.deepEqual(
          at.raised.map(({ id }) => id),
          ["asvz::on-place-freed"]
        );
        assert.equal((yield* status).snapshot.free, 0);
      })
    )
  );
});

test("a missing count keeps the last known count for comparisons only", async () => {
  const at = watching();
  Result.getOrThrow(
    await at.run(
      Effect.gen(function* counts() {
        yield* begin;
        for (const [participantCount, free, known] of [
          [null, null, 0],
          [59, 1, 1],
          [null, null, 1],
          [58, 2, 2],
        ] as const) {
          at.change({ participantCount });
          minutesLater(5);
          yield* look;
          const { snapshot } = yield* status;
          assert.deepEqual(
            [snapshot.free, snapshot.last_known_free],
            [free, known]
          );
        }
      })
    )
  );
  assert.deepEqual(
    at.events().map(({ items }) => items.map(({ kind }) => kind)),
    [["place_freed"]]
  );
});

test("a missing count on return preserves a free place the chat has yet to hear about", async () => {
  const at = watching();
  Result.getOrThrow(
    await at.run(
      Effect.gen(function* missingOnReturn() {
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
        at.change({ participantCount: null });
        at.observers.add(ID.watch_id);
        minutesLater(1);
        yield* look;
        const { snapshot } = yield* status;
        assert.deepEqual([snapshot.free, snapshot.last_known_free], [null, 1]);
        assert.deepEqual(
          at.events().map(({ items }) => items),
          [untold]
        );
        at.change({ participantCount: 59 });
        minutesLater(5);
        yield* look;
        assert.deepEqual(
          at.events().map(({ items }) => items),
          [untold]
        );
      })
    )
  );
});

test("a count missing and then back at the same number is silent", async () => {
  const at = watching({ participantCount: 59 });
  Result.getOrThrow(
    await at.run(
      Effect.gen(function* unchanged() {
        yield* begin;
        for (const participantCount of [null, 59]) {
          at.change({ participantCount });
          minutesLater(5);
          yield* look;
        }
      })
    )
  );
  assert.deepEqual(at.events(), []);
});

test("a missing opening time keeps enrolment open until the known deadline", async () => {
  const at = watching();
  Result.getOrThrow(
    await at.run(
      Effect.gen(function* missingOpening() {
        yield* begin;
        at.change({ enrollmentFrom: null, participantCount: 59 });
        minutesLater(5);
        yield* look;
        assert.equal((yield* status).snapshot.enrolment, "open");
        assert.deepEqual(
          at.events().flatMap(({ items }) => items.map(({ kind }) => kind)),
          ["place_freed"]
        );
        at.change({ enrollmentFrom: NOW });
        minutesLater(5);
        yield* look;
      })
    )
  );
  assert.equal(at.events().length, 1);
});

test("a passed deadline closes enrolment even when the opening is missing", async () => {
  const at = watching({ enrollmentUntil: "2026-12-14T09:05:00+01:00" });
  Result.getOrThrow(
    await at.run(
      Effect.gen(function* deadline() {
        yield* begin;
        at.change({ enrollmentFrom: null, participantCount: 59 });
        minutesLater(5);
        yield* look;
        assert.equal((yield* status).snapshot.enrolment, "closed");
      })
    )
  );
  assert.deepEqual(at.events(), []);
});

for (const [from, fields] of [
  ["not_yet", { enrollmentFrom: "2026-12-14T09:03:00+01:00" }],
  ["unknown", { enrollmentFrom: null }],
  ["none", { enrollmentEnabled: false }],
  ["closed", { enrollmentUntil: NOW }],
] as const) {
  test(`enrolment from ${from} to open with no closing time`, async () => {
    const at = watching({ ...fields, participantCount: null });
    Result.getOrThrow(
      await at.run(
        Effect.gen(function* opening() {
          const first = yield* begin;
          assert.equal(first.snapshot.enrolment, from);
          at.change({
            enrollmentFrom: NOW,
            enrollmentUntil: null,
            enrollmentEnabled: true,
            participantCount: 59,
          });
          minutesLater(5);
          yield* look;
          assert.equal((yield* status).snapshot.enrolment, "open");
        })
      )
    );
    assert.deepEqual(
      at.events().flatMap(({ items }) => items.map(({ kind }) => kind)),
      from === "not_yet" ? ["enrolment_opened"] : []
    );
  });
}

for (const ending of ["cancelled", "over"] as const) {
  test(`a lesson removed after it was ${ending} keeps its first ending`, async () => {
    const at = watching();
    Result.getOrThrow(
      await at.run(
        Effect.gen(function* firstEnd() {
          yield* begin;
          at.leaveDuringLook();
          if (ending === "cancelled") {
            at.change({ status: 3 });
            minutesLater(5);
          } else {
            vi.setSystemTime(new Date(lesson().data.ends));
          }
          yield* look;
          const { untold } = yield* status;
          assert.deepEqual(
            untold.map(({ kind }) => kind),
            [ending]
          );
          assert.deepEqual(at.events(), []);
          yield* look;
          at.remove();
          at.observers.add(ID.watch_id);
          minutesLater(5);
          yield* look;
          const ended = yield* status;
          assert.equal(ended.status, "completed");
          assert.equal(ended.snapshot.state, ending);
          assert.deepEqual(
            at.events().map(({ items }) => items),
            [untold]
          );
          assert.equal(at.events()[0]?.final_event, true);
        })
      )
    );
  });
}

test("a 404 after a readable lesson ends the watch as gone", async () => {
  let gone = false;
  const at = standIn(
    () => (gone ? { body: null, status: 404 } : ok(lesson())),
    {
      observers: () => [{ "input.watch_id": ID.watch_id }],
    }
  );
  Result.getOrThrow(
    await at.run(
      Effect.gen(function* removed() {
        yield* begin;
        gone = true;
        minutesLater(10);
        yield* look;
        const ended = yield* status;
        assert.equal(ended.status, "completed");
        assert.equal(ended.snapshot.state, "gone");
      })
    )
  );
  assert.equal(at.raised.length, 1);
  assert.partialDeepStrictEqual(at.raised[0]?.event, {
    final_event: true,
    items: [{ kind: "gone" }],
    snapshot: { state: "gone", free: null, enrolment: "none" },
    stopped_because: "done",
  });
});

test("a guest route outage does not count toward unreadable, even after eight looks", async () => {
  let down = false;
  const at = standIn(() => ok(lesson()), {
    guestRouteDown: () => down,
    observers: () => [{ "input.watch_id": ID.watch_id }],
  });
  Result.getOrThrow(
    await at.run(
      Effect.gen(function* outage() {
        yield* begin;
        down = true;
        for (let attempt = 0; attempt < 8; attempt += 1) {
          minutesLater(30);
          assert.equal((yield* look).looked, 1);
        }
        const waiting = yield* status;
        assert.equal(waiting.status, "active");
        assert.equal(waiting.health.failures, 0);
        assert.match(waiting.health.last_error ?? "", /SessionRefused/u);
        assert.equal(at.sent.length, 1);
        down = false;
        minutesLater(30);
        yield* look;
        assert.equal((yield* status).health.last_error, undefined);
      })
    )
  );
  assert.equal(at.sent.length, 2);
  assert.deepEqual(at.raised, []);
});
