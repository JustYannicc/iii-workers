// The home layer in front of this backend: the layer's functions called as an agent would, the
// real provider operations answering from the fake Home Assistant.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { callAction, listStates } from "smart-home/contracts";
import { withHomeOver } from "smart-home/testing";
import { test } from "vitest";

import { reach } from "../src/contracts.ts";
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

test("the layer lists this backend's states under home-assistant: ids", async () => {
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

test("the layer refuses unlocking as Sensitive before anything reaches Home Assistant", async () => {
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

test("a room or a device reaches the same as the entities it resolved to, so what a person allowed is compared alike", async () => {
  // Called as the layer, the only caller reach answers.
  const { run } = withHomeOver(backendLayer(newFake()), providers, {
    caller: { worker: "smart-home" },
  });
  const cases = [
    { action: "homeassistant.turn_off", target: { areas: ["garage"] } },
    { action: "homeassistant.turn_off", target: { areas: ["kitchen"] } },
    { action: "cover.open_cover", target: { devices: ["dev-relay"] } },
    { action: "light.turn_on", target: { areas: ["living_room"] } },
    { action: "scene.turn_on", target: { entities: ["scene.movie"] } },
    { action: "light.turn_off", target: { entities: ["group.outside"] } },
  ];
  const compared = await Promise.all(
    cases.map(async (asked) => {
      const first = await run(call(reach, asked));
      assert.ok(first._tag === "Success");
      const { entities } = first.success;
      assert.ok(entities.length > 0, JSON.stringify(asked));
      const again = await run(
        call(reach, {
          action: asked.action,
          target: {
            entities: entities.flatMap(({ entity, targeted }) =>
              targeted ? [entity] : []
            ),
          },
        })
      );
      assert.ok(again._tag === "Success");
      return [entities, again.success.entities].map((each) =>
        each.map(({ entity }) => entity).toSorted((a, b) => a.localeCompare(b))
      );
    })
  );
  for (const [first, again] of compared) {
    assert.deepEqual(again, first);
  }
});
