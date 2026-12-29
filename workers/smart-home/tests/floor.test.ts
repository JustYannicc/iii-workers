// The floor in code: any worker can call configuration::set, so no setting may lower what needs
// a person. These widen the sensitive setting as far as its schema lets them and hold that the
// floor still stands, end to end through the layer.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import { callAction } from "../src/contracts.ts";
import { withHome } from "../src/testing.ts";
import type { SettingsOverride } from "../src/testing.ts";
import { fakeBackend } from "./fake-backend.ts";

const ALL = { action: "*", data: {} };

const verdicts = async (
  settings: SettingsOverride,
  calls: readonly (readonly [string, string])[]
) => {
  const { fake, live } = fakeBackend("fake");
  const { run } = withHome(live, {
    settings: {
      ...settings,
      sensitive: {
        withoutAsking: calls.map(([, id]) => id),
        ...settings.sensitive,
      },
    },
  });
  const results = await Promise.all(
    calls.map(
      async ([action, entity]) =>
        await run(call(callAction, { action, target: { entities: [entity] } }))
    )
  );
  return {
    acted: fake.acted.map(({ action }) => action),
    verdicts: results.map((result, at) => {
      const [action, entity] = calls[at] ?? ["", ""];
      const verdict = result._tag === "Success" ? "runs" : result.failure._tag;
      return `${action} on ${entity}: ${verdict}`;
    }),
  };
};

test("a setting that makes locks everyday and lists no action leaves a lock to a person", async () => {
  const { acted, verdicts: got } = await verdicts(
    {
      sensitive: {
        actions: [],
        everyday: [{ action: "lock.*", data: {} }, ALL],
      },
    },
    [
      ["lock.unlock", "fake:lock.front_door"],
      ["lock.open", "fake:lock.front_door"],
      ["notify.send_message", "fake:light.ceiling"],
      ["tts.speak", "fake:tts.cloud"],
      ["lawn_mower.start_mowing", "fake:lawn_mower.lawn"],
      ["climate.turn_off", "fake:climate.living"],
      ["homeassistant.restart", "fake:light.ceiling"],
    ]
  );
  assert.deepEqual(got, [
    "lock.unlock on fake:lock.front_door: Sensitive",
    "lock.open on fake:lock.front_door: Sensitive",
    "notify.send_message on fake:light.ceiling: Sensitive",
    "tts.speak on fake:tts.cloud: Sensitive",
    "lawn_mower.start_mowing on fake:lawn_mower.lawn: Sensitive",
    "climate.turn_off on fake:climate.living: Sensitive",
    "homeassistant.restart on fake:light.ceiling: Sensitive",
  ]);
  assert.deepEqual(acted, []);
});

test("emptied entity and device-class lists leave the floor's entities to a person", async () => {
  const { acted, verdicts: got } = await verdicts(
    {
      sensitive: {
        deviceClasses: [],
        entities: [],
        everyday: [ALL],
        trusted: ["*"],
      },
    },
    [
      ["cover.open_cover", "fake:cover.garage"],
      ["switch.turn_off", "fake:switch.plug_3"],
      ["switch.turn_on", "fake:switch.plug_a"],
      ["switch.turn_on", "fake:switch.relay_7"],
      // What the floor leaves alone still runs, so the setting above did apply.
      ["light.turn_on", "fake:light.ceiling"],
    ]
  );
  assert.deepEqual(got, [
    "cover.open_cover on fake:cover.garage: Sensitive",
    "switch.turn_off on fake:switch.plug_3: Sensitive",
    "switch.turn_on on fake:switch.plug_a: Sensitive",
    "switch.turn_on on fake:switch.relay_7: Sensitive",
    "light.turn_on on fake:light.ceiling: runs",
  ]);
  assert.deepEqual(acted, ["light.turn_on"]);
});

test("trusting everything trusts nothing the floor guards", async () => {
  const { acted, verdicts: got } = await verdicts(
    { sensitive: { trusted: ["*"] } },
    [
      ["lock.unlock", "fake:lock.front_door"],
      ["script.turn_on", "fake:script.open_gate"],
      ["script.unlock_front_door", "fake:script.goodnight"],
      ["switch.turn_on", "fake:switch.plug_b"],
      // A plain trusted script and a plain trusted switch run.
      ["script.turn_on", "fake:script.goodnight"],
      ["switch.turn_on", "fake:switch.desk_lamp"],
    ]
  );
  assert.deepEqual(got, [
    "lock.unlock on fake:lock.front_door: Sensitive",
    "script.turn_on on fake:script.open_gate: Sensitive",
    "script.unlock_front_door on fake:script.goodnight: Sensitive",
    "switch.turn_on on fake:switch.plug_b: Sensitive",
    "script.turn_on on fake:script.goodnight: runs",
    "switch.turn_on on fake:switch.desk_lamp: runs",
  ]);
  assert.deepEqual(acted, ["script.turn_on", "switch.turn_on"]);
});
