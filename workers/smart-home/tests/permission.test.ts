import assert from "node:assert/strict";

import { Schema } from "effect";
import { call } from "iii-effect";
import { GateStandIn } from "person-approval/testing";
import { test } from "vitest";

import {
  activateScene,
  askAction,
  callAction,
  callSensitive,
  commandVacuum,
  control,
  getState,
  listActions,
  play,
  runAutomation,
} from "../src/contracts.ts";
import { Sensitive, settings } from "../src/settings.ts";
import { withHome } from "../src/testing.ts";
import { fakeBackend, flatOf } from "./fake-backend.ts";

const HEATER = "fake:climate.living";
const TANK = "fake:water_heater.tank";
const LAMP = "fake:light.ceiling";
const SPEAKER = "fake:media_player.speaker";
const lights = (...entities: string[]) => ({
  action: "light.turn_on",
  target: { entities },
});
const set = (id: string, temperature: number) => ({
  action:
    id === TANK ? "water_heater.set_temperature" : "climate.set_temperature",
  data: { temperature },
  target: { entities: [id] },
});

test("reading stays free and changes ask even when an automation was already trusted", async () => {
  const { fake, live } = fakeBackend("fake");
  const { run } = withHome(live, {
    settings: { sensitive: { trusted: ["fake:automation.morning"] } },
  });
  const read = await run(call(getState, { entity: HEATER }));
  assert.equal(read._tag, "Success");
  const changes = await Promise.all([
    run(call(callAction, lights(LAMP))),
    run(call(callAction, set(HEATER, 21))),
    run(call(callAction, set(TANK, 50))),
    run(
      call(callAction, {
        action: "cover.stop_cover",
        target: { entities: ["fake:cover.blind"] },
      })
    ),
    run(call(runAutomation, { automation: "fake:automation.morning" })),
    run(call(commandVacuum, { command: "dock", vacuum: "fake:vacuum.robot" })),
    run(call(control, { command: "pause", players: [SPEAKER] })),
    run(
      call(play, {
        media: "library://track/1",
        players: [SPEAKER],
        volume: 0.4,
      })
    ),
  ]);
  for (const result of changes) {
    assert.ok(result._tag === "Failure" && result.failure._tag === "Sensitive");
    assert.equal(result.failure.use, "smart-home::actions::ask");
  }
  assert.deepEqual(fake.acted, []);
});

test("a whole kind or an exact ID applies only where every reached entity is exempt", async () => {
  const one = fakeBackend("fake");
  const two = fakeBackend("second");
  const { run } = withHome([...one.live, ...two.live], {
    settings: {
      sensitive: {
        withoutAsking: [LAMP, "climate", "water_heater", "scene"],
        entities: ["water_heater.*"],
      },
    },
  });
  const inputs = [
    lights(LAMP),
    lights(LAMP, "second:light.ceiling"),
    lights(LAMP, "fake:light.desk"),
    set(HEATER, 21),
    set(HEATER, 31),
    set(TANK, 50),
    set("fake:climate.attic", 70),
    set("fake:climate.bare", 21),
    { action: "light.turn_on", backend: "fake" },
  ];
  const outcomes = await Promise.all(
    inputs.map(async (input) => {
      const result = await run(call(callAction, input));
      return result._tag === "Failure" ? result.failure._tag : "ran";
    })
  );
  assert.deepEqual(outcomes, [
    "ran",
    "Sensitive",
    "Sensitive",
    "ran",
    "Sensitive",
    "Sensitive",
    "ran",
    "Sensitive",
    "Sensitive",
  ]);
  assert.deepEqual(two.fake.acted, []);
  assert.equal(one.fake.acted.length, 3);
  const actions = await run(call(listActions, {}));
  assert.ok(actions._tag === "Success");
  assert.equal(
    actions.success.actions.find((each) => each.action === "light.turn_on")
      ?.sensitive,
    false
  );
});

test("the console can edit each exception as text", () => {
  assert.partialDeepStrictEqual(
    Schema.toJsonSchemaDocument(Sensitive.fields.withoutAsking).schema,
    {
      type: "array",
      items: { type: "string" },
    }
  );
});

test("refreshing a light reads its state without an exception", async () => {
  const { live } = fakeBackend("fake");
  const { run } = withHome(live);
  const result = await run(
    call(callAction, {
      action: "homeassistant.update_entity",
      target: { entities: [LAMP] },
    })
  );
  assert.equal(result._tag, "Success");
});

test("settings do not accept an unqualified entity or a wildcard as an exception", () => {
  const decode = Schema.decodeUnknownSync(settings.schema);
  assert.deepEqual(
    decode({ sensitive: { trusted: ["*"] } }).sensitive.withoutAsking,
    []
  );
  for (const id of ["light.ceiling", "*", "fake:light.*"]) {
    assert.throws(() => decode({ sensitive: { withoutAsking: [id] } }));
  }
});

test("a scene and all of its members need an exception", async () => {
  const { fake, live } = fakeBackend("fake");
  fake.flat.members.set("scene.leaving", ["light.ceiling", "light.desk"]);
  const { run } = withHome(live, {
    settings: { sensitive: { withoutAsking: ["scene", LAMP] } },
  });
  const scene = { scene: "fake:scene.leaving" };
  const mixed = await run(call(activateScene, scene));
  assert.ok(mixed._tag === "Failure" && mixed.failure._tag === "Sensitive");
  assert.deepEqual(mixed.failure.matched, ["fake:light.desk"]);
  assert.deepEqual(fake.acted, []);
  fake.flat.members.set("scene.leaving", ["light.ceiling"]);
  const allowed = await run(call(activateScene, scene));
  assert.equal(allowed._tag, "Success");
});

test("an always-ask name and a custom everyday entry cannot waive a temperature check", async () => {
  const { fake, live } = fakeBackend("fake");
  fake.flat.facts.set("climate.living", { deviceName: "Living room" });
  const { run } = withHome(live, {
    settings: {
      sensitive: {
        withoutAsking: ["climate", "water_heater"],
        entities: ["*living_room*"],
        everyday: [
          {
            action: "*.set_temperature",
            data: { temperature: { kind: "range", min: 0, max: 100 } },
          },
        ],
      },
    },
  });
  const refused = await Promise.all([
    run(call(callAction, set(HEATER, 21))),
    run(call(callAction, set(TANK, 70))),
  ]);
  for (const result of refused) {
    assert.ok(result._tag === "Failure" && result.failure._tag === "Sensitive");
  }
  assert.deepEqual(fake.acted, []);
  const allowed = await run(call(callAction, set(TANK, 55)));
  assert.equal(allowed._tag, "Success");
});

test("a player exception cannot change volume before a play that needs approval", async () => {
  const { fake, live } = fakeBackend("fake");
  const { run } = withHome(live, {
    settings: { sensitive: { withoutAsking: [SPEAKER] } },
  });
  const result = await run(
    call(play, {
      media: "https://example.org/music",
      players: [SPEAKER],
      volume: 0.5,
    })
  );
  assert.ok(result._tag === "Failure" && result.failure._tag === "Sensitive");
  assert.deepEqual(fake.acted, []);
});

test("one question covers both thermostats and only its approved call runs", async () => {
  const gate = new GateStandIn();
  const flat = flatOf();
  flat.states = flat.states.map((state) =>
    state.kind === "climate"
      ? {
          ...state,
          attributes: {
            temperature: state.entity === "climate.living" ? 19 : 18,
            current_temperature: 16,
          },
        }
      : state
  );
  flat.facts.set("climate.living", { deviceName: "Lounge" });
  const { fake, live } = fakeBackend("fake", flat);
  const { run } = withHome([...live, gate.consume], {
    caller: { worker: "harness" },
  });
  const asked = await run(
    call(askAction, {
      ...set(HEATER, 22),
      target: { entities: [HEATER, "fake:climate.heatpump"] },
    })
  );
  assert.ok(asked._tag === "Success");
  const { quote, words } = asked.success;
  assert.match(words, /fake:climate\.living \(Lounge\) from 19 °C to 22 °C/u);
  assert.match(
    words,
    /fake:climate\.heatpump \(HeatPump\) from 18 °C to 22 °C/u
  );
  assert.deepEqual(fake.acted, []);
  const input = { quote, words };
  gate.allow(callSensitive, input, "session");
  const result = await run(
    call(callSensitive, input, { metadata: { __harness_session: "session" } })
  );
  assert.equal(result._tag, "Success");
  assert.deepEqual(fake.acted, [
    {
      action: "climate.set_temperature",
      data: { temperature: 22 },
      target: { entities: ["climate.living", "climate.heatpump"] },
    },
  ]);
});

test("quotes show hot water, both ends of a range and missing information without guessing", async () => {
  const flat = flatOf();
  flat.states = flat.states.map((state) =>
    state.entity === "climate.attic"
      ? { ...state, attributes: { target_temp_low: 62, target_temp_high: 72 } }
      : state
  );
  const { live } = fakeBackend("fake", flat);
  const { run } = withHome(live);
  const tank = await run(call(askAction, set(TANK, 55)));
  assert.ok(tank._tag === "Success");
  assert.match(
    tank.success.words,
    /fake:water_heater\.tank from unknown to 55 °C/u
  );
  const range = await run(
    call(askAction, {
      action: "climate.set_temperature",
      target: { entities: ["fake:climate.attic"] },
      data: { target_temp_low: 65, target_temp_high: 75 },
    })
  );
  assert.ok(range._tag === "Success");
  assert.match(
    range.success.words,
    /low from 62 °F to 65 °F, high from 72 °F to 75 °F/u
  );
});
