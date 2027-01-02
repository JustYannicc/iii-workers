// The shortcuts over the layer (scenes, automations, media, vacuums, appliances) and the change
// event backends report into.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { call, defineFunction, implement } from "iii-effect";
import { test } from "vitest";

import {
  appliances,
  browse,
  callAction,
  Change,
  control,
  listAutomations,
  listBackends,
  listScenes,
  listVacuums,
  play,
  players,
  reportChanges,
  search,
} from "../src/contracts.ts";
import { withHome } from "../src/testing.ts";
import { changeOf, fakeBackend } from "./fake-backend.ts";

test("scenes list what they set, in layer ids", async () => {
  const { live } = fakeBackend("fake");
  const { run } = withHome(live);
  const result = await run(call(listScenes, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.scenes[0]?.entities, [
    "fake:light.ceiling",
    "fake:lock.front_door",
  ]);
});

test("every shortcut list takes a cursor", async () => {
  const { live } = fakeBackend("fake");
  const { run } = withHome(live);
  const lists = [
    run(call(listScenes, { limit: 1 })),
    run(call(listAutomations, { limit: 1 })),
  ] as const;
  const [scenes, automations] = await Promise.all(lists);
  assert.ok(scenes._tag === "Success" && automations._tag === "Success");
  assert.ok(scenes.success.scenes.length <= 1);
  assert.equal(automations.success.automations.length, 1);
  assert.notEqual(automations.success.next_cursor, null);
  const rest = await run(
    call(listAutomations, { cursor: automations.success.next_cursor ?? "" })
  );
  assert.ok(rest._tag === "Success");
  assert.equal(rest.success.next_cursor, null);
  assert.ok(
    !rest.success.automations.some(
      (each) => each.entity === automations.success.automations[0]?.entity
    )
  );
});

test("automations and scripts list with whether they are on", async () => {
  const { live } = fakeBackend("fake");
  const { run } = withHome(live);
  const result = await run(call(listAutomations, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.automations.map((a) => [a.entity, a.kind, a.enabled]),
    [
      ["fake:script.open_gate", "script", true],
      ["fake:automation.morning", "automation", true],
      ["fake:script.goodnight", "script", true],
    ]
  );
});

test("players say what plays where; play goes to the player's backend", async () => {
  const { fake, live } = fakeBackend("fake");
  const { run } = withHome(live, {
    settings: { sensitive: { withoutAsking: ["media_player"] } },
  });
  const list = await run(call(players, {}));
  assert.ok(list._tag === "Success");
  assert.deepEqual(
    list.success.players.map((p) => [p.entity, p.title, p.canAnnounce]),
    [["fake:media_player.speaker", "A song", true]]
  );
  // Announcing, or playing an address the caller chose, needs a person.
  const announced = await run(
    call(play, {
      announce: true,
      media: "https://example.org/clip.mp3",
      players: ["fake:media_player.speaker"],
      volume: 0.5,
    })
  );
  assert.ok(
    announced._tag === "Failure" && announced.failure._tag === "Sensitive"
  );
  // A library item plays without one.
  const played = await run(
    call(play, {
      media: "library://track/1",
      players: ["fake:media_player.speaker"],
    })
  );
  assert.ok(played._tag === "Success", JSON.stringify(played));
  assert.deepEqual(fake.acted.at(-1), {
    action: "media_player.play_media",
    data: {
      media_content_id: "library://track/1",
      media_content_type: "music",
    },
    target: { entities: ["media_player.speaker"] },
  });
});

test("search and browse go to a backend's own media functions", async () => {
  const { live } = fakeBackend("fake");
  const { run } = withHome(live);
  const found = await run(call(search, { query: "something" }));
  assert.ok(found._tag === "Success");
  assert.equal(found.success.results[0]?.id, "track:something");
  const browsed = await run(
    call(browse, { player: "fake:media_player.speaker" })
  );
  assert.ok(browsed._tag === "Success");
});

test("a vacuum lists its map from its device's other entities", async () => {
  const { live } = fakeBackend("fake");
  const { run } = withHome(live);
  const result = await run(call(listVacuums, {}));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.vacuums[0]?.map, "fake:camera.robot_map");
  assert.equal(result.success.vacuums[0]?.canCleanAreas, true);
});

test("an appliance's programme and minutes left come from its sensors' keys", async () => {
  const { live } = fakeBackend("fake");
  const { run } = withHome(live);
  const result = await run(call(appliances, {}));
  assert.ok(result._tag === "Success");
  const [washer] = result.success.appliances;
  assert.equal(washer?.name, "Washer");
  assert.equal(washer?.program, "Cottons");
  assert.equal(washer?.remainingMinutes, 42);
});

test("an action with no target needs a backend when there are several", async () => {
  const one = fakeBackend("one");
  const two = fakeBackend("two");
  const { run } = withHome([...one.live, ...two.live]);
  const vague = await run(call(callAction, { action: "light.turn_on" }));
  assert.ok(vague._tag === "Failure" && vague.failure._tag === "Refused");
  const named = await run(
    call(callAction, {
      action: "weather.get_forecasts",
      backend: "two",
      response: true,
    })
  );
  assert.ok(named._tag === "Success");
  assert.deepEqual(named.success.response, { forecast: [] });
});

/** A backend's own function that reports, so the report comes from inside its invocation. */
const relay = defineFunction({
  description: "Reports changes as a backend does.",
  error: Schema.Unknown,
  id: "fake::home::relay",
  input: Schema.Struct({ changes: Schema.Array(Change) }),
  output: Schema.Struct({ raised: Schema.Int }),
});
const relayLive = implement(relay, ({ changes }) =>
  call(reportChanges, { changes })
);

test("reported changes are raised under the calling backend's ids; noise is not", async () => {
  const { live } = fakeBackend("fake");
  // The engine names the calling worker; here the test worker is named as the backend.
  const { raised, run } = withHome([...live, relayLive], {
    workerName: "fake",
  });
  const result = await run(
    call(relay, {
      changes: [
        changeOf("sensor.washer_status", "running", "finished"),
        changeOf("sun.sun", "above_horizon", "below_horizon"),
        changeOf("sensor.power", "10", "10", true),
        changeOf("light.ceiling", "on", "on", true),
      ],
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.raised, 2);
  assert.equal(new Set(raised.map((change) => change.event_id)).size, 2);
  assert.deepEqual(
    raised.map((c) => [c.entity, c.previous, c.state]),
    [
      ["fake:sensor.washer_status", "running", "finished"],
      ["fake:light.ceiling", "on", "on"],
    ]
  );
});

test("a raise that fails is lost, and the wide event says how many and why", async () => {
  const { live } = fakeBackend("fake");
  const { events, raised, run } = withHome([...live, relayLive], {
    failRaises: 1,
    workerName: "fake",
  });
  const result = await run(
    call(relay, {
      changes: [
        changeOf("sensor.washer_status", "running", "finished"),
        changeOf("light.ceiling", "on", "off"),
      ],
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.raised, 1);
  assert.equal(raised.length, 1);
  const logged = JSON.stringify(events);
  assert.match(logged, /"notRaised":1/u);
  assert.match(logged, /"notRaisedCodes":\["TIMEOUT"\]/u);
});

const stranger = defineFunction({
  description: "Reports changes from a worker that serves no backend.",
  error: Schema.Unknown,
  id: "stranger::relay",
  input: Schema.Struct({ changes: Schema.Array(Change) }),
  output: Schema.Struct({ raised: Schema.Int }),
});
const strangerLive = implement(stranger, ({ changes }) =>
  call(reportChanges, { changes })
);

test("a report from a worker that serves no backend is refused and raises nothing", async () => {
  const { live } = fakeBackend("fake");
  const { raised, run } = withHome([...live, strangerLive], {
    workerName: "stranger",
  });
  const result = await run(
    call(stranger, {
      changes: [changeOf("lock.door", "locked", "unlocked")],
    })
  );
  assert.ok(result._tag === "Failure");
  assert.match(JSON.stringify(result.failure), /refused the call/u);
  assert.deepEqual(raised, []);
});

test("a worker serving the contract that HOME_BACKENDS does not name is no backend", async () => {
  const { fake, live } = fakeBackend("fake");
  const { raised, run } = withHome([...live, relayLive], {
    backends: [],
    workerName: "fake",
  });
  const reported = await run(
    call(relay, { changes: [changeOf("lock.door", "locked", "unlocked")] })
  );
  assert.ok(reported._tag === "Failure");
  assert.deepEqual(raised, []);
  const listed = await run(call(listBackends, {}));
  assert.ok(listed._tag === "Success");
  assert.deepEqual(
    listed.success.backends.map(({ backend, reason, usable }) => [
      backend,
      usable,
      reason,
    ]),
    [
      [
        "fake",
        false,
        "serves the backend contract, but HOME_BACKENDS does not name it",
      ],
    ]
  );
  // Never asked, never acted on.
  const acted = await run(
    call(callAction, {
      action: "light.turn_on",
      target: { entities: ["fake:light.ceiling"] },
    })
  );
  assert.ok(acted._tag === "Failure");
  assert.deepEqual(fake.acted, []);
});

test("a report from no worker at all is refused: a backend is who calls", async () => {
  const { live } = fakeBackend("fake");
  const { run } = withHome(live);
  const result = await run(
    call(reportChanges, {
      changes: [changeOf("lock.door", "locked", "unlocked")],
    })
  );
  assert.ok(result._tag === "Failure" && result.failure._tag === "Refused");
});

test("a group joins in the backend's own ids, and only on one backend", async () => {
  const { fake, live } = fakeBackend("fake");
  const { run } = withHome(live, {
    settings: { sensitive: { withoutAsking: ["media_player"] } },
  });
  const joined = await run(
    call(control, {
      command: "join",
      players: ["fake:media_player.speaker"],
      value: ["fake:media_player.kitchen"],
    })
  );
  assert.ok(joined._tag === "Success");
  assert.deepEqual(fake.acted.at(-1)?.data, {
    group_members: ["media_player.kitchen"],
  });
  const mixed = await run(
    call(control, {
      command: "join",
      players: ["fake:media_player.speaker"],
      value: ["other:media_player.kitchen"],
    })
  );
  assert.ok(mixed._tag === "Failure" && mixed.failure._tag === "Refused");
});

test("a report without observers raises nothing", async () => {
  const { live } = fakeBackend("fake");
  const { raised, run } = withHome([...live, relayLive], {
    observed: false,
    workerName: "fake",
  });
  const result = await run(
    call(relay, {
      changes: [changeOf("light.ceiling", "on", "off")],
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.raised, 0);
  assert.deepEqual(raised, []);
});
