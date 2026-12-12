// The home layer in front of this backend: the layer's functions called as an agent would, the
// real provider operations answering from the fake Home Assistant.
import assert from "node:assert/strict";
import { test } from "node:test";

import { callAction, listStates } from "home/contracts";
import { withHomeOver } from "home/testing";
import { call } from "iii-effect";

import { actLive, reachLive } from "../src/handlers/act.ts";
import { browseLive, searchLive } from "../src/handlers/media.ts";
import {
  actionsLive,
  areasLive,
  devicesLive,
  historyLive,
  imageLive,
  infoLive,
  statesLive,
} from "../src/handlers/read.ts";
import { backendLayer, newFake } from "./fake-ha.ts";

const providers = [
  infoLive,
  areasLive,
  devicesLive,
  statesLive,
  actionsLive,
  reachLive,
  actLive,
  historyLive,
  imageLive,
  searchLive,
  browseLive,
];

/** The layer with this backend behind it, on one test worker named as the layer, which is the
 * only caller the backend's act and reach take. */
const home = () => {
  const fake = newFake();
  const backend = backendLayer(fake);
  return { fake, ...withHomeOver(backend, providers) };
};

await test("the layer lists this backend's states under home-assistant: ids", async () => {
  const { run } = home();
  const result = await run(call(listStates, {}));
  assert.ok(result._tag === "Success");
  const ids = result.success.states.map((s) => s.entity);
  assert.ok(ids.includes("home-assistant:light.ceiling"));
  assert.ok(ids.every((id) => id.startsWith("home-assistant:")));
  const remaining = result.success.states.find(
    (s) => s.entity === "home-assistant:sensor.washer_remaining_time"
  );
  assert.equal(remaining?.device, "home-assistant:dev-washer");
});

await test("the layer refuses unlocking as Sensitive before anything reaches Home Assistant", async () => {
  const { fake, run } = home();
  const result = await run(
    call(callAction, {
      action: "lock.unlock",
      target: { entities: ["home-assistant:lock.front_door"] },
    })
  );
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "Sensitive");
  assert.ok(!fake.sent.some((m) => m.type === "call_service"));
});
