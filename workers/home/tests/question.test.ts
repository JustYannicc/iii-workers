// What a person reads before a call that needs them: everything it reaches by name, or, where that is
// more than the approval card shows, a first line that counts only lights and the like and names what
// guards or heats, with the whole list below it. And what was asked is what runs.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { shownInFull } from "person-approval";
import { GateStandIn } from "person-approval/testing";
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
    "homeassistant.turn_off on everything in fake:lounge: Lounge blind (cover); Lounge oven (switch); Lounge camera (camera); 9 lights, 2 players. Open the whole call for all of it."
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
  assert.match(
    words,
    /may lock or unlock (?:fake:lock\.front_door|Front door)/u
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
  assert.match(words, /and 2 you keep hidden/u);
  assert.doesNotMatch(words, /climate|heater|floor/iu);
});

test("a scene or a group that holds something else by the yes is refused, and nothing runs", async () => {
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
