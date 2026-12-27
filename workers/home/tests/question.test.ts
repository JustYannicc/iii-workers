// What a person reads before a call that needs them: everything it reaches by name, or, where that is
// more than the approval card shows, a first line that counts only lights and the like and names what
// guards or heats, with the whole list below it. And what was asked is what runs.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { shownInFull } from "person-approval";
import { GateStandIn, sameToThePerson } from "person-approval/testing";
import { onTestFinished, test } from "vitest";

import {
  askAction,
  callSensitive,
  describeSensitive,
} from "../src/contracts.ts";
import type { State } from "../src/contracts/shapes.ts";
import { firstLine } from "../src/question.ts";
import type { HomeOptions } from "../src/testing.ts";
import { withHome } from "../src/testing.ts";
import { fakeBackend, flatOf } from "./fake-backend.ts";

const SESSION = "session-1";
const inSession = { metadata: { __harness_session: SESSION } };

/** Entities added to the fake flat, all in one room. */
const inRoom = (
  room: string,
  entities: readonly (readonly [string, string, Partial<State>?])[]
) => {
  const flat = flatOf();
  const [like] = flat.states;
  assert.ok(like);
  flat.states.push(
    ...entities.map(([entity, name, extra]) => ({
      ...like,
      area: room,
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

const setup = (flat = flatOf(), settings: HomeOptions["settings"] = {}) => {
  const gate = new GateStandIn();
  const { fake, live } = fakeBackend("fake", flat);
  const home = withHome([...live, gate.consume], {
    caller: { worker: "harness" },
    settings,
  });
  return { ...home, fake, gate };
};

type Run = ReturnType<typeof setup>["run"];

const ask = async (run: Run, input: typeof askAction.input.Type) => {
  const asked = await run(call(askAction, input));
  assert.ok(asked._tag === "Success", JSON.stringify(asked));
  const { quote, words } = asked.success;
  return { quote, words };
};

const lights = (count: number) =>
  Array.from(
    { length: count },
    (_, index) =>
      [`light.lounge_${index + 1}`, `Lounge lamp ${index + 1}`] as const
  );

const everything = (room: string, action = "homeassistant.turn_off") => ({
  action,
  target: { areas: [`fake:${room}`] },
});

test("a room is asked about by what is in it, a lock before the lights", async () => {
  const { run } = setup(
    inRoom("den", [
      ["light.den", "Den lamp"],
      ["lock.den", "Den door"],
      // A sensor is not turned off, so it is no part of what happens.
      ["sensor.den", "Den temperature"],
    ])
  );
  const { words } = await ask(run, everything("den"));
  assert.equal(
    words,
    "homeassistant.turn_off on everything in fake:den. Reaches: fake:lock.den (Den door, in fake:den); fake:light.den (Den lamp, in fake:den)"
  );
});

test("a room too full for the card counts lights and speakers, names the rest, and lists all of it below", async () => {
  const flat = inRoom("lounge", [
    ...lights(9),
    ["media_player.lounge_a", "Lounge left"],
    ["media_player.lounge_b", "Lounge right"],
    ["cover.lounge", "Lounge blind", { deviceClass: "blind" }],
    ["switch.lounge_oven", "Lounge oven"],
    ["camera.lounge", "Lounge camera"],
  ]);
  const { run } = setup(flat);
  const { quote, words } = await ask(run, everything("lounge"));
  const line = firstLine(words);
  assert.equal(
    line,
    'homeassistant.turn_off on everything in fake:lounge: "Lounge blind" (cover); "Lounge oven" (switch); "Lounge camera" (camera); 9 lights, 2 players. Open the whole call for all of it.'
  );
  assert.ok(shownInFull(line));
  // Nothing that was only counted is missing from the words, so they never fit the card.
  assert.ok(!shownInFull(words));
  for (const { area, entity, name } of flat.states) {
    if (area === "lounge") {
      assert.ok(words.includes(`- fake:${entity} (${name}, in fake:lounge)`));
    }
  }
  // The card's line is the first one.
  const described = await run(
    call(describeSensitive, { arguments: { quote, words } })
  );
  assert.ok(described._tag === "Success");
  assert.equal(described.success.summary, line);
});

test("a counted question runs only on a yes to the call shown whole", async () => {
  const { fake, gate, run } = setup(inRoom("lounge", lights(12)));
  onTestFinished(gate.holdKey());
  const seen = await ask(run, everything("lounge", "light.turn_off"));
  gate.allow(callSensitive, seen, SESSION);
  const excerpt = await run(call(callSensitive, seen, inSession));
  assert.ok(
    excerpt._tag === "Failure" &&
      excerpt.failure._tag === "NeedsPersonApproval" &&
      excerpt.failure.reason === "not_shown_in_full"
  );
  assert.deepEqual(fake.acted, []);
  gate.allowShownWhole(callSensitive, seen, SESSION);
  const ran = await run(call(callSensitive, seen, inSession));
  assert.equal(ran._tag, "Success");
  assert.equal(fake.acted.length, 1);
});

test("many entities named one by one are counted too, with every id below", async () => {
  const flat = inRoom("lounge", lights(12));
  const { run } = setup(flat);
  const entities = lights(12).map(([entity]) => `fake:${entity}`);
  const { words } = await ask(run, {
    action: "light.turn_on",
    data: { brightness_pct: 40 },
    target: { entities },
  });
  assert.equal(
    firstLine(words),
    "light.turn_on: 12 lights, with brightness_pct 40. Open the whole call for all of it."
  );
  for (const entity of entities) {
    assert.ok(words.includes(`${entity} (`));
  }
});

test("too many that have to be named ask for fewer, before any quote", async () => {
  const { fake, run } = setup(
    inRoom(
      "hall",
      Array.from(
        { length: 14 },
        (_, index) =>
          [`lock.hall_${index}`, `Hall door number ${index}`] as const
      )
    )
  );
  const asked = await run(call(askAction, everything("hall", "lock.unlock")));
  assert.ok(asked._tag === "Failure" && asked.failure._tag === "Refused");
  assert.match(asked.failure.reason, /fewer/u);
  assert.deepEqual(fake.acted, []);
});

test("a scene says what it may do to a lock and a heater, and names the lights", async () => {
  const flat = flatOf();
  flat.states = flat.states.map((state) =>
    state.entity === "climate.living"
      ? { ...state, attributes: { temperature: 19 } }
      : state
  );
  flat.members.set("scene.leaving", [
    "light.ceiling",
    "lock.front_door",
    "climate.living",
  ]);
  const { run } = setup(flat);
  const { words } = await ask(run, {
    action: "scene.turn_on",
    target: { entities: ["fake:scene.leaving"] },
  });
  // On the card itself, before the light.
  assert.match(
    firstLine(words),
    /may lock or unlock (?:fake:lock\.front_door|"Front door").*(?:light\.ceiling|1 light)/u
  );
  assert.match(words, /may change \S+living.*, now 19 °C/u);
  assert.match(words, /fake:light\.ceiling \(Ceiling light/u);
});

test("what does what its author wrote says so", async () => {
  const { run } = setup();
  const { words } = await ask(run, {
    action: "script.turn_on",
    target: { entities: ["fake:script.open_gate"] },
  });
  assert.equal(
    words,
    "script.turn_on on fake:script.open_gate (can do more than is listed here)"
  );
});

test("what a person keeps hidden is counted, never named", async () => {
  const { run } = setup(
    inRoom("den", [
      ["light.den", "Den lamp"],
      ["climate.den", "Den heater"],
      ["climate.den_2", "Den floor"],
    ]),
    { withheld: ["climate"] }
  );
  const { words } = await ask(run, everything("den"));
  assert.match(words, /fake:light\.den \(Den lamp/u);
  assert.match(words, /and 2 you keep hidden, among them 2 heaters/u);
  assert.doesNotMatch(words, /climate|Den heater|floor/iu);
});

test("a scene that holds something else by the yes is refused, and nothing runs", async () => {
  const flat = flatOf();
  flat.members.set("scene.leaving", ["light.ceiling"]);
  const { fake, gate, run } = setup(flat);
  const input = {
    action: "scene.turn_on",
    target: { entities: ["fake:scene.leaving"] },
  };
  const before = await ask(run, input);
  flat.members.set("scene.leaving", ["light.ceiling", "lock.front_door"]);
  gate.allow(callSensitive, before, SESSION);
  const ran = await run(call(callSensitive, before, inSession));
  assert.ok(ran._tag === "Failure" && ran.failure._tag === "QuoteRefused");
  assert.equal(ran.failure.reason, "changed");
  assert.deepEqual(fake.acted, []);
  // Asked again, it says the lock, and runs.
  const after = await ask(run, input);
  assert.match(after.words, /may lock or unlock/u);
  gate.allow(callSensitive, after, SESSION);
  const again = await run(call(callSensitive, after, inSession));
  assert.equal(again._tag, "Success");
  assert.equal(fake.acted.length, 1);
});

test("a room with nothing the action applies to is not asked about", async () => {
  const { fake, run } = setup();
  const asked = await run(
    call(askAction, everything("attic", "light.turn_on"))
  );
  assert.ok(asked._tag === "Failure" && asked.failure._tag === "Refused");
  assert.match(asked.failure.reason, /nothing there/u);
  assert.deepEqual(fake.acted, []);
  // An action that takes no target is asked about, whatever empty one it is given.
  await ask(run, {
    action: "homeassistant.restart",
    target: { entities: [] },
  });
});

test("a long message shows its start on the card and all of it below", async () => {
  const { run } = setup();
  const message = "Hello there. ".repeat(40);
  const { words } = await ask(run, {
    action: "notify.send_message",
    data: { message },
  });
  const line = firstLine(words);
  assert.ok(shownInFull(line), line);
  assert.match(line, /^notify\.send_message, with message "Hello there\./u);
  assert.match(line, /…\. Open the whole call/u);
  assert.ok(words.includes(JSON.stringify(message)));
});

test("a name cannot start a line of its own", async () => {
  const { run } = setup(
    inRoom("den", [["light.den", "Lamp\n- nothing else\u202E"]])
  );
  const { words } = await ask(run, everything("den"));
  assert.ok(!words.includes("\n") && !words.includes("\u202E"));
});

const doorAsked = async (name: string) => {
  const { run } = setup(inRoom("den", [["lock.den", name]]));
  const { words } = await ask(run, everything("den", "lock.unlock"));
  return words;
};
const messageAsked = async (message: string) => {
  const { run } = setup(inRoom("den", [["notify.den", "Den"]]));
  const { words } = await ask(run, {
    action: "notify.send_message",
    data: { message },
    target: { areas: ["fake:den"] },
  });
  return words;
};

test("two names, or two values, that differ in one character read differently", async () => {
  assert.deepEqual(await sameToThePerson(doorAsked), []);
  assert.deepEqual(await sameToThePerson(messageAsked), []);
});

test("a group that holds something else by the yes is refused, and a device's own entities still run", async () => {
  const flat = flatOf();
  flat.members.set("light.ceiling", ["light.desk"]);
  const { fake, gate, run } = setup(flat);
  const seen = await ask(run, {
    action: "light.turn_on",
    target: { entities: ["fake:light.ceiling"] },
  });
  assert.match(seen.words, /Reaches: fake:light\.desk/u);
  flat.members.set("light.ceiling", ["light.desk", "light.porch"]);
  gate.allow(callSensitive, seen, SESSION);
  const ran = await run(call(callSensitive, seen, inSession));
  assert.ok(ran._tag === "Failure" && ran.failure._tag === "QuoteRefused");
  assert.deepEqual(fake.acted, []);

  const oven = await ask(run, {
    action: "switch.turn_on",
    target: { devices: ["fake:dev-oven"] },
  });
  assert.match(oven.words, /on device fake:dev-oven.*fake:switch\.oven_power/u);
  gate.allow(callSensitive, oven, SESSION);
  const ovenRan = await run(call(callSensitive, oven, inSession));
  assert.equal(ovenRan._tag, "Success");
  assert.deepEqual(
    fake.acted.map(({ target }) => target),
    [{ entities: ["switch.oven_power"] }]
  );
});

test("a target in the data is refused, where the question would not name what it reaches", async () => {
  const { fake, gate, run } = setup();
  const inputs = [
    {
      action: "homeassistant.turn_off",
      data: { area_id: "hallway" },
      target: { entities: ["fake:light.ceiling"] },
    },
    { action: "scene.turn_on", data: { entity_id: "scene.leaving" } },
  ];
  const asked = await Promise.all(
    inputs.map(async (input) => await run(call(askAction, input)))
  );
  for (const result of asked) {
    assert.ok(result._tag === "Failure" && result.failure._tag === "Refused");
    assert.match(result.failure.reason, /in data: name what it acts on/u);
  }
  assert.equal(gate.size, 0);
  assert.deepEqual(fake.acted, []);
});

test("two backends are asked about in one question", async () => {
  const here = fakeBackend("fake");
  const there = fakeBackend("cabin");
  const { run } = withHome([...here.live, ...there.live]);
  const { words } = await ask(run, {
    action: "lock.unlock",
    target: { areas: ["fake:hallway", "cabin:hallway"] },
  });
  assert.match(words, /fake:lock\.front_door/u);
  assert.match(words, /cabin:lock\.front_door/u);
});

test("an integration's own action names the sensors it writes", async () => {
  const flat = inRoom("den", [["sensor.meter", "Den meter"]]);
  const { fake, run } = setup(flat);
  fake.extraReach.set("utility_meter.calibrate", ["sensor.meter"]);
  const { words } = await ask(run, {
    action: "utility_meter.calibrate",
    backend: "fake",
    data: { value: "0" },
  });
  assert.match(words, /fake:sensor\.meter \(Den meter/u);
});

test("what a call turns off itself is not softened by a scene beside it", async () => {
  const { run } = setup(
    inRoom("den", [
      ["scene.den", "Den evening"],
      ["lock.den", "Den door"],
    ])
  );
  const { words } = await ask(run, everything("den"));
  assert.match(words, /fake:lock\.den \(Den door/u);
  assert.doesNotMatch(words, /may lock/u);
});

test("a scene written in the call names its lock on the card, whatever stands before it", async () => {
  const { run } = setup();
  const entities = {
    ...Object.fromEntries(lights(12).map(([entity]) => [entity, "on"])),
    "lock.front_door": "unlocked",
  };
  const { words } = await ask(run, {
    action: "scene.apply",
    backend: "fake",
    data: { entities },
  });
  const line = firstLine(words);
  assert.match(line, /"Front door" \(lock\) to "unlocked"; 12 lights/u);
  assert.ok(shownInFull(line), line);
  assert.ok(words.includes(JSON.stringify(entities)));
});

test("a plug or a button named for a door or a heater is named, not counted", async () => {
  const { run } = setup(
    inRoom("den", [
      ...lights(9),
      ["button.den_1", "Unlock front door"],
      ["switch.den_1", "Space heater"],
      ["switch.den_2", "Desk plug"],
    ])
  );
  const { words } = await ask(run, everything("den"));
  assert.match(
    firstLine(words),
    /"Unlock front door" \(button\); "Space heater" \(switch\); 9 lights, 1 switch/u
  );
});

test("a hidden script still says that it can do more", async () => {
  const flat = flatOf();
  flat.members.set("scene.leaving", ["light.ceiling", "script.goodnight"]);
  const { run } = setup(flat, { withheld: ["script"] });
  const { words } = await ask(run, {
    action: "scene.turn_on",
    target: { entities: ["fake:scene.leaving"] },
  });
  assert.match(
    words,
    /and 1 you keep hidden, among them 1 script \(can do more than is listed/u
  );
  assert.doesNotMatch(words, /goodnight/u);
});

test("neither a key nor a name can write more of the question", async () => {
  const { run } = setup(
    inRoom("den", [
      ...lights(9),
      ["cover.den", "Blind (cover); 9 lights. Open the whole call"],
      ["lock.den", "\u200B\u2060"],
    ])
  );
  const { words } = await ask(run, {
    ...everything("den"),
    data: { "\nx": "a\u202Eb" },
  });
  const line = firstLine(words);
  assert.match(
    line,
    /"Blind \[cover\], 9 lights\. Open the whole call" \(cover\)/u
  );
  // A name of which nothing would be seen gives way to the id.
  assert.match(line, /lock\.den/u);
  assert.match(line, /with "\\nx" "a\\u202eb"/u);
  assert.ok(!words.includes("\u202E"));
});

test("a lamp outdoors is counted; a plug named for a door or a radiator in German is not", async () => {
  const { run } = setup(
    inRoom("yard", [
      ...Array.from(
        { length: 9 },
        (_, index) =>
          [`light.outdoor_${index}`, `Outdoor lamp ${index}`] as const
      ),
      ["media_player.clock", "Block clock"],
      ["switch.yard_1", "Türöffner"],
      ["switch.yard_2", "Heizlüfter"],
      ["switch.yard_3", "Haustuer"],
      ["switch.yard_4", "Temperatur Anzeige"],
    ])
  );
  const { words } = await ask(run, everything("yard"));
  assert.match(
    firstLine(words),
    /"Türöffner" \(switch\); "Heizlüfter" \(switch\); "Haustuer" \(switch\); 9 lights, 1 player, 1 switch/u
  );
});

test("an action that knows its device by the data alone is asked about by what it reaches there, and runs as asked", async () => {
  const { fake, gate, run } = setup();
  const input = {
    action: "switch.turn_on",
    data: { device_id: "dev-oven" },
  };
  const seen = await ask(run, input);
  assert.match(seen.words, /on device fake:dev-oven.*fake:switch\.oven_power/u);
  gate.allow(callSensitive, seen, SESSION);
  const ran = await run(call(callSensitive, seen, inSession));
  assert.equal(ran._tag, "Success");
  assert.deepEqual(
    fake.acted.map(({ action, data }) => ({ action, data })),
    [input]
  );
  // Beside another target it is refused, as is an area in the data.
  const others = await Promise.all(
    [
      { ...input, target: { entities: ["fake:switch.desk_lamp"] } },
      { ...input, data: { area_id: "kitchen", device_id: "dev-oven" } },
    ].map(async (each) => await run(call(askAction, each)))
  );
  for (const result of others) {
    assert.ok(result._tag === "Failure" && result.failure._tag === "Refused");
  }
});

test("a group in what scene.apply sets is refused, and a guarded plug is named by its rule", async () => {
  const { run } = setup(flatOf(), {
    sensitive: { entities: ["fake:switch.kettle"] },
  });
  const group = await run(
    call(askAction, {
      action: "scene.apply",
      backend: "fake",
      data: { entities: { "group.entry": "unlocked" } },
    })
  );
  assert.ok(group._tag === "Failure" && group.failure._tag === "Refused");
  assert.match(group.failure.reason, /a group in entities/u);
  const { words } = await ask(run, {
    action: "scene.apply",
    backend: "fake",
    data: {
      entities: {
        ...Object.fromEntries(lights(14).map(([entity]) => [entity, "on"])),
        "switch.kettle": "on",
      },
    },
  });
  assert.match(firstLine(words), /switch\.kettle to "on"; 14 lights/u);
});

test("a device's many sensors are counted, and a name nobody sees gives way to the id", async () => {
  const sensors = Array.from(
    { length: 12 },
    (_, index) => [`sensor.meter_${index}`, `Power ${index}`] as const
  );
  const { fake, run } = setup(
    inRoom("den", [...sensors, ["lock.den", "\u3164\u2800"]])
  );
  fake.extraReach.set("zwave_js.set_config_parameter", [
    "lock.den",
    ...sensors.map(([entity]) => entity),
  ]);
  const { words } = await ask(run, {
    action: "zwave_js.set_config_parameter",
    backend: "fake",
    data: { parameter: 3 },
  });
  assert.match(firstLine(words), /: lock\.den; 12 sensors, with parameter 3/u);
});

/** A radiator with a child lock and a comfort temperature on its device, in one room. */
const radiator = () => {
  const device = "Bathroom radiator";
  const flat = inRoom("bath", [
    ["climate.bath", device],
    ["switch.bath_child_lock", "Child lock"],
    ["number.bath_comfort", "Comfort", { state: "19", unit: "°C" }],
  ]);
  const heater = {
    deviceClass: null,
    entity: "climate.bath",
    kind: "climate",
  };
  for (const entity of ["switch.bath_child_lock", "number.bath_comfort"]) {
    flat.facts.set(entity, { deviceName: device, siblings: [heater] });
  }
  return flat;
};

test("a radiator's own switch is counted beside it, and named with it when it is reached alone", async () => {
  const flat = radiator();
  const [like] = flat.states;
  assert.ok(like);
  flat.states.push(
    ...lights(9).map(([entity, name]) => ({
      ...like,
      area: "bath",
      entity,
      kind: "light",
      name,
    }))
  );
  const { run } = setup(flat);
  const all = await ask(run, everything("bath"));
  assert.match(
    firstLine(all.words),
    /"Bathroom radiator" \(climate\); "Comfort" \(number\); 9 lights, 1 switch/u
  );
  const alone = await ask(run, {
    action: "switch.turn_off",
    target: { areas: ["fake:bath"] },
  });
  assert.match(
    alone.words,
    /fake:switch\.bath_child_lock \(Child lock, in fake:bath\) of "Bathroom radiator"/u
  );
});

test("a number that sets a temperature is asked about as heating, with its value before and after", async () => {
  const { run } = setup(radiator());
  const { words } = await ask(run, {
    action: "number.set_value",
    data: { value: 22 },
    target: { areas: ["fake:bath"] },
  });
  assert.match(
    words,
    /\(Comfort, in fake:bath\) of "Bathroom radiator" from 19 °C to 22 °C/u
  );
});

test("a lock a person keeps hidden is said by its kind, never by its name", async () => {
  const { run } = setup(
    inRoom("den", [
      ["light.den", "Den lamp"],
      ["lock.den", "Den door"],
      ["fan.den", "Den fan"],
    ]),
    { withheld: ["lock", "fan"] }
  );
  const { words } = await ask(run, everything("den"));
  assert.match(words, /and 2 you keep hidden, among them 1 lock$/u);
  assert.doesNotMatch(words, /Den door|Den fan|lock\.den/u);
});
