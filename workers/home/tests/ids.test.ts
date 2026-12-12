// Ids are checked where they enter the layer, whatever a backend does with them: an id that could
// become a path, a query or another backend's id never reaches a backend.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";

import {
  callAction,
  getDevice,
  getState,
  history,
  image,
  listDevices,
} from "../src/contracts.ts";
import { withHome } from "../src/testing.ts";
import { fakeBackend } from "./fake-backend.ts";

const BAD = [
  "fake:camera.x/../../api/config",
  "fake:../api/states",
  "fake:/etc/passwd",
  "fake:https://example.com/x",
  "fake:camera.hall?x=1",
  "fake:camera.hall#x",
  "fake:camera.%2e%2e",
  "fake:light..ceiling",
  "fake:light.ceiling ",
  "fake:light.ceiling:other",
  "fake:",
  "light.ceiling",
  "Fake:light.ceiling",
];

await test("an id that is not plain parts is refused before any backend is asked", async () => {
  const { fake, live } = fakeBackend("fake");
  const { run } = withHome(live);
  const from = "2026-12-11T00:00:00Z";
  const outcomes = await Promise.all(
    BAD.flatMap((id) => [
      run(call(getState, { entity: id })),
      run(call(image, { entity: id })),
      run(call(getDevice, { device: id })),
      run(call(listDevices, { area: id })),
      run(call(history, { entities: [id], from })),
      run(
        call(callAction, {
          action: "light.turn_on",
          target: { entities: [id] },
        })
      ),
      run(
        call(callAction, { action: "light.turn_on", target: { areas: [id] } })
      ),
      run(
        call(callAction, {
          action: "light.turn_on",
          target: { devices: [id] },
        })
      ),
    ])
  );
  for (const [at, outcome] of outcomes.entries()) {
    assert.ok(outcome._tag === "Failure", `${BAD[Math.floor(at / 8)]}`);
  }
  assert.deepEqual(fake.acted, []);
  assert.deepEqual(fake.reached, []);
});

await test("a plain id passes", async () => {
  const { live } = fakeBackend("fake");
  const { run } = withHome(live);
  const result = await run(call(getState, { entity: "fake:light.ceiling" }));
  assert.ok(result._tag === "Success");
});

await test("a target of everything or nothing is refused before any backend is asked", async () => {
  const { fake, live } = fakeBackend("fake");
  const { run } = withHome(live);
  const outcomes = await Promise.all(
    ["fake:all", "fake:ALL", "fake:none"].flatMap((id) => [
      run(
        call(callAction, {
          action: "light.turn_off",
          target: { entities: [id] },
        })
      ),
      run(
        call(callAction, { action: "light.turn_off", target: { areas: [id] } })
      ),
      run(
        call(callAction, {
          action: "light.turn_off",
          target: { devices: [id] },
        })
      ),
    ])
  );
  for (const outcome of outcomes) {
    assert.ok(outcome._tag === "Failure");
  }
  assert.deepEqual(fake.acted, []);
  assert.deepEqual(fake.reached, []);
});
