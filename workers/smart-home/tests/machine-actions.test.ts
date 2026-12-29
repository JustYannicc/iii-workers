// Actions on the machine behind the home: restoring never runs as an action, and the question for
// the others says what comes of a yes.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { call } from "iii-effect";
import { shownInFull } from "person-approval";
import { GateStandIn } from "person-approval/testing";
import { test } from "vitest";

import { askAction, callAction, callSensitive } from "../src/contracts.ts";
import { offerCall } from "../src/quotes.ts";
import { settings } from "../src/settings.ts";
import { withHome } from "../src/testing.ts";
import { fakeBackend } from "./fake-backend.ts";

const BACKEND = "home-assistant";
const SESSION = "session-1";

test("restoring a backup is refused by ask and call, with the function to use instead", async () => {
  const { fake, live } = fakeBackend(BACKEND);
  const { run } = withHome(live);
  // With a password too: the refusal is about restoring, not about the code.
  const inputs = [
    { action: "hassio.restore_full", data: { slug: "a1b2c3d4" } },
    {
      action: "hassio.restore_partial",
      data: { homeassistant: true, password: "pw", slug: "a1b2c3d4" },
    },
  ];
  const results = await Promise.all(
    inputs.flatMap((input) => [
      run(call(askAction, input)),
      run(call(callAction, input)),
    ])
  );
  assert.equal(results.length, 4);
  for (const result of results) {
    assert.ok(result._tag === "Failure" && result.failure._tag === "Refused");
    assert.match(result.failure.reason, /smart-home::backups::restore/u);
    // An agent cannot call that function, so the reason itself says where a person does it.
    assert.match(result.failure.reason, /Settings → System → Backups/u);
  }
  assert.deepEqual(fake.acted, []);
  assert.deepEqual(fake.reached, []);
});

test("a restore quoted earlier does not run, even on a person's allow", async () => {
  const gate = new GateStandIn();
  const { fake, live } = fakeBackend(BACKEND);
  const { run } = withHome([...live, gate.consume], {
    caller: { worker: "harness" },
  });
  const words = "hassio.restore_full";
  const offered = await run(
    offerCall(callSensitive, { action: "hassio.restore_full" }, words, []).pipe(
      Effect.provide(settings.of(Schema.decodeUnknownSync(settings.schema)({})))
    )
  );
  assert.ok(offered._tag === "Success");
  const input = { quote: offered.success.quote, words };
  gate.allow(callSensitive, input, SESSION);
  const ran = await run(
    call(callSensitive, input, { metadata: { __harness_session: SESSION } })
  );
  assert.ok(ran._tag === "Failure" && ran.failure._tag === "Refused");
  assert.match(ran.failure.reason, /smart-home::backups::restore/u);
  assert.deepEqual(fake.acted, []);
});

const addon = { addon: "a0d7b954_tailscale" };
const app = { app: "a0d7b954_tailscale" };

const outcomes: readonly (readonly [
  string,
  Readonly<Record<string, boolean | number | string>>,
  RegExp,
])[] = [
  ["hassio.host_shutdown", {}, /powers off until someone turns it on by hand/u],
  ["hassio.host_reboot", {}, /someone has to go to it/u],
  ["homeassistant.stop", {}, /until someone starts it by hand/u],
  ["homeassistant.restart", {}, /Until it is back: no automations/u],
  [
    "homeassistant.restart",
    { safe_mode: true },
    /custom integrations stay off/u,
  ],
  ["hassio.addon_stop", addon, /iii is locked out/u],
  ["hassio.app_stop", app, /iii is locked out/u],
  ["hassio.addon_restart", addon, /stops until it is back/u],
  ["hassio.app_restart", app, /stops until it is back/u],
  ["hassio.addon_stdin", { ...addon, input: "up" }, /may run it/u],
  ["hassio.app_stdin", { ...app, input: "up" }, /may run it/u],
  ["update.install", {}, /may be no way back/u],
  ["cloud.remote_disconnect", {}, /iii is locked out/u],
  ["recorder.disable", {}, /missing from the history/u],
  ["recorder.purge", { keep_days: 7 }, /older than keep_days is deleted/u],
  ["recorder.purge", { keep_days: 0 }, /all of it at 0/u],
  ["recorder.purge_entities", { keep_days: 0 }, /deleted for good/u],
];

test("the question for an action on the machine says what comes of it, and fits the card", async () => {
  const { fake, live } = fakeBackend(BACKEND);
  const { run } = withHome(live);
  const asked = await Promise.all(
    outcomes.map(
      async ([action, data]) =>
        await run(call(askAction, { action, backend: BACKEND, data }))
    )
  );
  for (const [index, [action, data, outcome]] of outcomes.entries()) {
    const result = asked[index];
    assert.ok(result?._tag === "Success", action);
    const { matched, words } = result.success;
    assert.ok(matched.includes(action), action);
    assert.match(words, outcome);
    // The binding part stays: the action and every argument.
    assert.ok(words.includes(`${action} (backend ${BACKEND})`), words);
    for (const [key, value] of Object.entries(data)) {
      assert.ok(words.includes(`${key} ${JSON.stringify(value)}`), words);
    }
    assert.ok(shownInFull(words), `${words.length}: ${words}`);
  }
  assert.deepEqual(fake.acted, []);
});

test("updating Home Assistant itself, with a backup and a version, fits the card", async () => {
  const { live } = fakeBackend(BACKEND);
  const { run } = withHome(live);
  const entity = `${BACKEND}:update.home_assistant_core_update`;
  const asked = await run(
    call(askAction, {
      action: "update.install",
      data: { backup: true, version: "2026.12.4" },
      target: { entities: [entity] },
    })
  );
  assert.ok(asked._tag === "Success");
  const { words } = asked.success;
  assert.match(words, /may be no way back/u);
  assert.ok(words.includes(entity), words);
  assert.match(words, /backup true, version "2026\.12\.4"/u);
  assert.ok(shownInFull(words), `${words.length}: ${words}`);
});
