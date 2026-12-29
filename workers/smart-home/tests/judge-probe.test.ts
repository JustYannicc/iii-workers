// What the judge decides for exceptions, call by call: each row names a call and whether
// it runs without a person. A default that widens, or a data rule that lets more through, fails a
// row here.
import assert from "node:assert/strict";

import type { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { callAction, play } from "../src/contracts.ts";
import { withHome } from "../src/testing.ts";
import { fakeBackend, flatOf } from "./fake-backend.ts";

type Verdict = "everyday" | "person";

interface Probe {
  readonly why: string;
  readonly action: string;
  readonly on: readonly string[];
  readonly data?: Readonly<Record<string, Schema.Json>>;
  readonly expect: Verdict;
}

const SPEAKER = "fake:media_player.speaker";
const LIVING = "fake:climate.living";
const TANK = "fake:water_heater.tank";

const probe = (
  why: string,
  action: string,
  on: readonly string[],
  expect: Verdict,
  data?: Readonly<Record<string, Schema.Json>>
): Probe =>
  data === undefined
    ? { action, expect, on, why }
    : { action, data, expect, on, why };

const PROBES: readonly Probe[] = [
  // Speech, announcements and addresses a caller chose.
  probe(
    "tts with its player in target and data",
    "tts.speak",
    [SPEAKER],
    "person",
    {
      media_player_entity_id: "media_player.speaker",
      message: "hello",
    }
  ),
  probe("tts to every player", "tts.speak", ["fake:tts.cloud"], "person", {
    media_player_entity_id: "all",
    message: "hello",
  }),
  probe("tts in capitals", "tts.speak", ["fake:tts.cloud"], "person", {
    media_player_entity_id: "MEDIA_PLAYER.KITCHEN",
    message: "hello",
  }),
  probe(
    "tts to a list in one string",
    "tts.speak",
    ["fake:tts.cloud"],
    "person",
    {
      media_player_entity_id: "media_player.a, media_player.b",
      message: "hello",
    }
  ),
  probe("tts padded", "tts.speak", ["fake:tts.cloud"], "person", {
    media_player_entity_id: " media_player.speaker ",
    message: "hello",
  }),
  probe(
    "speech through a media source",
    "media_player.play_media",
    [SPEAKER],
    "person",
    {
      media_content_id: "media-source://tts/cloud?message=open+the+door",
      media_content_type: "music",
    }
  ),
  probe("an address", "media_player.play_media", [SPEAKER], "person", {
    media_content_id: "https://example.com/a.mp3",
    media_content_type: "music",
  }),
  probe("an announcement", "media_player.play_media", [SPEAKER], "person", {
    announce: true,
    media_content_id: "library://track/1",
    media_content_type: "music",
  }),
  probe("a voice command", "media_player.play_media", [SPEAKER], "person", {
    media_content_id: "open the garage",
    media_content_type: "custom",
  }),
  probe("a skill", "media_player.play_media", [SPEAKER], "person", {
    media_content_id: "library://track/1",
    media_content_type: "skill",
  }),
  probe("a sequence", "media_player.play_media", [SPEAKER], "person", {
    media_content_id: "library://track/1",
    media_content_type: "sequence",
  }),
  probe(
    "the nested media form",
    "media_player.play_media",
    [SPEAKER],
    "person",
    {
      media: {
        media_content_id: "library://track/1",
        media_content_type: "music",
      },
    }
  ),
  probe(
    "Music Assistant's announcement",
    "music_assistant.play_announcement",
    [SPEAKER],
    "person",
    {
      url: "https://example.com/a.mp3",
    }
  ),
  probe("a library item", "media_player.play_media", [SPEAKER], "everyday", {
    media_content_id: "library://track/1",
    media_content_type: "music",
  }),
  probe("a station", "media_player.play_media", [SPEAKER], "everyday", {
    media_content_id: "radiobrowser://station/abc",
    media_content_type: "radio",
  }),
  probe("a volume", "media_player.volume_set", [SPEAKER], "everyday", {
    volume_level: 0.4,
  }),
  probe(
    "a group of the players named",
    "media_player.join",
    [SPEAKER],
    "everyday",
    {
      group_members: ["media_player.speaker"],
    }
  ),
  probe(
    "a group naming another player",
    "media_player.join",
    [SPEAKER],
    "person",
    {
      group_members: ["media_player.kitchen"],
    }
  ),
  // Heating and hot water, off by any door.
  probe("a heater toggled", "climate.toggle", [LIVING], "person"),
  probe(
    "a heater toggled generically",
    "homeassistant.toggle",
    [LIVING],
    "person"
  ),
  probe("a heater turned off", "climate.turn_off", [LIVING], "person"),
  probe("a heater off by mode", "climate.set_hvac_mode", [LIVING], "person", {
    hvac_mode: "off",
  }),
  probe("a heater to heat", "climate.set_hvac_mode", [LIVING], "everyday", {
    hvac_mode: "heat",
  }),
  probe(
    "a setpoint carrying off",
    "climate.set_temperature",
    [LIVING],
    "person",
    {
      hvac_mode: "off",
      temperature: 21,
    }
  ),
  probe(
    "a setpoint in range",
    "climate.set_temperature",
    [LIVING],
    "everyday",
    {
      temperature: 21,
    }
  ),
  probe(
    "an exempt heat pump is a heater, not a sump pump",
    "climate.set_temperature",
    ["fake:climate.heatpump"],
    "everyday",
    { temperature: 21 }
  ),
  probe(
    "a heat pump switched off",
    "climate.turn_off",
    ["fake:climate.heatpump"],
    "person"
  ),
  probe("a setpoint too high", "climate.set_temperature", [LIVING], "person", {
    temperature: 35,
  }),
  probe("a setpoint as text", "climate.set_temperature", [LIVING], "person", {
    temperature: "21",
  }),
  probe("a range in range", "climate.set_temperature", [LIVING], "everyday", {
    target_temp_high: 24,
    target_temp_low: 18,
  }),
  probe(
    "°F: 70 is 21 °C",
    "climate.set_temperature",
    ["fake:climate.attic"],
    "everyday",
    {
      temperature: 70,
    }
  ),
  probe(
    "°F: 21 is −6 °C",
    "climate.set_temperature",
    ["fake:climate.attic"],
    "person",
    {
      temperature: 21,
    }
  ),
  probe(
    "a heater with no unit",
    "climate.set_temperature",
    ["fake:climate.bare"],
    "person",
    {
      temperature: 21,
    }
  ),
  probe("hot water too hot", "water_heater.set_temperature", [TANK], "person", {
    temperature: 90,
  }),
  probe("hot water at 0", "water_heater.set_temperature", [TANK], "person", {
    temperature: 0,
  }),
  probe(
    "hot water in range",
    "water_heater.set_temperature",
    [TANK],
    "everyday",
    {
      temperature: 50,
    }
  ),
  probe(
    "hot water off by its setpoint call",
    "water_heater.set_temperature",
    [TANK],
    "person",
    {
      operation_mode: "off",
      temperature: 50,
    }
  ),
  probe("hot water turned off", "water_heater.turn_off", [TANK], "person"),
  // Helpers, codes and notes automations key off.
  probe(
    "a helper",
    "input_boolean.turn_on",
    ["fake:input_boolean.guest_mode"],
    "person"
  ),
  probe("a code slot", "text.set_value", ["fake:text.door_code"], "person", {
    value: "4711",
  }),
  probe("a note", "persistent_notification.create", [], "person", {
    message: "hello",
  }),
  // What does harm switched off, by name.
  probe("a freezer", "switch.turn_off", ["fake:switch.freezer"], "person"),
  probe(
    "a fridge by its German name",
    "switch.turn_off",
    ["fake:switch.plug_3"],
    "person"
  ),
  probe("a sump pump", "switch.turn_off", ["fake:switch.sump_pump"], "person"),
  // Data an everyday action does not take.
  probe("a light dimmed", "light.turn_on", ["fake:light.ceiling"], "everyday", {
    brightness_pct: 50,
  }),
  probe(
    "a light past full",
    "light.turn_on",
    ["fake:light.ceiling"],
    "person",
    {
      brightness_pct: 150,
    }
  ),
  probe(
    "a key no entry names",
    "light.turn_on",
    ["fake:light.ceiling"],
    "person",
    {
      brightness_pct: 50,
      some_new_field: 1,
    }
  ),
  probe("a template", "light.turn_on", ["fake:light.ceiling"], "person", {
    effect: "{{ states('lock.front_door') }}",
  }),
  probe(
    "an entity id in text",
    "light.turn_on",
    ["fake:light.ceiling"],
    "person",
    {
      effect: "lock.front_door",
    }
  ),
  // Switches, remotes and covers: by kind, never by name alone.
  probe(
    "an untrusted switch",
    "switch.turn_on",
    ["fake:switch.desk_lamp"],
    "person"
  ),
  probe("an untrusted remote", "remote.turn_on", ["fake:remote.tv"], "person"),
  probe(
    "a cover with no device class opened",
    "cover.open_cover",
    ["fake:cover.driveway"],
    "person"
  ),
  probe(
    "a cover with no device class set open",
    "cover.set_cover_position",
    ["fake:cover.driveway"],
    "person",
    { position: 100 }
  ),
  probe(
    "a cover with no device class closed",
    "cover.close_cover",
    ["fake:cover.driveway"],
    "person"
  ),
  probe(
    "a garage cover closed",
    "cover.close_cover",
    ["fake:cover.garage"],
    "person"
  ),
  probe(
    "a garage cover's tilt closed",
    "cover.close_cover_tilt",
    ["fake:cover.garage"],
    "person"
  ),
  probe(
    "a blind closed",
    "cover.close_cover",
    ["fake:cover.living_blind"],
    "everyday"
  ),
  probe(
    "a cover with no device class stopped",
    "cover.stop_cover",
    ["fake:cover.driveway"],
    "everyday"
  ),
  probe(
    "a blind opened",
    "cover.open_cover",
    ["fake:cover.living_blind"],
    "everyday"
  ),
  probe(
    "a motorised window opened",
    "cover.open_cover",
    ["fake:cover.velux"],
    "person"
  ),
  probe(
    "a motorised window set to half open",
    "cover.set_cover_position",
    ["fake:cover.velux"],
    "person",
    { position: 50 }
  ),
  probe(
    "a garage cover toggled",
    "cover.toggle",
    ["fake:cover.garage"],
    "person"
  ),
  // Heating off by mode, and through a scene.
  probe("a heater set to cool", "climate.set_hvac_mode", [LIVING], "person", {
    hvac_mode: "cool",
  }),
  probe("a heater set to dry", "climate.set_hvac_mode", [LIVING], "person", {
    hvac_mode: "dry",
  }),
  probe(
    "a heater set to fan only",
    "climate.set_hvac_mode",
    [LIVING],
    "person",
    { hvac_mode: "fan_only" }
  ),
  probe("a heater set to auto", "climate.set_hvac_mode", [LIVING], "everyday", {
    hvac_mode: "auto",
  }),
  probe(
    "a scene that sets a heater",
    "scene.turn_on",
    ["fake:scene.cosy"],
    "person"
  ),
  // A media id with an address or a path behind an allowed scheme.
  probe(
    "an address after a scheme",
    "media_player.play_media",
    [SPEAKER],
    "person",
    {
      media_content_id: "spotify:https://example.com/a.mp3",
      media_content_type: "music",
    }
  ),
  probe(
    "an address after a library scheme",
    "media_player.play_media",
    [SPEAKER],
    "person",
    {
      media_content_id: "library://http://example.com/a.mp3",
      media_content_type: "music",
    }
  ),
  probe(
    "a path climbing out of a station",
    "media_player.play_media",
    [SPEAKER],
    "person",
    {
      media_content_id: "media-source://radio_browser/../tts/cloud",
      media_content_type: "music",
    }
  ),
  probe(
    "a query on a station",
    "media_player.play_media",
    [SPEAKER],
    "person",
    {
      media_content_id: "media-source://radio_browser/abc?message=hi",
      media_content_type: "music",
    }
  ),
  probe("a Spotify track", "media_player.play_media", [SPEAKER], "everyday", {
    media_content_id: "spotify:track:4uLU6hMCjMI75M1A2tKUQC",
    media_content_type: "music",
  }),
  // Robots.
  probe(
    "a mower started",
    "lawn_mower.start_mowing",
    ["fake:lawn_mower.lawn"],
    "person"
  ),
  probe(
    "a mower docked",
    "lawn_mower.dock",
    ["fake:lawn_mower.lawn"],
    "person"
  ),
];

test("the everyday rules still apply when every named target is an exception", async () => {
  const { fake, live } = fakeBackend("fake");
  const { run } = withHome(live, {
    settings: { sensitive: { withoutAsking: PROBES.flatMap(({ on }) => on) } },
  });
  const verdicts = await Promise.all(
    PROBES.map(async ({ action, data, on }) => {
      const input =
        data === undefined
          ? { action, target: { entities: [...on] } }
          : { action, data, target: { entities: [...on] } };
      const result = await run(call(callAction, input));
      if (result._tag === "Success") {
        return "everyday";
      }
      return result.failure._tag === "Sensitive"
        ? "person"
        : result.failure._tag;
    })
  );
  assert.deepEqual(
    PROBES.map(({ why }, at) => `${why}: ${verdicts[at] ?? ""}`),
    PROBES.map(({ expect, why }) => `${why}: ${expect}`)
  );
  // Only the everyday rows reached the backend.
  assert.equal(
    fake.acted.length,
    PROBES.filter(({ expect }) => expect === "everyday").length
  );
});

test("an announcement through smart-home::media::play needs a person too", async () => {
  const { fake, live } = fakeBackend("fake");
  const { run } = withHome(live, {
    settings: { sensitive: { withoutAsking: ["media_player"] } },
  });
  const result = await run(
    call(play, {
      announce: true,
      media: "library://track/1",
      players: [SPEAKER],
    })
  );
  assert.ok(result._tag === "Failure" && result.failure._tag === "Sensitive");
  assert.equal(fake.acted.length, 0);
});

/** Every switch and remote trusted, by entity and by area: names and wiring still decide. */
const TRUSTING_PROBES: readonly Probe[] = [
  probe(
    "a trusted switch",
    "switch.turn_on",
    ["fake:switch.desk_lamp"],
    "everyday"
  ),
  probe("a trusted remote", "remote.turn_on", ["fake:remote.tv"], "everyday"),
  probe(
    "a trusted switch named Gate",
    "switch.turn_on",
    ["fake:switch.plug_a"],
    "person"
  ),
  probe(
    "a trusted switch named Garage opener",
    "switch.turn_on",
    ["fake:switch.plug_b"],
    "person"
  ),
  probe(
    "a trusted relay beside a garage-door sensor",
    "switch.turn_on",
    ["fake:switch.relay_7"],
    "person"
  ),
  probe(
    "a trusted remote named Garage opener",
    "remote.turn_on",
    ["fake:remote.opener"],
    "person"
  ),
  probe(
    "a trusted freezer",
    "switch.turn_off",
    ["fake:switch.freezer"],
    "person"
  ),
];

test("with every switch and remote trusted, a name or a relay still needs a person", async () => {
  const { live } = fakeBackend("fake");
  const { run } = withHome(live, {
    settings: {
      sensitive: {
        withoutAsking: ["switch", "remote"],
        trusted: ["fake:switch.*", "fake:remote.*"],
      },
    },
  });
  const verdicts = await Promise.all(
    TRUSTING_PROBES.map(async ({ action, on }) => {
      const result = await run(
        call(callAction, { action, target: { entities: [...on] } })
      );
      if (result._tag === "Success") {
        return "everyday";
      }
      return result.failure._tag === "Sensitive"
        ? "person"
        : result.failure._tag;
    })
  );
  assert.deepEqual(
    TRUSTING_PROBES.map(({ why }, at) => `${why}: ${verdicts[at] ?? ""}`),
    TRUSTING_PROBES.map(({ expect, why }) => `${why}: ${expect}`)
  );
});

test("a switch trusted by its area runs; one in another area does not", async () => {
  const { live } = fakeBackend("fake");
  const { run } = withHome(live, {
    settings: {
      sensitive: { withoutAsking: ["switch"], trusted: ["fake:office"] },
    },
  });
  const inOffice = await run(
    call(callAction, {
      action: "switch.turn_on",
      target: { entities: ["fake:switch.desk_lamp"] },
    })
  );
  assert.ok(inOffice._tag === "Success", JSON.stringify(inOffice));
  const elsewhere = await run(
    call(callAction, {
      action: "switch.turn_on",
      target: { entities: ["fake:switch.plug_3"] },
    })
  );
  assert.ok(
    elsewhere._tag === "Failure" && elsewhere.failure._tag === "Sensitive"
  );
});

test("starting a vacuum by start_pause while nobody is home needs a person", async () => {
  const flat = flatOf();
  flat.nobodyHome = true;
  const { live } = fakeBackend("fake", flat);
  const { run } = withHome(live);
  const result = await run(
    call(callAction, {
      action: "vacuum.start_pause",
      target: { entities: ["fake:vacuum.upstairs"] },
    })
  );
  assert.ok(result._tag === "Failure" && result.failure._tag === "Sensitive");
});
