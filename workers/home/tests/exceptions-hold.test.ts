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

test("an exception for lights holds no relay called a gate or a heater, nor a heater on a dimmer", async () => {
  const flat = flatOf();
  const [like] = flat.states;
  assert.ok(like);
  const lights = [
    ["light.yard", "Hoftor", false],
    ["light.gate", "Relay 1", false],
    ["light.terrace", "Infrarotheizung", false],
    ["light.patio", "Patio heater", true],
    ["light.channel_1", "Channel 1", false, "Hoftor"],
    ["light.channel_2", "Channel 2", false, "Infrarotheizung"],
    // These are lamps.
    ["light.shelf", "Shelf", false],
    ["light.drive", "Gate lamp", true],
    ["light.inside", "Lamp", false, "Kitchen oven"],
  ] as const;
  for (const [entity, name, dimmable, deviceName = null] of lights) {
    flat.states.push({
      ...like,
      area: null,
      attributes: {},
      device: null,
      deviceClass: null,
      entity,
      kind: "light",
      name,
    });
    flat.facts.set(entity, { deviceName, dimmable });
  }
  const { fake, run } = setup(["light"], flat);
  const results = await Promise.all(
    lights.map(
      async ([entity]) =>
        await run(
          call(callAction, {
            action: "light.turn_on",
            target: { entities: [`fake:${entity}`] },
          })
        )
    )
  );
  const asked = lights.flatMap(([entity], index) => {
    const result = results[index];
    return result?._tag === "Failure" && result.failure._tag === "Sensitive"
      ? [entity]
      : [];
  });
  assert.deepEqual(asked, [
    "light.yard",
    "light.gate",
    "light.terrace",
    "light.patio",
    "light.channel_1",
    "light.channel_2",
  ]);
  assert.equal(fake.acted.length, 3);
});
