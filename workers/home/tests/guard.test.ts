// What needs a person. The rules judge the facts a backend reports about everything a call
// reaches; these tests hold each rule on the facts alone, then through the layer end to end.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  activateScene,
  callAction,
  clean,
  commandVacuum,
  control,
  enableAutomation,
  runAutomation,
} from "../src/contracts.ts";
import type { Reached } from "../src/contracts/provider.ts";
import { whatIsSensitive } from "../src/sensitive.ts";
import { settings } from "../src/settings.ts";
import { withHome } from "../src/testing.ts";
import { fakeBackend, flatOf } from "./fake-backend.ts";

const { sensitive: rules } = Schema.decodeUnknownSync(settings.schema)({});

const reached = (entity: string, facts: Partial<Reached> = {}) => ({
  area: null,
  deviceClass: null,
  deviceName: null,
  entity,
  hidden: false,
  id: `b:${entity}`,
  kind: entity.slice(0, entity.indexOf(".")),
  name: null,
  opaque: false,
  siblings: [],
  unit: null,
  targeted: true,
  ...facts,
});

// The rules below test names, relays and kinds: every switch and remote is trusted here, so
// what they match is the rule under test, never the switch being untrusted.
const trusting = {
  ...rules,
  withoutAsking: [
    "light",
    "climate",
    "cover",
    "media_player",
    "group",
    "scene",
    "sensor",
    "vacuum",
    "switch",
    "remote",
    "script",
    "automation",
    "lock",
    "select",
    "camera",
  ],
  trusted: [...rules.trusted, "b:switch.*", "b:remote.*"],
};

const judge = (
  action: string,
  entities: ReturnType<typeof reached>[],
  nobodyHome = false
) => whatIsSensitive(trusting, action, entities, nobodyHome);

test("everyday actions on exceptions run", () => {
  assert.deepEqual(judge("light.turn_on", [reached("light.ceiling")]), []);
  assert.deepEqual(
    judge("climate.set_temperature", [reached("climate.living")]),
    []
  );
  assert.deepEqual(
    judge("cover.close_cover", [
      reached("cover.blind", { deviceClass: "blind" }),
    ]),
    []
  );
  assert.deepEqual(
    judge("media_player.media_pause", [reached("media_player.speaker")]),
    []
  );
  assert.deepEqual(
    judge("vacuum.return_to_base", [reached("vacuum.robot")], true),
    []
  );
});

test("anything not everyday asks, a message to a person included", () => {
  assert.deepEqual(judge("lock.unlock", [reached("lock.front_door")]), [
    "lock.unlock",
  ]);
  assert.deepEqual(judge("hassio.app_stop", []), ["hassio.app_stop"]);
  assert.deepEqual(judge("notify.send_message", []), ["notify.send_message"]);
  assert.deepEqual(judge("notify.mobile_app_phone", []), [
    "notify.mobile_app_phone",
  ]);
  assert.deepEqual(judge("nuki.lock_n_go", [reached("lock.front_door")]), [
    "nuki.lock_n_go",
    "b:lock.front_door",
  ]);
});

test("an oven, a garage cover, a valve switch: by name, device and device class", () => {
  assert.deepEqual(judge("switch.turn_on", [reached("switch.oven_power")]), [
    "b:switch.oven_power",
  ]);
  assert.deepEqual(
    judge("switch.turn_on", [
      reached("switch.power", { deviceName: "Kitchen Oven" }),
    ]),
    ["b:switch.power"]
  );
  // The oven's own lamp stays everyday.
  assert.deepEqual(
    judge("light.turn_on", [
      reached("light.lamp", { deviceName: "Kitchen Oven" }),
    ]),
    []
  );
  assert.deepEqual(
    judge("cover.open_cover", [
      reached("cover.door_one", { deviceClass: "garage" }),
    ]),
    // Only a window covering opens without a person, and a garage is guarded besides.
    ["cover.open_cover", "b:cover.door_one"]
  );
  assert.deepEqual(
    judge("switch.turn_on", [reached("switch.water_shutoff_valve")]),
    ["b:switch.water_shutoff_valve"]
  );
  // A hobby room's light is not a hob.
  assert.deepEqual(judge("light.turn_on", [reached("light.hobby_room")]), []);
});

test("a relay: hidden behind something guarded, or beside a lock on its device", () => {
  assert.deepEqual(
    judge("switch.turn_on", [reached("switch.relay", { hidden: true })]),
    ["b:switch.relay"]
  );
  assert.deepEqual(
    judge("switch.turn_on", [
      reached("switch.channel", {
        siblings: [{ deviceClass: null, entity: "lock.door", kind: "lock" }],
      }),
    ]),
    ["b:switch.channel"]
  );
  assert.deepEqual(
    judge("select.select_option", [
      reached("select.mode", {
        siblings: [
          { deviceClass: "garage", entity: "cover.door", kind: "cover" },
        ],
      }),
    ]),
    // A select is not everyday either: what it sets is a device's own mode.
    ["select.select_option", "b:select.mode"]
  );
});

test("a relay beside a cover named for a garage, with no device class", () => {
  assert.deepEqual(
    judge("switch.turn_on", [
      reached("switch.relay_one", {
        siblings: [
          { deviceClass: null, entity: "cover.garage", kind: "cover" },
        ],
      }),
    ]),
    ["b:switch.relay_one"]
  );
});

test("scripts, automations and the like need trust however they are reached", () => {
  assert.deepEqual(
    judge("script.turn_on", [reached("script.x", { opaque: true })]),
    ["b:script.x"]
  );
  assert.deepEqual(
    judge("homeassistant.turn_on", [reached("automation.y", { opaque: true })]),
    ["b:automation.y"]
  );
  // Stopping one can stop a safety sequence half way: it needs trust too.
  assert.deepEqual(
    judge("script.turn_off", [reached("script.x", { opaque: true })]),
    ["b:script.x"]
  );
  const trusted = whatIsSensitive(
    { ...trusting, trusted: ["script.x"] },
    "script.turn_on",
    [reached("script.x", { opaque: true })],
    false
  );
  assert.deepEqual(trusted, []);
});

test("a script or an automation is opaque whatever its backend says", () => {
  // The backend reported neither as opaque; the layer judges them so anyway.
  assert.deepEqual(judge("script.turn_on", [reached("script.open_gate")]), [
    "b:script.open_gate",
  ]);
  assert.deepEqual(judge("automation.trigger", [reached("automation.any")]), [
    "b:automation.any",
  ]);
  // Run by name, or on a target its backend reported nothing of that kind for.
  assert.deepEqual(judge("script.open_gate", []), ["script.open_gate"]);
  assert.deepEqual(judge("automation.trigger", []), ["automation.trigger"]);
  assert.deepEqual(judge("script.turn_on", [reached("light.ceiling")]), [
    "script.turn_on",
  ]);
});

test("a backend that reports nothing: a named entity is not judged, so a person decides", async () => {
  const flat = flatOf();
  flat.silent = true;
  const { fake, live } = fakeBackend("fake", flat);
  const { run } = withHome(live, {
    settings: {
      sensitive: {
        withoutAsking: ["light", "switch", "script", "automation"],
        trusted: ["fake:script.*", "fake:automation.*"],
      },
    },
  });
  const calls = [
    ["light.turn_on", "fake:light.ceiling"],
    ["switch.turn_on", "fake:switch.channel"],
    ["script.turn_on", "fake:script.open_gate"],
    ["automation.trigger", "fake:automation.morning"],
  ] as const;
  const results = await Promise.all(
    calls.map(
      async ([action, entity]) =>
        await run(call(callAction, { action, target: { entities: [entity] } }))
    )
  );
  for (const [at, result] of results.entries()) {
    const [action, entity] = calls[at] ?? ["", ""];
    assert.ok(
      result._tag === "Failure" && result.failure._tag === "Sensitive",
      action
    );
    assert.ok(
      result.failure.matched.some((m) => m.startsWith(entity)),
      action
    );
  }
  const byName = await run(call(callAction, { action: "script.open_gate" }));
  assert.ok(
    byName._tag === "Failure" && byName.failure._tag === "Sensitive",
    "script by name"
  );
  // An area or a device its backend reports nothing in may hold a garage door.
  const broad = await Promise.all(
    [{ areas: ["fake:garage"] }, { devices: ["fake:dev-oven"] }].map(
      async (target) =>
        await run(call(callAction, { action: "homeassistant.turn_on", target }))
    )
  );
  for (const result of broad) {
    assert.ok(
      result._tag === "Failure" &&
        result.failure._tag === "Sensitive" &&
        result.failure.matched.includes(
          "fake: an area or device its backend reported nothing in"
        ),
      "area or device"
    );
  }
  assert.deepEqual(fake.acted, []);
});

test("an area its backend reports nothing in needs a person; one it reports into runs", async () => {
  const { fake, live } = fakeBackend("fake");
  const { run } = withHome(live, {
    settings: { sensitive: { withoutAsking: ["light"] } },
  });
  const empty = await run(
    call(callAction, {
      action: "light.turn_on",
      target: { areas: ["fake:attic"] },
    })
  );
  assert.ok(empty._tag === "Failure" && empty.failure._tag === "Sensitive");
  const office = await run(
    call(callAction, {
      action: "light.turn_on",
      target: { areas: ["fake:living_room"] },
    })
  );
  assert.equal(office._tag, "Success");
  assert.deepEqual(
    fake.acted.map(({ action }) => action),
    ["light.turn_on"]
  );
});

test("a script runs only through its own verbs; any other verb is the script it names", () => {
  const goodnight = [reached("script.goodnight")];
  const trustingGoodnight = { ...trusting, trusted: ["b:script.goodnight"] };
  const scripts = (action: string) =>
    whatIsSensitive(trustingGoodnight, action, goodnight, false);
  assert.deepEqual(scripts("script.turn_on"), []);
  assert.deepEqual(scripts("script.toggle"), []);
  assert.deepEqual(scripts("script.unlock_front_door"), [
    "b:script.unlock_front_door",
  ]);
  assert.deepEqual(scripts("script.reload"), ["b:script.reload"]);
  // Named and trusted under its own name, it runs.
  assert.deepEqual(scripts("script.goodnight"), []);
  const automation = whatIsSensitive(
    { ...trusting, trusted: ["b:automation.*"] },
    "automation.reload",
    [reached("automation.morning")],
    false
  );
  // Trusted under that name too, by the wildcard.
  assert.deepEqual(automation, []);
  assert.deepEqual(
    whatIsSensitive(
      { ...trusting, trusted: ["b:automation.morning"] },
      "automation.reload",
      [reached("automation.morning")],
      false
    ),
    ["b:automation.reload"]
  );
});

test("a trusted script's variables hold no template and no entity the target does not name", async () => {
  const { fake, live } = fakeBackend("fake");
  const { run } = withHome(live, {
    settings: {
      sensitive: {
        withoutAsking: ["fake:script.goodnight"],
        trusted: ["fake:script.goodnight"],
      },
    },
  });
  const withVariables = async (variables: Record<string, string | number>) =>
    await run(
      call(callAction, {
        action: "script.turn_on",
        data: { variables },
        target: { entities: ["fake:script.goodnight"] },
      })
    );
  const [template, foreign, plain] = await Promise.all([
    withVariables({ who: "{{ states('lock.front_door') }}" }),
    withVariables({ door: "lock.front_door" }),
    withVariables({ minutes: 5 }),
  ]);
  assert.ok(
    template._tag === "Failure" && template.failure._tag === "Sensitive",
    "template"
  );
  assert.ok(
    foreign._tag === "Failure" && foreign.failure._tag === "Sensitive",
    "foreign entity"
  );
  assert.equal(plain._tag, "Success");
  assert.deepEqual(
    fake.acted.map(({ action }) => action),
    ["script.turn_on"]
  );
});

test("a group is judged by its members, reported beside it", () => {
  assert.deepEqual(
    judge("light.turn_on", [
      reached("group.downstairs"),
      reached("light.hall"),
    ]),
    []
  );
  assert.deepEqual(
    judge("light.turn_on", [
      reached("group.downstairs"),
      reached("lock.front_door"),
    ]),
    ["b:lock.front_door"]
  );
});

test("reached from another kind, an entity counts as its own action", () => {
  // A scene that sets a lock, homeassistant.turn_off on a camera.
  assert.deepEqual(
    judge("scene.turn_on", [
      reached("scene.leaving"),
      reached("lock.front_door"),
    ]),
    ["b:lock.front_door"]
  );
  assert.deepEqual(judge("homeassistant.turn_off", [reached("camera.door")]), [
    "b:camera.door",
  ]);
  // A sensor has nothing to turn off: passed by.
  assert.deepEqual(
    judge("homeassistant.turn_off", [reached("sensor.temperature")]),
    []
  );
});

test("starting a robot while nobody is home asks; docking never does", () => {
  assert.deepEqual(judge("vacuum.start", [reached("vacuum.robot")], false), []);
  assert.deepEqual(judge("vacuum.start", [reached("vacuum.robot")], true), [
    "vacuum.start while nobody is home",
  ]);
  assert.deepEqual(
    judge("homeassistant.turn_on", [reached("vacuum.robot")], true),
    ["b:vacuum.robot"]
  );
});

// Through the layer: the backend reports, the layer refuses before it runs anything.

test("an everyday call runs and reads back what it touched", async () => {
  const { fake, live } = fakeBackend("fake");
  const { run } = withHome(live, {
    settings: { sensitive: { withoutAsking: ["light"] } },
  });
  const result = await run(
    call(callAction, {
      action: "light.turn_on",
      target: { entities: ["fake:light.ceiling"] },
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.changed.map((s) => [s.entity, s.state]),
    [["fake:light.ceiling", "on"]]
  );
  assert.deepEqual(fake.acted, [
    {
      action: "light.turn_on",
      data: undefined,
      target: { entities: ["light.ceiling"] },
    },
  ]);
});

test("unlocking is refused before anything is sent", async () => {
  const { fake, live } = fakeBackend("fake");
  const { run } = withHome(live);
  const refused = await run(
    call(callAction, {
      action: "lock.unlock",
      target: { entities: ["fake:lock.front_door"] },
    })
  );
  assert.ok(refused._tag === "Failure" && refused.failure._tag === "Sensitive");
  assert.equal(fake.acted.length, 0);
});

test("a target in data is refused by the everyday call", async () => {
  const { live } = fakeBackend("fake");
  const { run } = withHome(live);
  const refused = await run(
    call(callAction, {
      action: "switch.turn_on",
      data: { entity_id: "switch.oven_power" },
    })
  );
  assert.ok(refused._tag === "Failure" && refused.failure._tag === "Refused");
});

test("each shortcut asks before it acts", async () => {
  const awayFlat = flatOf();
  awayFlat.nobodyHome = true;
  const { fake, live } = fakeBackend("fake", awayFlat);
  const { run } = withHome(live, {
    settings: { sensitive: { withoutAsking: ["vacuum", "media_player"] } },
  });
  const outcomes = await Promise.all([
    run(call(activateScene, { scene: "fake:scene.leaving" })),
    run(call(runAutomation, { automation: "fake:automation.morning" })),
    run(
      call(enableAutomation, {
        automation: "fake:automation.morning",
        enabled: false,
      })
    ),
    run(call(clean, { vacuum: "fake:vacuum.robot" })),
  ]);
  for (const outcome of outcomes) {
    assert.ok(
      outcome._tag === "Failure" && outcome.failure._tag === "Sensitive"
    );
  }
  assert.equal(fake.acted.length, 0);
  // Docking while away is fine, and so is pausing the speaker.
  const docked = await run(
    call(commandVacuum, { command: "dock", vacuum: "fake:vacuum.robot" })
  );
  assert.ok(docked._tag === "Success");
  const paused = await run(
    call(control, { command: "pause", players: ["fake:media_player.speaker"] })
  );
  assert.ok(paused._tag === "Success");
});

test("a trusted automation runs, with its conditions", async () => {
  const { fake, live } = fakeBackend("fake");
  const { run } = withHome(live, {
    settings: {
      sensitive: {
        withoutAsking: ["automation"],
        trusted: ["automation.morning"],
      },
    },
  });
  const result = await run(
    call(runAutomation, { automation: "fake:automation.morning" })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(fake.acted[0], {
    action: "automation.trigger",
    data: { skip_condition: false },
    target: { entities: ["automation.morning"] },
  });
});
