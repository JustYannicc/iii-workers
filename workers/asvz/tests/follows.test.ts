// Following: the job raises each event once for what changed, from what it kept in state, and a
// restart of the worker raises nothing twice.
import assert from "node:assert/strict";

import { Predicate, Schema } from "effect";
import { call, memoryState } from "iii-effect";
import type { MemoryState } from "iii-effect";
import { onTestFinished, test, vi } from "vitest";

import {
  checkFollowsNow as check,
  follow,
  listFollows,
  unfollow,
} from "../src/contracts.ts";
import { local } from "../src/raw.ts";
import { fromNow, hit, lesson, ok, search, standIn } from "./support.ts";
import type { Asvz, LessonFields, Options } from "./support.ts";

const Kept = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json));
const Said = Schema.Struct({
  follows: Schema.Struct({ raised: Schema.Array(Schema.String) }),
});

/** What the job keeps of the lesson, as state holds it. */
const keptOf = (state: MemoryState) =>
  Schema.decodeUnknownSync(Kept)(
    state("state::get", { key: "seen/800001", scope: "asvz" })?.value
  );

// One fixed moment: these tests write next week's lesson as seven times 24 hours from now, which is
// another time of day across a clock change, and another minute when the minute turns meanwhile.
const NOW = new Date("2026-06-10T10:00:00Z");
vi.useFakeTimers({
  now: NOW,
  toFake: ["Date"],
});

test("a followed lesson raises opening, place freed, moved and cancelled, each once", async () => {
  const state = memoryState();
  // Enrolment has just opened: the opening is raised as soon as the lesson is seen.
  let fields: LessonFields = {
    enrollmentFrom: fromNow(-1000),
    enrollmentUntil: fromNow(3_600_000),
    ends: fromNow(7_200_000),
    participantCount: 60,
    participantsMax: 60,
    starts: fromNow(3_600_000),
  };
  const asvz = () => ok(lesson(fields));
  // Every look goes to ASVZ again: checkEveryMinutes cannot go under 2, so tests set 0 through
  // the stand-in's settings, which skip the schema's bounds.
  const options = { settings: { checkEveryMinutes: 0 }, state };

  const first = standIn(asvz, options);
  const followed = await first.run(call(follow, { lesson_id: 800_001 }));
  assert.ok(followed._tag === "Success");
  assert.equal(followed.success.class_id, 700_001);
  await first.run(call(check, {}));
  // The opening is raised; nothing else changed.
  assert.deepEqual(
    first.raised.map((event) => event.id),
    ["asvz::on-enrolment-opening"]
  );

  // A place came free; then the lesson moves room.
  fields = { ...fields, participantCount: 59 };
  const second = standIn(asvz, options);
  await second.run(call(check, {}));
  assert.deepEqual(
    second.raised.map((event) => event.id),
    ["asvz::on-place-freed"]
  );
  assert.partialDeepStrictEqual(second.raised[0]?.event, { free: 1 });

  fields = { ...fields, rooms: ["Halle B"] };
  const third = standIn(asvz, options);
  await third.run(call(check, {}));
  assert.deepEqual(
    third.raised.map((event) => event.id),
    ["asvz::on-lesson-moved"]
  );
  assert.partialDeepStrictEqual(third.raised[0]?.event, {
    before: { rooms: ["Hall A"] },
  });

  fields = { ...fields, cancellationReason: "Hall closed", status: 3 };
  const fourth = standIn(asvz, options);
  await fourth.run(call(check, {}));
  assert.deepEqual(
    fourth.raised.map((event) => event.id),
    ["asvz::on-lesson-cancelled"]
  );

  // Nothing new: nothing raised, after four restarts on the same state.
  const fifth = standIn(asvz, options);
  await fifth.run(call(check, {}));
  assert.deepEqual(fifth.raised, []);

  // ASVZ moves the opening: it is a new opening, raised again.
  fields = {
    ...fields,
    cancellationReason: null,
    enrollmentFrom: fromNow(30_000),
    status: 2,
  };
  const sixth = standIn(asvz, options);
  await sixth.run(call(check, {}));
  assert.ok(
    sixth.raised.some((event) => event.id === "asvz::on-enrolment-opening")
  );
});

// A lesson far ahead: nothing about it changes during the test.
const later = () =>
  ok(
    lesson({
      enrollmentFrom: fromNow(86_400_000),
      ends: fromNow(90_000_000),
      starts: fromNow(89_000_000),
    })
  );

test("follows are listed and removed; a removed lesson is not looked at again", async () => {
  const state = memoryState();
  // Every check would look again if anything were still followed.
  const { run, sent } = standIn(later, {
    settings: { checkEveryMinutes: 0 },
    state,
  });
  await run(call(follow, { lesson_id: 800_001, whole_class: false }));
  const listed = await run(call(listFollows, {}));
  assert.ok(listed._tag === "Success");
  assert.deepEqual(listed.success.follows, [
    {
      class_id: 700_001,
      lesson_id: 800_001,
      title: "Strength Basics",
      whole_class: false,
    },
  ]);
  const removed = await run(call(unfollow, { lesson_id: 800_001 }));
  assert.ok(removed._tag === "Success" && removed.success.removed);
  const before = sent.length;
  await run(call(check, {}));
  assert.equal(sent.length, before);
});

test("unfollowing a class forgets every lesson of it the job kept", async () => {
  const state = memoryState();
  const keys = () => {
    const listed = state("state::list_keys", { scope: "asvz" })?.value;
    return Predicate.hasProperty(listed, "keys") && Array.isArray(listed.keys)
      ? listed.keys.filter(Predicate.isString).toSorted()
      : [];
  };
  const nextWeek = new Date(
    Date.now() + 7 * 86_400_000 + 3_600_000
  ).toISOString();
  const { run } = standIn(
    (request) =>
      request.path === "/asvz_api/event_search"
        ? ok(search([hit(800_002, nextWeek, nextWeek)]))
        : ok(
            lesson({
              ends: fromNow(7_200_000),
              id: Number(request.path.split("/")[2]),
              starts: fromNow(3_600_000),
            })
          ),
    { state }
  );
  await run(call(follow, { lesson_id: 800_001, whole_class: true }));
  await run(call(check, {}));
  assert.ok(keys().includes("seen/800002"));
  const ended = await run(call(unfollow, { lesson_id: 800_001 }));
  assert.ok(ended._tag === "Success");
  assert.equal(ended.success.follow?.lesson_id, 800_001);
  assert.equal(ended.success.follow.whole_class, true);
  await run(call(check, {}));
  assert.deepEqual(keys(), []);
  const none = await run(call(unfollow, { lesson_id: 800_001 }));
  assert.ok(none._tag === "Success");
  assert.deepEqual(none.success, { follow: null, removed: false });
});

test("a followed class: next week's lesson is found through the timetable and watched too", async () => {
  const week = 7 * 86_400_000;
  const seedStarts = Date.now() + 3_600_000;
  const seed = {
    ends: fromNow(7_200_000),
    enrollmentFrom: fromNow(-86_400_000),
    // This week's enrolment has closed, so only next week's opening is raised.
    enrollmentUntil: fromNow(-60_000),
    starts: fromNow(3_600_000),
  };
  const next = {
    ends: fromNow(week + 7_200_000),
    // Opens within the lead: the job raises the opening for next week's lesson.
    enrollmentFrom: fromNow(60_000),
    enrollmentUntil: fromNow(week + 3_600_000),
    id: 800_002,
    starts: fromNow(week + 3_600_000),
  };
  const { raised, run, sent } = standIn((request) => {
    if (request.path === "/asvz_api/event_search") {
      const from = new Date(seedStarts + week).toISOString();
      return ok(search([hit(800_002, from, from)]));
    }
    return ok(lesson(request.path === "/Lessons/800002" ? next : seed));
  });
  await run(call(follow, { lesson_id: 800_001, whole_class: true }));
  await run(call(check, {}));
  assert.ok(sent.some((request) => request.path === "/Lessons/800002"));
  assert.deepEqual(
    raised.map((event) => event.id),
    ["asvz::on-enrolment-opening"]
  );
  assert.partialDeepStrictEqual(raised[0]?.event, {
    lesson: { id: 800_002 },
    whole_class: true,
  });
});

test("a followed class keeps its nearer lessons when it is looked up again", async () => {
  const week = 7 * 86_400_000;
  const base = Date.now() + 3_600_000;
  const state = memoryState();
  const asvz: Asvz = (request) => {
    if (request.path === "/asvz_api/event_search") {
      // The timetable on that day: the class's lesson that week, if it is one of the three.
      const day = request.query?.date?.slice(0, 10) ?? "";
      for (const weeks of [1, 2]) {
        const from = new Date(base + weeks * week);
        if (local(from.toISOString()).startsWith(day)) {
          return ok(
            search([
              hit(800_001 + weeks, from.toISOString(), from.toISOString()),
            ])
          );
        }
      }
      return ok(search([]));
    }
    const id = Number(request.path.split("/")[2]);
    const weeks = id - 800_001;
    return ok(
      lesson({
        ends: local(new Date(base + weeks * week + 3_600_000).toISOString()),
        enrollmentFrom: local(
          new Date(base + weeks * week - 86_400_000).toISOString()
        ),
        id,
        starts: local(new Date(base + weeks * week).toISOString()),
      })
    );
  };
  const options = {
    settings: { checkEveryMinutes: 0, lookAheadDays: 21 },
    state,
  };
  const keys = () => {
    const listed = state("state::list_keys", { scope: "asvz" })?.value;
    return Predicate.hasProperty(listed, "keys") && Array.isArray(listed.keys)
      ? listed.keys
          .filter(Predicate.isString)
          .filter((key) => key.startsWith("seen/"))
          .toSorted()
      : [];
  };
  await standIn(asvz, options).run(
    call(follow, { lesson_id: 800_001, whole_class: true })
  );
  await standIn(asvz, options).run(call(check, {}));
  const first = keys();
  await standIn(asvz, options).run(call(check, {}));
  assert.deepEqual(first, ["seen/800001", "seen/800002", "seen/800003"]);
  assert.deepEqual(keys(), first);
});

test("a class lesson ASVZ no longer has is dropped, not fetched every minute", async () => {
  const state = memoryState();
  const nextWeek = new Date(
    Date.now() + 7 * 86_400_000 + 3_600_000
  ).toISOString();
  let gone = false;
  const asvz: Asvz = (request) => {
    if (request.path === "/asvz_api/event_search") {
      return ok(search([hit(800_002, nextWeek, nextWeek)]));
    }
    if (request.path === "/Lessons/800002") {
      return gone
        ? { body: null, status: 404 }
        : ok(
            lesson({
              id: 800_002,
              ends: local(nextWeek),
              starts: local(nextWeek),
            })
          );
    }
    return ok(lesson({ ends: fromNow(7_200_000), starts: fromNow(3_600_000) }));
  };
  const options = { settings: { lookAheadDays: 14 }, state };
  await standIn(asvz, options).run(
    call(follow, { lesson_id: 800_001, whole_class: true })
  );
  await standIn(asvz, options).run(call(check, {}));
  gone = true;
  // The lesson is due again (checkEveryMinutes 0), is gone, and leaves the class's list.
  const once = standIn(asvz, {
    ...options,
    settings: { checkEveryMinutes: 0, lookAheadDays: 14 },
  });
  await once.run(call(check, {}));
  const afterwards = standIn(asvz, options);
  await afterwards.run(call(check, {}));
  assert.ok(
    !afterwards.sent.some((request) => request.path === "/Lessons/800002")
  );
});

test("a lesson followed long after its enrolment opened raises no opening", async () => {
  const { raised, run } = standIn(() =>
    ok(
      lesson({
        ends: fromNow(90_000_000),
        enrollmentFrom: fromNow(-2 * 86_400_000),
        enrollmentUntil: fromNow(86_000_000),
        starts: fromNow(86_000_000),
      })
    )
  );
  await run(call(follow, { lesson_id: 800_001 }));
  await run(call(check, {}));
  assert.deepEqual(raised, []);
});

test("an opening that is due is raised even when the lesson cannot be read again then", async () => {
  const state = memoryState();
  let reachable = true;
  const asvz: Asvz = () =>
    reachable
      ? ok(
          lesson({
            ends: fromNow(7_200_000),
            enrollmentFrom: fromNow(60_000),
            enrollmentUntil: fromNow(3_600_000),
            starts: fromNow(3_600_000),
          })
        )
      : "lost";
  await standIn(asvz, { state }).run(call(follow, { lesson_id: 800_001 }));
  reachable = false;
  const checking = standIn(asvz, {
    settings: { checkEveryMinutes: 0, leadSeconds: 120 },
    state,
  });
  await checking.run(call(check, {}));
  assert.deepEqual(
    checking.raised.map((event) => event.id),
    ["asvz::on-enrolment-opening"]
  );
});

// A lesson whose enrolment opens in half a minute.
const openingSoon = () =>
  ok(
    lesson({
      ends: fromNow(7_200_000),
      enrollmentFrom: fromNow(30_000),
      enrollmentUntil: fromNow(3_600_000),
      starts: fromNow(3_600_000),
    })
  );

test("following a lesson again raises its opening no second time", async () => {
  const state = memoryState();
  const asvz = openingSoon;
  const first = standIn(asvz, { state });
  await first.run(call(follow, { lesson_id: 800_001 }));
  await first.run(call(check, {}));
  assert.equal(first.raised.length, 1);
  const again = standIn(asvz, { state });
  await again.run(call(follow, { lesson_id: 800_001 }));
  await again.run(call(check, {}));
  assert.deepEqual(again.raised, []);
});

// Events go through the engine, where a raise can time out or be refused. The job still ends well,
// says so, and raises that event again at its next run.
const CANCELLED = "asvz::on-lesson-cancelled";
const OPENING = "asvz::on-enrolment-opening";
const FREED = "asvz::on-place-freed";
const MOVED = "asvz::on-lesson-moved";

/** A lesson that starts in an hour, followed now and read again every ten minutes. */
const followed = async (first: LessonFields) => {
  onTestFinished(() => {
    vi.setSystemTime(NOW);
  });
  const memory = memoryState();
  const writes: string[] = [];
  const state: MemoryState = (functionId, payload) => {
    if (functionId === "state::set") {
      writes.push(functionId);
    }
    return memory(functionId, payload);
  };
  let fields: LessonFields = {
    ends: fromNow(7_200_000),
    enrollmentFrom: fromNow(-3_600_000),
    enrollmentUntil: fromNow(3_600_000),
    starts: fromNow(3_600_000),
    ...first,
  };
  let reachable = true;
  const asvz: Asvz = () => (reachable ? ok(lesson(fields)) : "lost");
  await standIn(asvz, { state }).run(call(follow, { lesson_id: 800_001 }));
  return {
    change: (changed: LessonFields) => {
      fields = { ...fields, ...changed };
    },
    lose: () => {
      reachable = false;
    },
    /** One run `minutes` later: the events it tried to raise, and those it says it raised. */
    run: async (minutes: number, raiseFails?: Options["raiseFails"]) => {
      vi.setSystemTime(Date.now() + minutes * 60_000);
      const job = standIn(asvz, { state, ...(raiseFails && { raiseFails }) });
      const ran = await job.run(call(check, {}));
      assert.ok(ran._tag === "Success", JSON.stringify(ran));
      assert.ok(job.raised.every(({ dispatch }) => dispatch === "remote"));
      const said = job.events.findLast((event) => event.action === check.id);
      return {
        landed: Schema.decodeUnknownSync(Said)(said).follows.raised,
        said,
        tried: job.raised.map(({ id }) => id),
      };
    },
    state,
    /** How often state was written so far. */
    written: () => writes.length,
  };
};

for (const [failing, other, code] of [
  [MOVED, "place-freed", "TIMEOUT"],
  [FREED, "moved", "FORBIDDEN"],
] as const) {
  test(`${failing} that failed twice (${code}) is raised again until it lands, the other event once`, async () => {
    const { change, run, state, written } = await followed({
      participantCount: 60,
      participantsMax: 60,
    });
    const fails = (id: string) => (id === failing ? code : undefined);
    // The record as it was before anything could be untold: read as it is.
    const plain = ["checked_at", "lesson", "opening_raised"];
    assert.deepEqual(Object.keys(keptOf(state)).toSorted(), plain);

    change({ participantCount: 59, rooms: ["Halle B"] });
    const first = await run(10, fails);
    assert.deepEqual(first.tried, [MOVED, FREED]);
    assert.deepEqual(first.landed, [other]);
    assert.partialDeepStrictEqual(first.said, {
      not_raised: { [failing]: code },
    });
    // A minute later, from what is kept: the lesson is not read again yet.
    const before = written();
    const second = await run(1, fails);
    assert.deepEqual([second.tried, second.landed], [[failing], []]);
    assert.equal(written(), before, "what is kept has not changed");
    const third = await run(1);
    assert.deepEqual(third.tried, [failing]);
    const fourth = await run(10);
    assert.deepEqual(fourth.tried, []);
    assert.deepEqual(Object.keys(keptOf(state)).toSorted(), plain);
  });
}

test("an opening whose raise failed is raised again at the next run, once", async () => {
  const { run } = await followed({ enrollmentFrom: fromNow(90_000) });
  const first = await run(1, () => "TIMEOUT");
  assert.deepEqual([first.tried, first.landed], [[OPENING], []]);
  const second = await run(1);
  assert.deepEqual(second.tried, [OPENING]);
  const third = await run(0);
  assert.deepEqual(third.tried, []);
});

test("a cancelled lesson's opening is not announced when its raise and the next read failed", async () => {
  const { change, lose, run } = await followed({
    enrollmentFrom: fromNow(21 * 60_000),
  });
  change({ status: 3 });
  const first = await run(10, () => "FORBIDDEN");
  assert.deepEqual(first.tried, [CANCELLED]);
  lose();
  const second = await run(10);
  assert.deepEqual(second.tried, [CANCELLED]);
});

test("a lesson moved to later stays followed when its raise and the next read failed", async () => {
  const { change, lose, run, state } = await followed({
    ends: fromNow(30 * 60_000),
    starts: fromNow(20 * 60_000),
  });
  change({ ends: fromNow(7_200_000), starts: fromNow(3_600_000) });
  const first = await run(10, () => "FORBIDDEN");
  assert.deepEqual(first.tried, [MOVED]);
  lose();
  // Past the end it had before it moved.
  await run(25, () => "FORBIDDEN");
  const listed = await standIn(later, { state }).run(call(listFollows, {}));
  assert.ok(listed._tag === "Success");
  assert.equal(listed.success.follows.length, 1);
});
