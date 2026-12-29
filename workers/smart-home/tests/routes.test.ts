// What no function can do has a function that says so, and where a person does it instead; and a
// backend takes act and reach from the layer alone.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { call, defineFunction, implement } from "iii-effect";
import { test } from "vitest";

import {
  confirmPlayed,
  editAutomation,
  editDashboard,
  installAddon,
  manageUsers,
  pairDevice,
  restoreBackup,
  startAppliance,
  streamCamera,
} from "../src/contracts.ts";
import { providerContracts } from "../src/contracts/provider.ts";
import { withHome } from "../src/testing.ts";
import { fakeBackend } from "./fake-backend.ts";

test("each thing no function can do refuses with NotPossible, why and where instead", async () => {
  const { fake, live } = fakeBackend("fake");
  const { run } = withHome(live);
  const outcomes = await Promise.all([
    run(call(pairDevice, {})),
    run(call(streamCamera, { camera: "fake:camera.hall" })),
    run(call(editAutomation, {})),
    run(call(confirmPlayed, { player: "fake:media_player.speaker" })),
    run(call(startAppliance, { appliance: "fake:sensor.washer_status" })),
    run(call(editDashboard, {})),
    run(call(installAddon, {})),
    run(call(restoreBackup, {})),
    run(call(manageUsers, {})),
  ]);
  const failures = outcomes.map((outcome) => {
    assert.ok(outcome._tag === "Failure");
    assert.ok(outcome.failure._tag === "NotPossible", outcome.failure._tag);
    assert.ok(outcome.failure.reason.length > 0);
    return outcome.failure;
  });
  // Every one names a route but the appliance, which nothing can start unarmed.
  assert.deepEqual(
    failures.map((failure) => failure.route !== null),
    [true, true, true, true, false, true, true, true, true]
  );
  assert.deepEqual(fake.acted, []);
  assert.deepEqual(fake.reached, []);
});

test("restoring a backup and managing users administer: no approval of one call bounds them", () => {
  assert.equal(restoreBackup.onBehalf, "administers");
  assert.equal(manageUsers.onBehalf, "administers");
});

const direct = providerContracts("fake");

/** A worker that is not the layer calling the backend directly. */
const around = defineFunction({
  description: "Calls a backend around the layer.",
  error: Schema.Unknown,
  id: "stranger::around",
  input: Schema.Struct({ reach: Schema.Boolean }),
  output: Schema.Struct({ ran: Schema.Boolean }),
});
const unlock = {
  action: "lock.unlock",
  target: { entities: ["lock.front_door"] },
};
const aroundLive = implement(around, ({ reach }) =>
  reach
    ? call(direct.reach, unlock).pipe(Effect.as({ ran: true }))
    : call(direct.act, unlock).pipe(Effect.as({ ran: true }))
);

test("a backend's act and reach refuse any caller but the layer", async () => {
  const { fake, live } = fakeBackend("fake");
  const { run } = withHome([...live, aroundLive], { workerName: "stranger" });
  const [around1, around2, fromNowhere] = await Promise.all([
    run(call(around, { reach: false })),
    run(call(around, { reach: true })),
    // And from no worker at all.
    run(call(direct.act, unlock)),
  ]);
  // Through another worker the refusal arrives as its message.
  for (const outcome of [around1, around2]) {
    assert.ok(outcome._tag === "Failure");
    assert.match(JSON.stringify(outcome.failure), /refused the call/u);
  }
  // Called directly, it says why in its reason.
  assert.ok(
    fromNowhere._tag === "Failure" &&
      fromNowhere.failure._tag === "Refused" &&
      /only the smart-home layer/u.test(fromNowhere.failure.reason)
  );
  assert.deepEqual(fake.acted, []);
  assert.deepEqual(fake.reached, []);
});
