import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { call, serve } from "iii-effect";
import { test } from "vitest";
import { withWebSessions } from "web-sessions/testing";

import { getLesson, searchLessons, SessionRefused } from "../src/contracts.ts";
import { paceLayer } from "../src/pace.ts";
import { publicLayer } from "../src/session.ts";
import { asvzKit } from "../src/site.ts";
import { getLessonLive, searchLessonsLive } from "../src/timetable.ts";
import { lesson, search } from "./support.ts";

test("the public calls reach the right hosts as a visitor even with a member signed in", async ({
  onTestFinished,
}) => {
  const sessions = await withWebSessions(
    asvzKit,
    {
      "/tn-api/api/Lessons/800001": { json: lesson() },
      "https://www.asvz.ch/asvz_api/event_search": { json: search([], 0) },
    },
    {
      accounts: ["member"],
      functions: serve(getLessonLive, searchLessonsLive).pipe(
        Layer.provide(Layer.mergeAll(publicLayer, paceLayer(1)))
      ),
    }
  );
  onTestFinished(sessions.close);
  const result = await sessions.run(
    Effect.gen(function* reads() {
      yield* call(searchLessons, { date: "2026-12-15", text: "pump" });
      return yield* call(getLesson, { lesson_id: 800_001 });
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    sessions.seen.map(({ account, headers, method, origin, path }) => [
      account,
      headers.authorization,
      method,
      origin,
      path,
    ]),
    [
      [
        undefined,
        undefined,
        "GET",
        "https://www.asvz.ch",
        "/asvz_api/event_search",
      ],
      [
        undefined,
        undefined,
        "GET",
        "https://schalter.asvz.ch",
        "/tn-api/api/Lessons/800001",
      ],
    ]
  );
  assert.equal(sessions.seen[0]?.query.keys, "pump");
});

test("an unavailable guest route is a refusal before any request", async ({
  onTestFinished,
}) => {
  const sessions = await withWebSessions(
    asvzKit,
    {},
    {
      accounts: [],
      functions: serve(getLessonLive).pipe(
        Layer.provide(Layer.mergeAll(publicLayer, paceLayer(1)))
      ),
      settings: { routes: { "asvz/_guest": { runs_on: "device" } } },
    }
  );
  onTestFinished(sessions.close);
  const result = await sessions.run(call(getLesson, { lesson_id: 800_001 }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof SessionRefused
  );
  assert.deepEqual(sessions.seen, []);
});
