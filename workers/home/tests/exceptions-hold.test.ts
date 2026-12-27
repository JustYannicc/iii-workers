// What an exception does not cover asks, by every door: the other players of a speaker group, data a
// person's own rule does not allow, and an id that names one thing here and another on a second
// backend. And a call of two steps says when the first one ran.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import {
  askAction,
  callAction,
  clean,
  control,
  play,
} from "../src/contracts.ts";
import type { Reached } from "../src/contracts/provider.ts";
import type { HomeOptions } from "../src/testing.ts";
import { withHome } from "../src/testing.ts";
import { fakeBackend, flatOf } from "./fake-backend.ts";

const SPEAKER = "fake:media_player.speaker";
const BEDROOM = "fake:media_player.bedroom";

/** The flat with the speaker grouped with one in the bedroom. */
const grouped = () => {
  const flat = flatOf();
  const speaker = flat.states.find(
    ({ entity }) => entity === "media_player.speaker"
  );
  assert.ok(speaker);
  const group_members = ["media_player.speaker", "media_player.bedroom"];
  flat.states = [
    ...flat.states.filter((state) => state !== speaker),
    ...group_members.map((entity) => ({
      ...speaker,
      attributes: { ...speaker.attributes, group_members },
      entity,
    })),
  ];
  return flat;
};

const setup = (withoutAsking: readonly string[], flat = flatOf()) => {
  const { fake, live } = fakeBackend("fake", flat);
  return {
    fake,
    ...withHome(live, { settings: { sensitive: { withoutAsking } } }),
  };
};

const playSomething = call(play, {
  media: "spotify:track:abc",
  players: [SPEAKER],
});
const pause = call(control, { command: "pause", players: [SPEAKER] });
const next = call(callAction, {
  action: "media_player.media_next_track",
  target: { entities: [SPEAKER] },
});

test("a speaker grouped with one that is not an exception asks, and the question names it", async () => {
  const { fake, run } = setup([SPEAKER], grouped());
  const results = [await run(playSomething), await run(pause), await run(next)];
  for (const result of results) {
    assert.ok(result._tag === "Failure" && result.failure._tag === "Sensitive");
    assert.deepEqual(result.failure.matched, [BEDROOM]);
  }
  assert.deepEqual(fake.acted, []);
  const asked = await run(
    call(askAction, {
      action: "media_player.media_pause",
      target: { entities: [SPEAKER] },
    })
  );
  assert.ok(asked._tag === "Success");
  assert.match(asked.success.words, /Reaches: fake:media_player\.bedroom/u);
});

test("a group of exceptions goes ahead, and only the player named is told", async () => {
  const { fake, run } = setup([SPEAKER, BEDROOM], grouped());
  const paused = await run(pause);
  assert.equal(paused._tag, "Success");
  assert.deepEqual(
    fake.acted.map(({ target }) => target),
    [{ entities: ["media_player.speaker"] }]
  );
});

test("a vacuum's rooms are judged: a rule that takes none asks", async () => {
  const everyday = [{ action: "vacuum.clean_area", data: {} }];
  const { fake, live } = fakeBackend("fake");
  const { run } = withHome(live, {
    settings: { sensitive: { everyday, withoutAsking: ["vacuum"] } },
  });
  const result = await run(
    call(clean, { areas: ["fake:kitchen"], vacuum: "fake:vacuum.robot" })
  );
  assert.ok(result._tag === "Failure" && result.failure._tag === "Sensitive");
  assert.match(result.failure.matched.join(" "), /cleaning_area_id/u);
  assert.deepEqual(fake.acted, []);
});

test("players of two backends are never joined, and one's id is not taken for the other's", async () => {
  const here = fakeBackend("fake");
  const there = fakeBackend("cabin");
  const settings: HomeOptions["settings"] = {
    sensitive: { withoutAsking: ["media_player"] },
  };
  const { run } = withHome([...here.live, ...there.live], { settings });
  const join = {
    action: "media_player.join",
    data: { group_members: ["media_player.b"] },
    target: { entities: [SPEAKER, "cabin:media_player.b"] },
  };
  const joined = [
    await run(call(callAction, join)),
    await run(call(askAction, join)),
  ];
  for (const result of joined) {
    assert.ok(result._tag === "Failure" && result.failure._tag === "Refused");
    assert.match(result.failure.reason, /different backends/u);
  }
  // Any other action that names it in its data asks.
  const other = await run(
    call(callAction, {
      ...join,
      action: "media_player.select_source",
      data: { source: "media_player.b" },
    })
  );
  assert.ok(other._tag === "Failure" && other.failure._tag === "Sensitive");
  assert.deepEqual([...here.fake.acted, ...there.fake.acted], []);
});

test("a play or a start refused after its first step says that the step ran", async () => {
  const { fake, live } = fakeBackend("fake");
  // Somebody is home, and home may say so: a vacuum starts without asking.
  const { run } = withHome(live, {
    settings: {
      sensitive: { withoutAsking: ["media_player", "vacuum"] },
      withheld: [],
    },
  });
  fake.refuses.add("media_player.play_media").add("vacuum.start");
  const played = await run(
    call(play, {
      media: "spotify:track:abc",
      players: [SPEAKER],
      volume: 0.4,
    })
  );
  const started = await run(
    call(clean, { fanSpeed: "quiet", vacuum: "fake:vacuum.robot" })
  );
  const reasons = [played, started].map((result) => {
    assert.ok(result._tag === "Failure" && result.failure._tag === "Refused");
    return result.failure.reason;
  });
  assert.deepEqual(reasons, [
    "the volume is set; the rest failed: the device is busy",
    "the fan speed is set; the rest failed: the device is busy",
  ]);
  assert.equal(fake.acted.length, 2);
});

test("a player that joins while the volume is set does not get the music", async () => {
  const flat = flatOf();
  const { fake, run } = setup([SPEAKER], flat);
  fake.during.set("media_player.volume_set", () => {
    flat.states = grouped().states;
  });
  const played = await run(
    call(play, {
      media: "spotify:track:abc",
      players: [SPEAKER],
      volume: 0.4,
    })
  );
  assert.ok(played._tag === "Failure" && played.failure._tag === "Refused");
  assert.match(
    played.failure.reason,
    /^the volume is set; the rest failed: it reaches fake:media_player\.bedroom by now/u
  );
  assert.deepEqual(
    fake.acted.map(({ action }) => action),
    ["media_player.volume_set"]
  );
});

test("a vacuum is judged again once its fan speed is set", async () => {
  const flat = flatOf();
  const { fake, live } = fakeBackend("fake", flat);
  const { run } = withHome(live, {
    settings: { sensitive: { withoutAsking: ["vacuum"] }, withheld: [] },
  });
  fake.during.set("vacuum.set_fan_speed", () => {
    flat.nobodyHome = true;
  });
  const started = await run(
    call(clean, { fanSpeed: "quiet", vacuum: "fake:vacuum.robot" })
  );
  assert.ok(started._tag === "Failure" && started.failure._tag === "Refused");
  assert.match(
    started.failure.reason,
    /^the fan speed is set; .*nobody is home/u
  );
  assert.equal(fake.acted.length, 1);
});

test("data names an entity only where the target names it as one", async () => {
  const { fake, run } = setup(["media_player"]);
  const joined = await run(
    call(callAction, {
      action: "media_player.join",
      data: { group_members: ["media_player.bedroom"] },
      target: { devices: ["fake:media_player.bedroom"], entities: [SPEAKER] },
    })
  );
  assert.ok(joined._tag === "Failure" && joined.failure._tag === "Sensitive");
  assert.match(
    joined.failure.matched.join(" "),
    /media_player\.bedroom in data/u
  );
  assert.deepEqual(fake.acted, []);
});

test("a scene that sets a heater asks by whichever action it is turned on", async () => {
  const flat = flatOf();
  flat.members.set("scene.leaving", ["climate.living"]);
  const { fake, run } = setup(["scene", "climate"], flat);
  const target = { entities: ["fake:scene.leaving"] };
  const results = [
    await run(call(callAction, { action: "scene.turn_on", target })),
    await run(call(callAction, { action: "homeassistant.turn_on", target })),
  ];
  for (const result of results) {
    assert.ok(result._tag === "Failure" && result.failure._tag === "Sensitive");
    assert.deepEqual(result.failure.matched, ["fake:climate.living"]);
  }
  assert.deepEqual(fake.acted, []);
  // Asking the backend for its state again changes nothing.
  const read = await run(
    call(callAction, { action: "homeassistant.update_entity", target })
  );
  assert.equal(read._tag, "Success");
});

type Lamp = readonly [entity: string, name: string, facts?: Partial<Reached>];

/** Which of these ask, each turned on by itself with lights and fans as exceptions. */
const askedOf = async (lamps: readonly Lamp[]) => {
  const flat = flatOf();
  const [like] = flat.states;
  assert.ok(like);
  for (const [entity, name, facts = {}] of lamps) {
    flat.states.push({
      ...like,
      area: null,
      attributes: {},
      device: null,
      deviceClass: null,
      entity,
      kind: entity.slice(0, entity.indexOf(".")),
      name,
    });
    flat.facts.set(entity, { dimmable: false, ...facts });
  }
  const { fake, run } = setup(["light", "fan"], flat);
  const results = await Promise.all(
    lamps.map(
      async ([entity]) =>
        await run(
          call(callAction, {
            action: `${entity.slice(0, entity.indexOf("."))}.turn_on`,
            target: { entities: [`fake:${entity}`] },
          })
        )
    )
  );
  const asked = lamps.flatMap(([, name], index) => {
    const result = results[index];
    return result?._tag === "Failure" && result.failure._tag === "Sensitive"
      ? [name]
      : [];
  });
  assert.equal(fake.acted.length, lamps.length - asked.length);
  return asked;
};

const THERMOSTAT: Partial<Reached> = {
  siblings: [{ deviceClass: null, entity: "climate.hall", kind: "climate" }],
};

test("an exception for lights and fans holds no relay of a gate, a valve or a heater, nor a heater on a dimmer", async () => {
  const relays: readonly Lamp[] = [
    ["light.yard", "Hoftor"],
    ["light.gate", "Relay 1"],
    ["light.terrace", "Infrarotheizung"],
    ["light.patio", "Patio heater", { dimmable: true }],
    ["light.warm", "Heat lamp"],
    ["light.spa", "Sauna"],
    ["light.channel_1", "Channel 1", { deviceName: "Hoftor" }],
    ["light.channel_2", "Channel 2", { deviceName: "Infrarotheizung" }],
    ["light.channel_3", "Channel 3", { deviceName: "Gasventil" }],
    ["fan.channel_4", "Channel 4", { deviceName: "Main water valve" }],
    ["fan.space_heater", "Space heater"],
    ["light.panel", "Infrarotheizung 2", THERMOSTAT],
    ["light.dimmed", "Infrarotheizung 3", { ...THERMOSTAT, dimmable: true }],
    // A heater named after its room.
    ["light.relay_1", "Ofen Wohnzimmer"],
    ["light.relay_2", "Kamin Wohnzimmer"],
    ["light.relay_3", "Sauna Keller"],
    ["light.relay_4", "Coffee machine kitchen corner"],
    // What works a door, whatever else it is called.
    ["light.relay_5", "Türöffner Licht"],
    ["light.relay_6", "Garage opener light"],
    ["light.relay_7", "Gate relay light"],
    ["light.relay_8", "Door lock LED"],
    ["light.relay_9", "Channel 9", { deviceName: "Torantrieb Licht" }],
    ["light.relay_10", "Elektrokamin"],
    ["light.relay_11", "Tischgrill"],
    ["light.relay_12", "Infrarot Strahler"],
    ["light.relay_13", "Infrarot Panel", THERMOSTAT],
    ["light.relay_14", "Quarzstrahler"],
    ["light.relay_15", "Handtuchtrockner"],
    ["light.relay_16", "Hot tub"],
    ["light.relay_17", "Sirene"],
  ];
  assert.deepEqual(
    await askedOf(relays),
    relays.map(([, name]) => name)
  );
});

test("an exception for lights holds the lamps at a door, a fireplace or a heater, which call themselves one", async () => {
  const lamps: readonly Lamp[] = [
    ["light.shelf", "Shelf"],
    ["light.drive", "Gate lamp", { dimmable: true }],
    ["light.front_door_light", "Front door light"],
    ["light.haustur_licht", "Haustür Licht", { deviceName: "Haustür Licht" }],
    ["light.einfahrt_licht", "Einfahrt Licht"],
    ["light.coffee_table_lamp", "Coffee table lamp"],
    ["light.kaffeetisch", "Kaffeetisch"],
    ["light.heizraum", "Heizraum"],
    ["light.sauna_licht", "Sauna Licht"],
    ["light.fireplace_light", "Fireplace light"],
    ["light.lamp_1", "Haustür Beleuchtung"],
    ["light.lamp_2", "Haustür Laterne"],
    ["light.lamp_3", "Front door sconce"],
    ["light.lamp_4", "Kamin Lichtleiste"],
    ["light.lamp_5", "Coffee corner"],
    ["light.lamp_6", "Boiler room"],
    ["light.lamp_7", "Schloss Licht"],
    // The price of these: a relay set up as a light and called one is taken for the lamp.
    ["light.lamp_8", "Hoftor Licht"],
    ["light.inside", "Lamp", { deviceName: "Kitchen oven" }],
    ["light.panel_licht", "Infrarotheizung Licht", THERMOSTAT],
  ];
  assert.deepEqual(await askedOf(lamps), []);
  // The built-in rules for ids hold for a lamp too.
  assert.deepEqual(
    await askedOf([["light.kitchen_oven_light", "Kitchen oven light"]]),
    ["Kitchen oven light"]
  );
});
