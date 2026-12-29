// What a question may only count is decided by what is known of an entity, however the call reaches it:
// by its device, by what it measures, and by what it is called.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import { askAction } from "../src/contracts.ts";
import type { State } from "../src/contracts/shapes.ts";
import { firstLine } from "../src/question.ts";
import type { HomeOptions } from "../src/testing.ts";
import { withHome } from "../src/testing.ts";
import { fakeBackend, flatOf } from "./fake-backend.ts";

type Entity = readonly [string, string, Partial<State>?];

/** The fake flat with entities of a test's own, all in the room `den`. */
const flatWith = (entities: readonly Entity[]) => {
  const flat = flatOf();
  const [like] = flat.states;
  assert.ok(like);
  flat.states.push(
    ...entities.map(([entity, name, extra]) => ({
      ...like,
      area: "den",
      attributes: {},
      device: null,
      deviceClass: null,
      entity,
      kind: entity.slice(0, entity.indexOf(".")),
      name,
      ...extra,
    }))
  );
  return flat;
};

const wordsOf = async (
  input: typeof askAction.input.Type,
  flat = flatOf(),
  settings: HomeOptions["settings"] = {}
) => {
  const { live } = fakeBackend("fake", flat);
  const { run } = withHome(live, { settings });
  const asked = await run(call(askAction, input));
  assert.ok(asked._tag === "Success", JSON.stringify(asked));
  return asked.success.words;
};

const lights = (count: number): Entity[] =>
  Array.from({ length: count }, (_, index) => [
    `light.den_${index}`,
    `Den lamp ${index}`,
  ]);

const turnOffTheDen = {
  action: "homeassistant.turn_off",
  target: { areas: ["fake:den"] },
};

const COMFORT: Entity = [
  "number.den_comfort",
  "Comfort",
  { state: "19", unit: "°C" },
];

test("scene.apply names the relay of a garage and of a lock by their devices, as a target does", async () => {
  const flat = flatWith([...lights(9), COMFORT]);
  const words = await wordsOf(
    {
      action: "scene.apply",
      backend: "fake",
      data: {
        entities: {
          ...Object.fromEntries(lights(9).map(([entity]) => [entity, "on"])),
          // As Home Assistant takes them: any case, padded.
          " Switch.Relay_7": "on",
          "number.den_comfort": 30,
          "switch.channel": "on",
        },
      },
    },
    flat
  );
  const line = firstLine(words);
  assert.match(line, /switch\.relay_7 to "on"/u);
  assert.match(line, /switch\.channel to "on"/u);
  assert.match(line, /"Comfort" \(number\) from 19 °C to 30 °C/u);
  assert.match(line, /; 9 lights\. Open the whole call/u);
});

test("scene.apply says what a group entity it sets holds", async () => {
  const flat = flatWith([["cover.den_all", "All covers"]]);
  flat.members.set("cover.den_all", ["cover.garage"]);
  const words = await wordsOf(
    {
      action: "scene.apply",
      backend: "fake",
      data: { entities: { "cover.den_all": "open" } },
    },
    flat
  );
  assert.match(words, /cover\.den_all \(All covers, in fake:den\) to "open"/u);
  assert.match(words, /may open or close fake:cover\.garage/u);
});

test("scene.apply without a map of entities, or with an id that is none, is refused", async () => {
  const { live } = fakeBackend("fake");
  const { run } = withHome(live);
  const results = await Promise.all(
    [["lock.front_door"], { front_door: "unlocked" }].map(
      async (entities) =>
        await run(
          call(askAction, {
            action: "scene.apply",
            backend: "fake",
            data: { entities },
          })
        )
    )
  );
  for (const result of results) {
    assert.ok(result._tag === "Failure" && result.failure._tag === "Refused");
  }
});

test("a temperature number is named with both values, written as a number or as text", async () => {
  const numbers = Array.from({ length: 3 }, (_, index): Entity => [
    `number.den_${index}`,
    `Offset ${index}`,
    { deviceClass: "temperature", state: "19", unit: "°C" },
  ]);
  const set = {
    action: "number.set_value",
    target: { areas: ["fake:den"] },
  };
  const flat = flatWith(numbers);
  const [asText, asNumber] = await Promise.all([
    wordsOf({ ...set, data: { value: " 28 " } }, flat),
    wordsOf({ ...set, data: { value: 28 } }, flat),
  ]);
  for (const words of [asText, asNumber]) {
    for (const [, name] of numbers) {
      assert.ok(
        words.includes(`(${name}, in fake:den) from 19 °C to 28 °C`),
        words
      );
    }
  }
});

test("a heater asked for a temperature written as text says that temperature", async () => {
  const words = await wordsOf({
    action: "climate.set_temperature",
    data: { temperature: "28" },
    target: { entities: ["fake:climate.living"] },
  });
  assert.match(words, /from unknown to 28 °C/u);
});

test("a scene that sets a temperature number says so, with what it is now", async () => {
  const flat = flatWith([...lights(9), COMFORT]);
  flat.members.set("scene.leaving", [
    "number.den_comfort",
    ...lights(9).map(([entity]) => entity),
  ]);
  const words = await wordsOf(
    {
      action: "scene.turn_on",
      target: { entities: ["fake:scene.leaving"] },
    },
    flat
  );
  assert.match(
    firstLine(words),
    /may change "Comfort" \(number\), now 19 °C; 9 lights/u
  );
});

test("what is called a gate, a door, a valve, an oven or a heater is named, of any kind that can be one", async () => {
  const guarded: readonly Entity[] = [
    ["switch.den_1", "Hoftor"],
    ["switch.den_2", "Gartentür"],
    ["button.den_1", "Einfahrtstor"],
    ["input_boolean.den_1", "Garage"],
    ["switch.den_3", "Backofen"],
    ["switch.den_4", "Kettle"],
    ["switch.den_5", "Sauna"],
    ["switch.den_6", "Wasserventil"],
    ["fan.den_1", "Space heater"],
    ["humidifier.den_1", "Heizgerät"],
    ["light.den_x", "Gate relay"],
  ];
  const lines = await Promise.all(
    guarded.map(async (entity) =>
      firstLine(await wordsOf(turnOffTheDen, flatWith([...lights(9), entity])))
    )
  );
  for (const [index, [, name]] of guarded.entries()) {
    assert.ok((lines[index] ?? "").includes(`"${name}" (`), lines[index]);
  }
});

test("what only sounds like one is counted", async () => {
  const words = await wordsOf(
    turnOffTheDen,
    flatWith([
      ...lights(9),
      ["fan.den_1", "Ventilator"],
      ["switch.den_1", "Monitor"],
      ["switch.den_2", "Schaltaktor"],
      ["switch.den_3", "Temperatur Anzeige"],
      ["switch.den_4", "Outdoor speakers"],
      ["switch.den_5", "Child lock"],
    ])
  );
  assert.match(firstLine(words), /: 9 lights, 5 switches, 1 fan\. Open/u);
});

test("a door opener on a thermostat's device is named, its child lock is not", async () => {
  const flat = flatWith([
    ...lights(9),
    ["climate.den", "Hall thermostat"],
    ["switch.den_1", "Front door opener"],
    ["switch.den_2", "Child lock"],
  ]);
  for (const entity of ["switch.den_1", "switch.den_2"]) {
    flat.facts.set(entity, {
      deviceName: "Hall thermostat",
      siblings: [{ deviceClass: null, entity: "climate.den", kind: "climate" }],
    });
  }
  const words = await wordsOf(turnOffTheDen, flat);
  assert.match(
    firstLine(words),
    /"Hall thermostat" \(climate\); "Front door opener" \(switch\); 9 lights, 1 switch\./u
  );
});

test("a heater that does what its author wrote says so beside its temperatures", async () => {
  const flat = flatOf();
  flat.facts.set("climate.living", { opaque: true });
  const words = await wordsOf(
    {
      action: "climate.set_temperature",
      data: { temperature: 22 },
      target: { entities: ["fake:climate.living"] },
    },
    flat
  );
  assert.match(words, /to 22 °C \(can do more than is listed here\)/u);
});

test("a command or a raw message says that its reach is unknown", async () => {
  const asked = await Promise.all(
    [
      { action: "shell_command.backup" },
      { action: "mqtt.publish", data: { payload: "ON", topic: "door/set" } },
      { action: "zha.permit", data: { ieee: "00:11" } },
    ].map(async (input) => await wordsOf({ ...input, backend: "fake" }))
  );
  for (const words of asked) {
    assert.match(words, /Reaches: what your home does not say$/u);
  }
});

test("a name says it with its number, its ending and its motor", async () => {
  const guarded = [
    "Haustüre",
    "Tür1",
    "Door2",
    "Heater2",
    "Tormotor",
    "Toraktor",
    "Türsummer",
    "Key lock",
    "Herdplatte",
    "Kaffeemaschine",
    "Ofenschalter",
    "Saunarelais",
    "Herdschalter",
    "Backofensteuerung",
    "Türverriegelung",
    "Türriegel",
    "Toröffnung",
    "Gartenpforte",
    "Türschließer",
  ];
  const lines = await Promise.all(
    guarded.map(async (name) =>
      firstLine(
        await wordsOf(
          turnOffTheDen,
          flatWith([...lights(9), ["switch.den_x", name]])
        )
      )
    )
  );
  for (const [index, name] of guarded.entries()) {
    assert.ok((lines[index] ?? "").includes(`"${name}" (switch)`), name);
  }
});

test("lamps that dim are counted, whatever garage they hang in; one that only goes on and off is named", async () => {
  const lamps = Array.from({ length: 8 }, (_, index): Entity => [
    `light.garage_${index}`,
    `Garage lamp ${index}`,
  ]);
  const flat = flatWith([...lamps, ["light.den_relay", "Garage relay"]]);
  for (const [entity] of lamps) {
    flat.facts.set(entity, { deviceName: "Garage lamps", dimmable: true });
  }
  const words = await wordsOf(turnOffTheDen, flat);
  assert.match(firstLine(words), /: "Garage relay" \(light\); 8 lights\./u);
});

test("a radiator's own valve switch is counted beside it", async () => {
  const rooms = ["a", "b", "c"];
  const flat = flatWith(
    rooms.flatMap((room): Entity[] => [
      [`climate.den_${room}`, `Radiator ${room}`],
      [`switch.den_${room}`, "Valve detection"],
    ])
  );
  for (const room of rooms) {
    flat.facts.set(`switch.den_${room}`, {
      deviceName: `Radiator ${room}`,
      siblings: [
        { deviceClass: null, entity: `climate.den_${room}`, kind: "climate" },
      ],
    });
  }
  const words = await wordsOf(turnOffTheDen, flat);
  assert.match(firstLine(words), /"Radiator c" \(climate\); 3 switches\./u);
});

test("a home's water and gas valves are named, also on a controller that has a heater", async () => {
  const flat = flatWith([
    ...lights(9),
    ["climate.den", "Heating circuit"],
    ["switch.den_1", "Main water valve"],
    ["switch.den_2", "Gasventil"],
    ["switch.den_3", "Valve detection"],
  ]);
  for (const entity of ["switch.den_1", "switch.den_2", "switch.den_3"]) {
    flat.facts.set(entity, {
      deviceName: "Controller",
      siblings: [{ deviceClass: null, entity: "climate.den", kind: "climate" }],
    });
  }
  const line = firstLine(await wordsOf(turnOffTheDen, flat));
  assert.match(line, /"Main water valve" \(switch\)/u);
  assert.match(line, /"Gasventil" \(switch\)/u);
  assert.match(line, /; 9 lights, 1 switch\./u);
});

test("lamps that dim are counted, whatever the floor's rules say of their ids, but by the person's own", async () => {
  const lamps = ["garage_door", "server_room"].flatMap((room) =>
    Array.from({ length: 8 }, (_, index): Entity => [
      `light.${room}_${index}`,
      `Lamp ${room} ${index}`,
    ])
  );
  const flat = flatWith(lamps);
  for (const [entity] of lamps) {
    flat.facts.set(entity, { dimmable: true });
  }
  assert.match(firstLine(await wordsOf(turnOffTheDen, flat)), /: 16 lights\./u);
  const own = await wordsOf(turnOffTheDen, flat, {
    sensitive: { entities: ["light.server_room_3"] },
  });
  assert.match(
    firstLine(own),
    /: "Lamp server_room 3" \(light\); 15 lights\./u
  );
});

test("a heater on a dimmer is named; a lamp in the boiler room or over the stove is not", async () => {
  const names = [
    "Infrarotheizung Terrasse",
    "Patio heater",
    "Heizraum Decke",
    "Stove light",
    "Kaffeetisch",
  ];
  const flat = flatWith([
    ...lights(9),
    ...names.map((name, index): Entity => [`light.den_x${index}`, name]),
  ]);
  for (const index of names.keys()) {
    flat.facts.set(`light.den_x${index}`, { dimmable: true });
  }
  assert.match(
    firstLine(await wordsOf(turnOffTheDen, flat)),
    /: "Infrarotheizung Terrasse" \(light\); "Patio heater" \(light\); 12 lights\./u
  );
});

test("a call that names one backend and would run on another is refused", async () => {
  const here = fakeBackend("fake");
  const there = fakeBackend("cabin");
  const { run } = withHome([...here.live, ...there.live]);
  const refused = await Promise.all(
    [
      {
        action: "scene.apply",
        backend: "fake",
        data: { entities: { "lock.front_door": "unlocked" } },
        target: { entities: ["cabin:lock.front_door"] },
      },
      {
        action: "lock.unlock",
        backend: "fake",
        target: { entities: ["cabin:lock.front_door"] },
      },
    ].map(async (input) => await run(call(askAction, input)))
  );
  const reasons = refused.map((result) => {
    assert.ok(result._tag === "Failure" && result.failure._tag === "Refused");
    return result.failure.reason;
  });
  assert.match(reasons[0] ?? "", /takes no target/u);
  assert.match(reasons[1] ?? "", /not on fake/u);
});
