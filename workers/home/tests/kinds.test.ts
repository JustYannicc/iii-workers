// What a backend's facts cannot hide: a light or a fan in front of a relay, an entity reported as
// another kind than its id says, and a script stopped half way. End to end through the layer.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import { callAction } from "../src/contracts.ts";
import { withHome } from "../src/testing.ts";
import type { SettingsOverride } from "../src/testing.ts";
import { fakeBackend } from "./fake-backend.ts";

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

test("a light or a fan in front of a relay needs a person unless trusted", async () => {
  const { acted, verdicts: got } = await verdicts({}, [
    ["light.turn_on", "fake:light.opener"],
    ["light.toggle", "fake:light.porch"],
    ["light.turn_on", "fake:light.ceiling"],
  ]);
  assert.deepEqual(got, [
    "light.turn_on on fake:light.opener: Sensitive",
    "light.toggle on fake:light.porch: Sensitive",
    "light.turn_on on fake:light.ceiling: runs",
  ]);
  assert.deepEqual(acted, ["light.turn_on"]);
});

test("trust lets a wrapped light run, by entity or area, never one named for an opener", async () => {
  const byEntity = await verdicts(
    { sensitive: { trusted: ["fake:light.porch", "fake:light.opener"] } },
    [
      ["light.turn_on", "fake:light.porch"],
      ["light.turn_on", "fake:light.opener"],
    ]
  );
  assert.deepEqual(byEntity.verdicts, [
    "light.turn_on on fake:light.porch: runs",
    "light.turn_on on fake:light.opener: Sensitive",
  ]);
  const byArea = await verdicts({ sensitive: { trusted: ["fake:porch"] } }, [
    ["light.turn_on", "fake:light.porch"],
  ]);
  assert.deepEqual(byArea.verdicts, [
    "light.turn_on on fake:light.porch: runs",
  ]);
});

test("an entity reported as another kind than its id says needs a person", async () => {
  const { acted, verdicts: got } = await verdicts({}, [
    ["light.turn_on", "fake:lock.side_door"],
  ]);
  assert.deepEqual(got, ["light.turn_on on fake:lock.side_door: Sensitive"]);
  assert.deepEqual(acted, []);
});

test("stopping a script needs trust, as starting one does", async () => {
  const untrusted = await verdicts({}, [
    ["script.turn_off", "fake:script.goodnight"],
  ]);
  assert.deepEqual(untrusted.verdicts, [
    "script.turn_off on fake:script.goodnight: Sensitive",
  ]);
  assert.deepEqual(untrusted.acted, []);
  const trusted = await verdicts(
    { sensitive: { trusted: ["fake:script.goodnight"] } },
    [["script.turn_off", "fake:script.goodnight"]]
  );
  assert.deepEqual(trusted.verdicts, [
    "script.turn_off on fake:script.goodnight: runs",
  ]);
});
