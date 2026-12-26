import assert from "node:assert/strict";

import { call } from "iii-effect";
import { shownInFull } from "person-approval";
import { GateStandIn } from "person-approval/testing";
import { test } from "vitest";

import { askAction, callAction, callSensitive } from "../src/contracts.ts";
import { withHome } from "../src/testing.ts";
import { fakeBackend, flatOf } from "./fake-backend.ts";

const room = {
  action: "climate.set_temperature",
  target: { areas: ["home-assistant:living_room"] },
  data: { temperature: 22 },
};

const house = (count: number) => {
  const flat = flatOf();
  const heater = flat.states.find((state) => state.entity === "climate.living");
  assert.ok(heater);
  flat.states = Array.from({ length: count }, (_, i) => ({
    ...heater,
    area: "living_room",
    entity: `climate.living_room_radiator_${i + 1}`,
    name: `Living room radiator ${i + 1}`,
    attributes: { temperature: 17 + i },
  }));
  return fakeBackend("home-assistant", flat);
};

test("four room thermostats fit one approval with every ID and previous setpoint", async () => {
  const gate = new GateStandIn();
  const { live, fake } = house(4);
  const { run } = withHome([...live, gate.consume], {
    caller: { worker: "harness" },
  });
  const result = await run(call(askAction, room));
  assert.ok(result._tag === "Success");
  const { quote, words } = result.success;
  assert.ok(shownInFull(words), words);
  assert.match(words, /home-assistant/u);
  assert.match(words, /climate.set_temperature/u);
  assert.match(words, /22 °C/u);
  for (const [i, state] of fake.flat.states.entries()) {
    assert.ok(words.includes(state.entity.split(".")[1] ?? state.entity));
    assert.ok(words.includes(`${17 + i} °C`));
  }
  assert.deepEqual(fake.acted, []);
  const input = { quote, words };
  gate.allow(callSensitive, input, "session");
  const ran = await run(
    call(callSensitive, input, { metadata: { __harness_session: "session" } })
  );
  assert.equal(ran._tag, "Success");
  assert.deepEqual(fake.acted, [
    {
      action: room.action,
      data: room.data,
      target: { entities: fake.flat.states.map((s) => s.entity) },
    },
  ]);
});

test("an oversized temperature request asks for fewer targets before creating a quote", async () => {
  const { live, fake } = house(12);
  const { run } = withHome(live);
  const asked = await run(call(askAction, room));
  assert.ok(asked._tag === "Failure" && asked.failure._tag === "Refused");
  assert.match(asked.failure.reason, /fewer/u);
  assert.deepEqual(fake.acted, []);
});

test("an area quote keeps a withheld thermostat and its old temperature private", async () => {
  const { live, fake } = house(1);
  const { run } = withHome(live, { settings: { withheld: ["climate"] } });
  const asked = await run(call(askAction, room));
  assert.ok(asked._tag === "Success");
  assert.match(asked.success.words, /home-assistant:living_room/u);
  assert.doesNotMatch(JSON.stringify(asked), /radiator|17 °C/iu);
  assert.deepEqual(fake.acted, []);
});

test("a boiler can be exempt but an explicit always-ask name still wins", async () => {
  const { live } = fakeBackend("fake");
  const input = {
    action: "water_heater.set_temperature",
    target: { entities: ["fake:water_heater.boiler"] },
    data: { temperature: 51 },
  };
  const exempt = ["water_heater"];
  const normal = withHome(live, {
    settings: { sensitive: { withoutAsking: exempt } },
  });
  const allowed = await normal.run(call(callAction, input));
  assert.equal(allowed._tag, "Success");
  const strict = withHome(live, {
    settings: { sensitive: { withoutAsking: exempt, entities: ["*boiler*"] } },
  });
  const blocked = await strict.run(call(callAction, input));
  assert.ok(blocked._tag === "Failure" && blocked.failure._tag === "Sensitive");
});

test("a climate exception still asks for fridges and freezers by ID or device name", async () => {
  const { live, fake } = fakeBackend("fake");
  fake.flat.facts.set("climate.living", { deviceName: "Chest freezer" });
  const { run } = withHome(live, {
    settings: { sensitive: { withoutAsking: ["climate"] } },
  });
  const calls = ["fake:climate.fridge", "fake:climate.living"].map(
    async (entity) =>
      await run(
        call(callAction, {
          action: "climate.set_temperature",
          target: { entities: [entity] },
          data: { temperature: 20 },
        })
      )
  );
  const results = await Promise.all(calls);
  for (const result of results) {
    assert.ok(result._tag === "Failure" && result.failure._tag === "Sensitive");
  }
  assert.deepEqual(fake.acted, []);
});
