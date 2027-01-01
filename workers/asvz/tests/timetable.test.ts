// The timetable: the search the timetable page makes, a lesson as its page reads it, and the
// same class week after week.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import {
  getLesson,
  listFilters,
  nextLessons,
  NoSuchLesson,
  searchLessons,
} from "../src/contracts.ts";
import { hit, lesson, ok, search, standIn } from "./support.ts";

test("a search asks the timetable page's own search, with its filters, and reads the lesson id from the link", async () => {
  const { run, sent } = standIn(() =>
    ok(
      search([hit(800_001, "2026-12-15T07:00:00Z", "2026-12-15T07:55:00Z")], 3)
    )
  );
  const result = await run(
    call(searchLessons, {
      date: "2026-12-15",
      facility: "9002",
      free_only: true,
      limit: 1,
      sport: "9001",
      text: "pump",
      time: "08:00",
    })
  );
  assert.deepEqual(
    sent.map(({ at: _, ...request }) => request),
    [
      {
        account: undefined,
        method: "GET",
        path: "/asvz_api/event_search",
        query: {
          _format: "json",
          availability: "1",
          date: "2026-12-15 08:00",
          // check-public: allow-next-line a facet of ASVZ's search, not a machine and port
          "f[0]": "facility:9002",
          // check-public: allow-next-line a facet of ASVZ's search, not a machine and port
          "f[1]": "sport:9001",
          keys: "pump",
          limit: "1",
        },
        site: "www",
      },
    ]
  );
  assert.ok(result._tag === "Success");
  const [found] = result.success.lessons;
  // The id is the link's, never ASVZ's nid; times are in ASVZ's time zone, as the lesson page gives them.
  assert.equal(found?.id, 800_001);
  assert.equal(found?.starts, "2026-12-15T08:00:00+01:00");
  assert.equal(found?.enrolment.opens, "2026-12-14T08:00:00+01:00");
  assert.deepEqual(found?.places, { free: 48, max: 60, taken: 12 });
  assert.equal(result.success.next_offset, 1);
  assert.equal(result.success.total, 3);
});

test("the filters are the timetable's facets, with the ids a search takes", async () => {
  const { run } = standIn(() => ok(search([])));
  const result = await run(call(listFilters, { date: "2026-12-15" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.sports, [
    { count: 623, id: "9001", name: "Strength" },
  ]);
  assert.equal(result.success.weekdays[0]?.name, "Tuesday");
  assert.deepEqual(result.success.instructors, []);
});

test("a lesson reads as its page shows it: enrolment window, free places, its class", async () => {
  const { run, sent } = standIn(() =>
    ok(lesson({ participantCount: 59, participantsMax: 60 }))
  );
  const result = await run(call(getLesson, { lesson_id: 800_001 }));
  assert.equal(sent[0]?.path, "/Lessons/800001");
  assert.equal(sent[0]?.site, "schalter");
  assert.ok(result._tag === "Success");
  assert.equal(result.success.class_id, 700_001);
  assert.deepEqual(result.success.places, { free: 1, max: 60, taken: 59 });
  assert.deepEqual(result.success.enrolment, {
    cancel_until: "2026-12-14T20:00:00+01:00",
    closes: "2026-12-15T08:00:00+01:00",
    how: "enrolment",
    opens: "2026-12-14T08:00:00+01:00",
  });
  assert.deepEqual(result.success.instructors, ["Alex Example"]);
  assert.equal(result.success.cancelled, false);
});

test("an unknown lesson is NoSuchLesson, a cancelled one says so with ASVZ's reason", async () => {
  const missing = standIn(() => ({ body: null, status: 404 }));
  const gone = await missing.run(call(getLesson, { lesson_id: 1 }));
  assert.ok(gone._tag === "Failure" && gone.failure instanceof NoSuchLesson);
  const cancelled = standIn(() =>
    ok(
      lesson({
        cancellationDate: "2026-12-10T10:00:00+01:00",
        cancellationReason: "Instructor ill",
        status: 3,
      })
    )
  );
  const result = await cancelled.run(call(getLesson, { lesson_id: 800_001 }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.cancelled, true);
  assert.equal(result.success.cancellation_reason, "Instructor ill");
});

test("the class's next lessons are found at the same local time each week and checked to be that class", async () => {
  const { run, sent } = standIn((request) => {
    if (request.path === "/asvz_api/event_search") {
      const date = request.query?.date ?? "";
      if (date === "2026-12-22 08:00") {
        return ok(
          search([
            // Another class at the same time and with the same title comes first: it is looked
            // at and passed over, because its class is another.
            hit(810_000, "2026-12-22T07:00:00Z", "2026-12-22T07:55:00Z"),
            hit(800_002, "2026-12-22T07:00:00Z", "2026-12-22T07:55:00Z"),
          ])
        );
      }
      // The week after: nothing at that time.
      return ok(
        search([hit(800_099, "2026-12-29T09:00:00Z", "2026-12-29T09:55:00Z")])
      );
    }
    const id = Number(request.path.split("/")[2]);
    return ok(
      lesson({
        eventId: id === 810_000 ? 700_777 : 700_001,
        id,
        starts: id === 800_002 ? "2026-12-22T08:00:00+01:00" : undefined,
      })
    );
  });
  const result = await run(call(nextLessons, { count: 2, lesson_id: 800_001 }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.lessons.map((found) => found.id),
    [800_002]
  );
  assert.deepEqual(result.success.missing, ["2026-12-29"]);
  // The other class was fetched, and turned away by its class id alone.
  assert.ok(sent.some((request) => request.path === "/Lessons/810000"));
});

/** One lesson of `class_id` a week after the stand-in's, as the timetable and its page give it. */
interface Starting {
  readonly class_id: number;
  readonly hall?: string;
  readonly id: number;
  readonly sport: string;
  readonly title?: string;
}

/** What is found a week on among `starting`, and the lessons read for it, in order. */
const weekOn = async (starting: readonly Starting[]) => {
  const { run, sent } = standIn((request) => {
    if (request.path === "/asvz_api/event_search") {
      return ok(
        search(
          starting.map(({ hall, id, sport, title }) => ({
            ...hit(
              id,
              "2026-12-22T07:00:00Z",
              "2026-12-22T07:55:00Z",
              title ?? "Training"
            ),
            facility_name: [hall ?? "Sport Centre East"],
            sport_name: sport,
          }))
        )
      );
    }
    const id = Number(request.path.split("/")[2]);
    const found = starting.find((one) => one.id === id);
    if (found === undefined) {
      return ok(lesson({ id, title: "Training" }));
    }
    const { data } = lesson({
      ends: "2026-12-22T08:55:00+01:00",
      eventId: found.class_id,
      id,
      starts: "2026-12-22T08:00:00+01:00",
      title: found.title ?? "Training",
    });
    const name = found.hall ?? "Sport Centre East";
    return ok({
      data: {
        ...data,
        facilities: [{ facilityId: 301, name }],
        sportName: found.sport,
      },
    });
  });
  const result = await run(call(nextLessons, { count: 1, lesson_id: 800_001 }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return {
    found: result.success.lessons.map(({ id }) => id),
    // The first read is the lesson the search starts from.
    read: sent
      .filter(({ path }) => path.startsWith("/Lessons/"))
      .slice(1)
      .map(({ path }) => Number(path.split("/")[2])),
  };
};

const others = ["Rowing", "Karate", "Pump", "Games", "Boxing", "Judo"].map(
  (sport, index) => ({ class_id: 700_100 + index, id: 810_001 + index, sport })
);

test("among many lessons of one name at one time, the class's sport finds it with a single read", async () => {
  const own = { class_id: 700_001, id: 800_002, sport: "Strength" };
  const { found, read } = await weekOn([...others, own]);
  assert.deepEqual(found, [own.id]);
  assert.deepEqual(read, [own.id]);
});

test("every lesson of the class's sport is looked at, the one of its name and hall first", async () => {
  const same = { class_id: 700_200, sport: "Strength" };
  const own = { class_id: 700_001, sport: "Strength", title: "Renamed" };
  const { found, read } = await weekOn([
    ...others,
    { ...own, hall: "Sport Centre West", id: 800_002 },
    { ...same, hall: "Sport Centre West", id: 820_001 },
    { ...same, id: 820_002 },
    { ...same, id: 820_003, title: "Stretching" },
  ]);
  assert.deepEqual(found, [800_002]);
  assert.deepEqual(read, [820_002, 820_001, 820_003, 800_002]);
});

test("a class whose sport has another name now is still found by its title, beside others of its old sport", async () => {
  const renamed = { class_id: 700_001, id: 800_002, sport: "Strength New" };
  const old = [1, 2, 3].map((n) => ({
    class_id: 700_200 + n,
    id: 820_000 + n,
    sport: "Strength",
    title: `Course ${n}`,
  }));
  assert.deepEqual(await weekOn([...old, renamed]), {
    found: [renamed.id],
    read: [820_001, 820_002, 820_003, renamed.id],
  });
});

test("a week without the class reads three lessons of other sports at most", async () => {
  const { found, read } = await weekOn(others);
  assert.deepEqual([found, read.length], [[], 3]);
});
