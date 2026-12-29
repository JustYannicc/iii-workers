// What an action reaches, with the facts the layer judges it by, and running it.
import assert from "node:assert/strict";

import { Cause, Deferred, Effect, Option, Queue } from "effect";
import { call } from "iii-effect";
import { Unavailable } from "smart-home/errors";
import { test } from "vitest";

import {
  act,
  actions,
  areas,
  browse,
  devices,
  history,
  image,
  info,
  reach,
  search,
  states,
} from "../src/contracts.ts";
import { makeConnection } from "../src/ha/connection.ts";
import type { Message } from "../src/ha/wire.ts";
import { newFake, run, state } from "./fake-ha.ts";

const reached = async (
  action: string,
  target: (typeof reach.input.Type)["target"],
  fake = newFake()
) => {
  const { result } = await run(
    call(reach, target === undefined ? { action } : { action, target }),
    { fake }
  );
  assert.ok(result._tag === "Success");
  return result.success;
};

const ids = (answer: { entities: readonly { entity: string }[] }) =>
  answer.entities.map((e) => e.entity).toSorted();

test("an area reaches the entities of the action's own kind there", async () => {
  const answer = await reached("light.turn_on", { areas: ["kitchen"] });
  assert.deepEqual(ids(answer), ["light.ceiling", "light.oven_lamp"]);
  const lamp = answer.entities.find((e) => e.entity === "light.oven_lamp");
  assert.equal(lamp?.kind, "light");
  // Its area, for the trusted setting to name, comes with it.
  assert.equal(lamp?.area, "kitchen");
  // The device's name as the person sees it.
  assert.equal(lamp?.deviceName, "Kitchen oven");
  assert.deepEqual(lamp?.siblings, [
    { deviceClass: null, entity: "switch.oven_power", kind: "switch" },
  ]);
  assert.equal(answer.nobodyHome, false);
});

test("homeassistant.* reaches everything; an integration's action only its entities", async () => {
  const all = await reached("homeassistant.turn_on", { areas: ["kitchen"] });
  assert.deepEqual(ids(all), [
    "light.ceiling",
    "light.oven_lamp",
    "media_player.kitchen_ma",
    "switch.oven_power",
  ]);
  const own = await reached("music_assistant.play_media", {
    areas: ["kitchen"],
  });
  assert.deepEqual(ids(own), ["media_player.kitchen_ma"]);
});

test("a hidden relay says it is hidden; an add-on's switch too", async () => {
  const relay = await reached("switch.turn_on", {
    entities: ["switch.relay_one"],
  });
  assert.equal(relay.entities[0]?.hidden, true);
  assert.equal(relay.entities[0]?.deviceName, "Two-channel relay");
  const addon = await reached("switch.turn_off", {
    entities: ["switch.addon_backup"],
  });
  assert.equal(addon.entities[0]?.hidden, true);
  const plain = await reached("switch.turn_on", {
    entities: ["switch.oven_power"],
  });
  assert.equal(plain.entities[0]?.hidden, false);
});

test("a template switch, an integration's scene, a script and an automation are opaque; a scene of Home Assistant's is not", async () => {
  const template = await reached("switch.turn_on", {
    entities: ["switch.gate_template"],
  });
  assert.equal(template.entities[0]?.opaque, true);
  const cloud = await reached("scene.turn_on", {
    entities: ["scene.cloud_evening"],
  });
  assert.equal(cloud.entities[0]?.opaque, true);
  const automation = await reached("automation.trigger", {
    entities: ["automation.washer_done"],
  });
  assert.equal(automation.entities[0]?.opaque, true);
  const movie = await reached("scene.turn_on", { entities: ["scene.movie"] });
  const scene = movie.entities.find((e) => e.entity === "scene.movie");
  assert.equal(scene?.opaque, false);
  // A scene reaches what it sets.
  assert.deepEqual(ids(movie), ["light.lounge", "scene.movie"]);
  // The scene is what act is sent; its member is judged only.
  assert.deepEqual(
    Object.fromEntries(movie.entities.map((e) => [e.entity, e.targeted])),
    { "light.lounge": false, "scene.movie": true }
  );
});

test("a script named as an action is reached, opaque, with no target", async () => {
  const answer = await reached("script.open_gate", undefined);
  assert.deepEqual(answer.entities, [
    {
      area: null,
      deviceClass: null,
      deviceName: null,
      dimmable: false,
      entity: "script.open_gate",
      hidden: false,
      kind: "script",
      name: "Open gate",
      opaque: true,
      siblings: [],
      // Judged only: the action runs it by name, no target names it.
      targeted: false,
      unit: null,
    },
  ]);
  const own = await reached("script.turn_on", {
    entities: ["script.open_gate"],
  });
  assert.deepEqual(ids(own), ["script.open_gate"]);
});

test("a child device's cover is reached through its parent's area and through its parent", async () => {
  const byArea = await reached("cover.open_cover", { areas: ["garage"] });
  assert.deepEqual(ids(byArea), ["cover.channel_one"]);
  const [channel] = byArea.entities;
  // An area resolves to it: act is sent it by id.
  assert.equal(channel?.targeted, true);
  assert.equal(channel?.deviceClass, "garage");
  assert.equal(channel?.deviceName, "Garage door channel");
  assert.deepEqual(channel?.siblings, [
    { deviceClass: null, entity: "switch.channel_one_relay", kind: "switch" },
  ]);
  const byParent = await reached("cover.open_cover", {
    devices: ["dev-relay"],
  });
  assert.deepEqual(ids(byParent), ["cover.channel_one"]);
  // The relay beside the cover knows it shares a device with a garage cover.
  const relay = await reached("switch.turn_on", { devices: ["dev-relay"] });
  const beside = relay.entities.find(
    (e) => e.entity === "switch.channel_one_relay"
  );
  assert.deepEqual(beside?.siblings, [
    { deviceClass: "garage", entity: "cover.channel_one", kind: "cover" },
  ]);
});

test("an old-style group reaches its members under the action's kind; a group entity its members too", async () => {
  const group = await reached("cover.open_cover", {
    entities: ["group.outside"],
  });
  // The group itself is reported too: the layer judges its members.
  assert.deepEqual(ids(group), ["cover.channel_one", "group.outside"]);
  assert.equal(
    group.entities.find((e) => e.entity === "group.outside")?.kind,
    "group"
  );
  const all = await reached("homeassistant.turn_on", {
    entities: ["group.outside"],
  });
  assert.deepEqual(ids(all), [
    "cover.channel_one",
    "group.outside",
    "light.lounge",
  ]);
  const covers = await reached("cover.open_cover", {
    entities: ["cover.all_covers"],
  });
  assert.deepEqual(ids(covers), ["cover.all_covers", "cover.garage"]);
  assert.equal(
    covers.entities.find((e) => e.entity === "cover.garage")?.deviceClass,
    "garage"
  );
});

test("nobody is home when no person is", async () => {
  const fake = newFake();
  const index = fake.home.states.findIndex(
    (s) => s.entity_id === "person.resident"
  );
  const person = fake.home.states[index];
  assert.ok(person !== undefined);
  fake.home.states[index] = { ...person, state: "not_home" };
  const away = await reached("vacuum.start", undefined, fake);
  assert.equal(away.nobodyHome, true);
});

test("an action runs on its target as Home Assistant's call_service", async () => {
  const { fake, result } = await run(
    call(act, {
      action: "light.turn_on",
      data: { brightness_pct: 40 },
      target: { areas: ["kitchen"], entities: ["light.ceiling"] },
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { response: null });
  const sent = fake.sent.filter((m) => m.type === "call_service");
  assert.deepEqual(
    sent.map((m) => [
      m.domain,
      m.service,
      m.service_data,
      m.target,
      m.return_response,
    ]),
    [
      [
        "light",
        "turn_on",
        { brightness_pct: 40 },
        { area_id: ["kitchen"], entity_id: ["light.ceiling"] },
        false,
      ],
    ]
  );
});

test("an action's answer comes back without tokens", async () => {
  const fake = newFake();
  fake.responses.set("weather.get_forecasts", {
    "camera.hall": {
      access_token: "resp-token",
      still: "/api/camera_proxy/camera.hall?token=resp-token",
    },
  });
  const { result } = await run(
    call(act, { action: "weather.get_forecasts", response: true }),
    { fake }
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.response, {
    "camera.hall": { still: "/api/camera_proxy/camera.hall?token=[withheld]" },
  });
});

test("an action that is not there is NotFound; one Home Assistant refuses is Refused", async () => {
  const missing = await run(call(act, { action: "nope.nothing" }));
  assert.ok(
    missing.result._tag === "Failure" &&
      missing.result.failure._tag === "NotFound"
  );
  assert.equal(missing.result.failure.kind, "action");
  const refused = await run(
    call(act, {
      action: "light.turn_on",
      data: { brightness_pct: 400 },
      target: { entities: ["light.ceiling"] },
    })
  );
  assert.ok(
    refused.result._tag === "Failure" &&
      refused.result.failure._tag === "Refused"
  );
  assert.match(refused.result.failure.reason, /at most 100/u);
});

test("the action's data never reaches the wide event", async () => {
  const { events, result } = await run(
    call(act, {
      action: "lock.unlock",
      data: { code: "secret-service-data-zq" },
      target: { entities: ["lock.front_door"] },
    })
  );
  assert.ok(result._tag === "Success");
  // A sentinel with letters no trace id, span id or timestamp holds, so only a leak matches it.
  assert.ok(!JSON.stringify(events).includes("secret-service-data-zq"));
});

test("act and reach log target counts without target ids", async () => {
  const target = {
    areas: ["kitchen"],
    devices: ["dev-oven"],
    entities: ["lock.front_door"],
  };
  const acted = await run(call(act, { action: "lock.unlock", target }));
  const reachedTarget = await run(
    call(reach, { action: "lock.unlock", target })
  );
  assert.ok(acted.result._tag === "Success");
  assert.ok(reachedTarget.result._tag === "Success");
  for (const events of [acted.events, reachedTarget.events]) {
    const logged = JSON.stringify(events);
    assert.ok(!logged.includes("lock.front_door"));
    assert.ok(!logged.includes("dev-oven"));
    assert.ok(!logged.includes("kitchen"));
  }
});

// It answers for one entity of several: the others may have acted.
const MAY = "; it may have happened, so look before trying again";

test("what Home Assistant fails with for other reasons is BackendFailed under its own code", async () => {
  const fake = newFake();
  fake.errors.set("lock.lock", {
    code: "unauthorized",
    message: "User is not allowed to do that",
  });
  fake.errors.set("vacuum.start", {
    code: "service_validation_error",
    message: "Validation error: the vacuum is not docked",
    translation_key: "not_docked",
  });
  fake.errors.set("climate.set_temperature", {
    code: "home_assistant_error",
    message: "The thermostat did not answer",
  });
  const failures = await Promise.all(
    ["lock.lock", "vacuum.start", "climate.set_temperature"].map(
      async (action) => {
        const { result } = await run(call(act, { action }), { fake });
        assert.ok(result._tag === "Failure", action);
        return result.failure;
      }
    )
  );
  assert.deepEqual(
    failures.map((failure) =>
      failure._tag === "BackendFailed"
        ? [failure.backend, failure.code, failure.reason]
        : [failure._tag]
    ),
    [
      [
        "home-assistant",
        "unauthorized",
        `User is not allowed to do that${MAY}`,
      ],
      [
        "home-assistant",
        "not_docked",
        `Validation error: the vacuum is not docked${MAY}`,
      ],
      [
        "home-assistant",
        "home_assistant_error",
        `The thermostat did not answer${MAY}`,
      ],
    ]
  );
});

test("act and reach refuse any caller but the home layer, sending nothing", async () => {
  const target = { entities: ["lock.front_door"] };
  const runs = await Promise.all(
    [
      { caller: "stranger" },
      { caller: "home" },
      { caller: "home-assistant" },
      { caller: null },
    ].flatMap(({ caller }) => [
      run(call(act, { action: "lock.unlock", target }), { caller }),
      run(call(reach, { action: "lock.unlock", target }), { caller }),
      run(
        call(image, {
          entity: "camera.hall",
          upload: {
            gif: "http://127.0.0.1:9/never",
            jpeg: "http://127.0.0.1:9/never",
            png: "http://127.0.0.1:9/never",
            webp: "http://127.0.0.1:9/never",
          },
        }),
        { caller }
      ),
    ])
  );
  for (const { fake, result } of runs) {
    assert.ok(result._tag === "Failure");
    assert.match(JSON.stringify(result.failure), /only the smart-home layer/u);
    assert.ok(
      !fake.sent.some(
        (m) => m.type === "call_service" || m.type === "extract_from_target"
      )
    );
    assert.deepEqual(fake.fetched, []);
  }
});

// Each read as another caller would make it: another worker, iii's own `home`, this backend, no worker at all.
const readsAs = (caller: string | null) => [
  run(call(info, {}), { caller }),
  run(call(areas, {}), { caller }),
  run(call(devices, {}), { caller }),
  run(call(states, {}), { caller }),
  run(call(actions, {}), { caller }),
  run(
    call(history, {
      entities: ["light.ceiling"],
      from: "2026-01-01T00:00:00Z",
    }),
    { caller }
  ),
  run(call(search, { query: "jazz" }), { caller }),
  run(call(browse, { player: "media_player.lounge" }), { caller }),
];

test("every read refuses any caller but the home layer, asking Home Assistant nothing", async () => {
  const runs = await Promise.all(
    ["stranger", "home", "home-assistant", null].flatMap(readsAs)
  );
  for (const { fake, result } of runs) {
    assert.ok(result._tag === "Failure");
    assert.match(JSON.stringify(result.failure), /only the smart-home layer/u);
    // The connection subscribes to registry changes by itself; no read was sent.
    assert.deepEqual(
      fake.sent.filter((m) => m.type !== "subscribe_events"),
      []
    );
  }
});

test("reach says each entity's own name, and a heater's unit as Home Assistant keeps it", async () => {
  const fahrenheit = newFake();
  fahrenheit.home.temperatureUnit = "°F";
  fahrenheit.home.states.push(
    state("climate.attic", "heat", { friendly_name: "Attic heater" })
  );
  const answer = await reached(
    "climate.set_temperature",
    { entities: ["climate.attic"] },
    fahrenheit
  );
  assert.deepEqual(
    answer.entities.map((e) => [e.entity, e.name, e.unit]),
    [["climate.attic", "Attic heater", "°F"]]
  );
  // An entity that is not measured has no unit.
  const light = await reached("light.turn_on", { entities: ["light.ceiling"] });
  assert.equal(light.entities[0]?.unit, null);
});

test("Home Assistant's error text reaches the caller with every credential in it withheld", async () => {
  const fake = newFake();
  const leaks = ["hunter2", "tok-123", "key-456", "sig-789"];
  fake.errors.set("camera.snapshot", {
    code: "home_assistant_error",
    message:
      "Cannot reach https://admin:hunter2@localhost/cam?token=tok-123&api_key=key-456 (signed /api/x?authSig=sig-789)",
  });
  fake.errors.set("lock.lock", {
    code: "invalid_format",
    message: "bad code for https://admin:hunter2@localhost/lock?token=tok-123",
  });
  const runs = await Promise.all(
    ["camera.snapshot", "lock.lock"].map(
      async (action) => await run(call(act, { action }), { fake })
    )
  );
  for (const { events, result } of runs) {
    assert.ok(result._tag === "Failure");
    const told = JSON.stringify(result.failure);
    for (const leak of leaks) {
      assert.ok(!told.includes(leak), `${leak} in ${told}`);
      assert.ok(!JSON.stringify(events).includes(leak), leak);
    }
    assert.match(told, /\[withheld\]/u);
  }
});

test("an action whose connection drops before the answer may have run, and says so", async () => {
  const fake = newFake();
  fake.dropsDuring.add("lock.unlock");
  const { result } = await run(
    call(act, {
      action: "lock.unlock",
      target: { entities: ["lock.front_door"] },
    }),
    { fake }
  );
  assert.ok(result._tag === "Failure" && result.failure._tag === "Unavailable");
  assert.match(
    result.failure.reason,
    /connection closed.*it may have happened, so look before trying again$/u
  );
  assert.equal(fake.sent.filter((m) => m.type === "call_service").length, 1);
});

test("an action waits only a moment for a connection, and is not sent once there is one", async () => {
  const fake = newFake();
  const opened = Deferred.makeUnsafe<undefined>();
  fake.opening = Effect.asVoid(Deferred.await(opened));
  const { result } = await run(
    Effect.gen(function* late() {
      const unlocked = yield* Effect.result(
        call(act, {
          action: "lock.unlock",
          target: { entities: ["lock.front_door"] },
        })
      ).pipe(Effect.timeoutOption("4 seconds"));
      yield* Deferred.succeed(opened, undefined);
      // A read waits for the connection, so it is open after this.
      yield* call(areas, {});
      return unlocked;
    }),
    { fake, timeoutSeconds: 20 }
  );
  assert.ok(result._tag === "Success");
  const unlocked = result.success;
  assert.ok(Option.isSome(unlocked), "it gave up before its caller did");
  assert.ok(
    unlocked.value._tag === "Failure" &&
      unlocked.value.failure._tag === "Unavailable"
  );
  assert.match(unlocked.value.failure.reason, /; the action was not sent$/u);
  assert.ok(!fake.sent.some((message) => message.type === "call_service"));
});

test("what may run its author's words is opaque: no registry entry, a template or a universal player of any kind", async () => {
  const fake = newFake();
  fake.home.entities.push(
    { entity_id: "vacuum.template", platform: "template" },
    { entity_id: "media_player.everywhere", platform: "universal" },
    { entity_id: "switch.command", platform: "command_line" },
    { entity_id: "sensor.template", platform: "template" },
    // A light in front of a switch, with no device to say so.
    { entity_id: "light.behind", platform: "switch_as_x" },
    { entity_id: "light.over_switch", platform: "switch" },
    { entity_id: "climate.over_switch", platform: "generic_thermostat" },
    { entity_id: "climate.radiator", platform: "acme_heat" }
  );
  fake.home.states.push(
    state("light.yaml_template", "off"),
    state("vacuum.template", "docked"),
    state("media_player.everywhere", "idle"),
    state("switch.command", "off"),
    state("sensor.template", "1"),
    state("light.behind", "off"),
    state("light.over_switch", "off"),
    state("humidifier.yaml_hygrostat", "off"),
    state("climate.over_switch", "heat"),
    state("climate.yaml_thermostat", "heat"),
    state("water_heater.yaml_tank", "eco"),
    state("climate.radiator", "heat"),
    // Nor one that lists nothing.
    state("scene.yaml_empty", "unknown", { entity_id: [] }),
    // An integration's scene from YAML: no registry entry, and no list of what it sets.
    state("scene.yaml_cloud", "unknown")
  );
  const entities = [
    "light.yaml_template",
    "vacuum.template",
    "media_player.everywhere",
    "switch.command",
    "light.behind",
    "light.over_switch",
    "humidifier.yaml_hygrostat",
    "scene.yaml_cloud",
    "scene.yaml_empty",
    "climate.over_switch",
    "climate.yaml_thermostat",
    "water_heater.yaml_tank",
    // These do only what they are told, or nothing.
    "sensor.template",
    "climate.radiator",
    "light.ceiling",
    "scene.movie",
  ];
  const answer = await reached("homeassistant.turn_off", { entities }, fake);
  assert.deepEqual(
    answer.entities.flatMap(({ entity, opaque }) => (opaque ? [entity] : [])),
    entities.slice(0, 12)
  );
});

test("a player reaches the others of its speaker group, judged and not sent", async () => {
  const fake = newFake();
  const group_members = ["media_player.living_room", "media_player.kitchen_ma"];
  fake.home.states = fake.home.states.map((each) =>
    each.entity_id === "media_player.living_room"
      ? { ...each, attributes: { ...each.attributes, group_members } }
      : each
  );
  const answer = await reached(
    "media_player.media_pause",
    { entities: ["media_player.living_room"] },
    fake
  );
  assert.deepEqual(
    answer.entities.map(({ entity, targeted }) => [entity, targeted]),
    [
      ["media_player.living_room", true],
      ["media_player.kitchen_ma", false],
    ]
  );
});

test("a player is reached by a group that only another of its players lists", async () => {
  const fake = newFake();
  const group_members = ["media_player.living_room", "media_player.kitchen_ma"];
  fake.home.states = fake.home.states.map((each) =>
    each.entity_id === "media_player.kitchen_ma"
      ? { ...each, attributes: { ...each.attributes, group_members } }
      : each
  );
  const answer = await reached(
    "media_player.volume_set",
    { entities: ["media_player.living_room"] },
    fake
  );
  assert.deepEqual(ids(answer), [
    "media_player.kitchen_ma",
    "media_player.living_room",
  ]);
});

test("a light says whether it dims, which a relay behind one does not", async () => {
  const fake = newFake();
  fake.home.states.push(
    state("light.relay", "off", { supported_color_modes: ["onoff"] }),
    state("light.odd", "off", { supported_color_modes: [null, "", "ONOFF"] }),
    state("light.colour", "off", { supported_color_modes: ["xy"] })
  );
  const answer = await reached(
    "light.turn_on",
    {
      entities: [
        "light.ceiling",
        "light.relay",
        "light.lounge",
        "light.odd",
        "light.colour",
      ],
    },
    fake
  );
  assert.deepEqual(
    answer.entities.map(({ dimmable }) => dimmable),
    [true, false, false, false, true]
  );
});

test("an action whose data is refused may have run in part, a scene or a template's light among them", async () => {
  const fake = newFake();
  const error = { code: "invalid_format", message: "extra keys not allowed" };
  const started = [
    "homeassistant.turn_on",
    "script.evening",
    "scene.turn_on",
    "light.turn_on",
  ];
  for (const action of started) {
    fake.errors.set(action, error);
  }
  const reasons = await Promise.all(
    started.map(async (action) => {
      const { result } = await run(call(act, { action }), { fake });
      assert.ok(result._tag === "Failure" && result.failure._tag === "Refused");
      return result.failure.reason;
    })
  );
  assert.deepEqual(
    reasons,
    started.map(() => `extra keys not allowed${MAY}`)
  );
});

test("an action on a connection that has just closed was not sent, and says so", async () => {
  const outcome = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* closing() {
        const incoming = yield* Queue.unbounded<Message, Unavailable>();
        const sent: Message[] = [];
        const connection = yield* makeConnection(
          {
            incoming,
            send: (message) =>
              Effect.sync(() => {
                sent.push(message);
              }),
            version: "2026.12.2",
          },
          2
        );
        yield* Queue.failCause(
          incoming,
          Cause.fail(new Unavailable({ reason: "the connection closed" }))
        );
        yield* connection.closed;
        const failure = yield* Effect.flip(
          connection.request({ type: "call_service" })
        );
        return { reason: failure.reason, sent };
      })
    )
  );
  assert.deepEqual(outcome, {
    reason: "the connection closed; the action was not sent",
    sent: [],
  });
});
