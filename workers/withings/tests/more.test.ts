// Withings' reads beyond the layer's shapes (ECGs, goals), the one change it lets an app make, and
// the functions that refuse what its public API does not give.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect } from "effect";
import { NotOffered, NotPossible } from "health/backend";
import { call } from "iii-effect";

import {
  addMeasure,
  coaching,
  confirmMeasures,
  exportData,
  getGoals,
  getHeart,
  healthScore,
  listHeart,
  programs,
  readiness,
  scores,
  setGoals,
  setReminders,
  share,
  sleepScore,
  watchChanges,
  workoutRoute,
} from "../src/contracts.ts";
import { actionOf, fake, withings } from "./fixtures.ts";

await test("ECGs come with their AFib result in words, and a BPM Core's blood pressure and stethoscope beside them", async () => {
  const stand = withings(fake());
  const result = await stand.run(
    call(listHeart, { start: "2025-12-01T00:00:00Z" })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(stand.sent[0]?.query, {
    action: "list",
    startdate: "1764547200",
  });
  assert.deepEqual(result.success.recordings, [
    {
      afib: "negative",
      at: "2025-12-10T20:53:20Z",
      device: "ScanWatch 2",
      heart_rate: 64,
      signal: 4001,
    },
    {
      afib: "inconclusive",
      at: "2025-12-09T17:06:40Z",
      blood_pressure: { diastolic: 78, systolic: 121 },
      device: "BPM Core",
      heart_rate: 70,
      signal: 4002,
      valve_disease: 0,
    },
  ]);
  assert.equal(result.success.more, false);
});

await test("one ECG's trace comes back with its rate and where the device was worn", async () => {
  const stand = withings(fake());
  const result = await stand.run(call(getHeart, { signal: 4001 }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(stand.sent[0]?.query, { action: "get", signalid: "4001" });
  assert.deepEqual(result.success, {
    device: "Move ECG",
    heart_rate: 64,
    hz: 300,
    microvolts: [-12, 40, 98_765, 25, -8],
    wear_position: "left wrist",
  });
});

await test("goals read as Withings keeps them, the weight decoded", async () => {
  const result = await withings(fake()).run(call(getGoals, {}));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    sleep_seconds: 28_800,
    steps: 9000,
    weight_kg: 61.234,
  });
});

await test("answering whose a weigh-in is sends Withings' Confirmuser for that group", async () => {
  const stand = withings(fake());
  const result = await stand.run(
    call(confirmMeasures, { group: 102, theirs: false })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, { group: 102, theirs: false });
  const [sent] = stand.sent;
  assert.equal(stand.sent.length, 1);
  assert.ok(sent !== undefined);
  assert.equal(actionOf(sent), "/v2/measure confirmuser");
  assert.deepEqual(sent.query, {
    action: "confirmuser",
    grpid: "102",
    is_confirmed: "false",
  });
});

await test("what Withings shows only in its own app is refused with NotOffered, naming that app as the route, and nothing is sent", async () => {
  const stand = withings(fake());
  const calls = [
    call(healthScore, {}).pipe(Effect.asVoid),
    call(readiness, {}).pipe(Effect.asVoid),
    call(scores, {}).pipe(Effect.asVoid),
    call(sleepScore, { date: "2026-12-10" }).pipe(Effect.asVoid),
    call(workoutRoute, { workout: 7001 }).pipe(Effect.asVoid),
  ];
  const results = await Promise.all(
    calls.map(async (one) => await stand.run(one))
  );
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotOffered,
      JSON.stringify(result)
    );
    assert.equal(result.failure.provider, "withings");
    assert.match(result.failure.route, /^Withings' own app/u);
    assert.match(result.failure.message, /^withings does not offer the /u);
    assert.match(result.failure.message, /It needs Withings' own app/u);
  }
  assert.equal(stand.sent.length, 0);
});

await test("what no route reaches is refused with NotPossible, naming where a person does it instead, and nothing is sent", async () => {
  const stand = withings(fake());
  const calls = [
    call(programs, {}).pipe(Effect.asVoid),
    call(coaching, {}).pipe(Effect.asVoid),
    call(addMeasure, { type: 1, value: 70 }).pipe(Effect.asVoid),
    call(setGoals, { steps: 10_000 }).pipe(Effect.asVoid),
    call(share, {}).pipe(Effect.asVoid),
    call(exportData, {}).pipe(Effect.asVoid),
    call(setReminders, {}).pipe(Effect.asVoid),
  ];
  const results = await Promise.all(
    calls.map(async (one) => await stand.run(one))
  );
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotPossible,
      JSON.stringify(result)
    );
    assert.match(result.failure.route ?? "", /Withings' own app/u);
    assert.ok(result.failure.reason.length > 0);
  }
  assert.equal(stand.sent.length, 0);
});

await test("being told of changes is refused with NotOffered, naming the health layer's changes as the route, and nothing is sent", async () => {
  const stand = withings(fake());
  const result = await stand.run(call(watchChanges, {}));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotOffered,
    JSON.stringify(result)
  );
  assert.equal(result.failure.provider, "withings");
  assert.match(result.failure.reason, /address on the internet/u);
  assert.match(result.failure.route, /health::changes::list/u);
  assert.match(result.failure.route, /health::on-changed/u);
  assert.equal(stand.sent.length, 0);
});

await test("making an archive is a write of the person's own account that says why it cannot yet", () => {
  assert.equal(exportData.onBehalf, "nobody_else");
  assert.equal(exportData.readOnly, undefined);
  assert.ok((exportData.refuses ?? "").trim() !== "");
});
