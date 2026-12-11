// The timetable: the search the timetable page makes, a lesson as its page reads it, and the
// same class week after week.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect } from "effect";
import { call } from "iii-effect";

import {
  ExitNodeDown,
  getLesson,
  listFilters,
  nextLessons,
  NoSuchLesson,
  searchLessons,
} from "../src/contracts.ts";
import { hit, lesson, ok, search, standIn } from "./support.ts";

await test("a search asks the timetable page's own search, with its filters, and reads the lesson id from the link", async () => {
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

await test("the filters are the timetable's facets, with the ids a search takes", async () => {
  const { run } = standIn(() => ok(search([])));
  const result = await run(call(listFilters, { date: "2026-12-15" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.sports, [
    { count: 623, id: "9001", name: "Strength" },
  ]);
  assert.equal(result.success.weekdays[0]?.name, "Tuesday");
  assert.deepEqual(result.success.instructors, []);
});

await test("a lesson reads as its page shows it: enrolment window, free places, its class", async () => {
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

await test("an unknown lesson is NoSuchLesson, a cancelled one says so with ASVZ's reason", async () => {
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

await test("the class's next lessons are found at the same local time each week and checked to be that class", async () => {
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

await test("every request needs the route's proof that its traffic leaves at the exit node, at most a minute old", async () => {
  const { asked, run, sent } = standIn(() => ok(lesson()));
  await run(
    Effect.all([
      call(getLesson, { lesson_id: 800_001 }),
      call(getLesson, { lesson_id: 800_002 }),
    ])
  );
  // Proved before the first request; the second, within the minute, uses that proof.
  assert.equal(asked.verify, 1);
  assert.equal(asked.status, 2);
  assert.equal(sent.length, 2);
});

await test("a route that cannot prove where its traffic leaves gets nothing sent, public reads included", async () => {
  const { run, sent } = standIn(() => ok(lesson()), {
    route: { verified: false },
  });
  const result = await run(call(getLesson, { lesson_id: 800_001 }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ExitNodeDown
  );
  assert.deepEqual(sent, []);
});

await test("a proof older than its trust is asked for again before the next request", async () => {
  const { asked, run } = standIn(() => ok(lesson()), { proofTrustMs: 30 });
  await run(
    Effect.all([
      call(getLesson, { lesson_id: 800_001 }),
      Effect.sleep("60 millis"),
      call(getLesson, { lesson_id: 800_002 }),
    ])
  );
  assert.equal(asked.verify, 2);
});

await test("a route found down forgets its proof, and proves itself again when it is back", async () => {
  let statuses = 0;
  const { asked, run } = standIn(() => ok(lesson()), {
    route: {
      up: () => {
        statuses += 1;
        return statuses !== 2;
      },
    },
  });
  const first = await run(call(getLesson, { lesson_id: 800_001 }));
  const down = await run(call(getLesson, { lesson_id: 800_001 }));
  const back = await run(call(getLesson, { lesson_id: 800_001 }));
  assert.ok(first._tag === "Success");
  assert.ok(down._tag === "Failure" && down.failure instanceof ExitNodeDown);
  assert.ok(back._tag === "Success");
  assert.equal(asked.verify, 2);
});
