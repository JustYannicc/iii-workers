// Who is home is not handed out: by default no read of home answers a person's or a tracked
// phone's state, attributes, history or picture, while a lock's state still comes out, and with
// `withheld: []` they do.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { stateSet } from "iii-effect/state";
import { test } from "vitest";

import {
  appliances,
  getDevice,
  getState,
  history,
  image,
  imageLink,
  listActions,
  listAreas,
  listAutomations,
  listBackends,
  listDevices,
  listScenes,
  listStates,
  listVacuums,
  players,
  search,
} from "../src/contracts.ts";
import { PICTURE_RECORD_PREFIX } from "../src/storage.ts";
import { HomeTestStorage, withHome } from "../src/testing.ts";
import type { HomeOptions } from "../src/testing.ts";
import { fakeBackend, flatOf } from "./fake-backend.ts";
import { failureOf, LOCK, noPresence, PERSON, TRACKER } from "./presence.ts";

/** The layer over the fake, with `withheld` set when given and the default otherwise. */
const home = (withheld?: readonly string[], flat = flatOf()) => {
  const storage = new HomeTestStorage();
  const { fake, live } = fakeBackend("fake", flat, storage);
  const options: HomeOptions = { storage };
  const layer = withHome(
    live,
    withheld === undefined ? options : { ...options, settings: { withheld } }
  );
  return { fake, ...layer };
};

const missing = { _tag: "NotFound", kind: "entity" };

test("smart-home::states::list leaves out people and tracked phones, not a lock", async () => {
  const { run } = home();
  const answers = await Promise.all(
    [
      { limit: 5000 },
      { kind: "person" },
      { kind: "device_tracker" },
      { entities: [PERSON, TRACKER, LOCK] },
      { query: "zq" },
      { area: "fake:hallway" },
      { device: "fake:dev-phone" },
    ].map(async (input) => await run(call(listStates, input)))
  );
  for (const answer of answers) {
    assert.ok(answer._tag === "Success");
    noPresence(JSON.stringify(answer));
    assert.ok(
      answer.success.states.every(
        (state) => state.entity !== "fake:person.someone"
      )
    );
  }
  const all = answers.at(0);
  const named = answers.at(3);
  assert.ok(all?._tag === "Success" && named?._tag === "Success");
  assert.ok(all.success.states.some((state) => state.entity === LOCK));
  assert.deepEqual(
    named.success.states.map((state) => [state.entity, state.state]),
    [[LOCK, "locked"]]
  );
  const open = await home([]).run(call(listStates, { kind: "person" }));
  assert.ok(open._tag === "Success");
  assert.deepEqual(
    open.success.states.map((state) => [state.entity, state.state]),
    [
      ["fake:person.someone", "home"],
      [PERSON, "zqzone"],
    ]
  );
});

test("smart-home::states::get answers a withheld entity as one that is not there", async () => {
  const { run } = home();
  const [person, tracker, nowhere, lock] = await Promise.all(
    [PERSON, TRACKER, "fake:person.nobody", LOCK].map(
      async (entity) => await run(call(getState, { entity }))
    )
  );
  assert.ok(person && tracker && nowhere && lock);
  assert.deepEqual(failureOf(person), missing);
  assert.deepEqual(failureOf(tracker), missing);
  assert.deepEqual(failureOf(nowhere), missing);
  assert.ok(lock._tag === "Success" && lock.success.state === "locked");
  const open = await home([]).run(call(getState, { entity: PERSON }));
  assert.ok(open._tag === "Success");
  assert.equal(open.success.name, "Zq Person Sentinel");
});

test("smart-home::history refuses a withheld entity as NotFound, even beside a lock", async () => {
  const { run } = home();
  const from = "2026-01-01T00:00:00.000Z";
  const [person, mixed, lock] = await Promise.all(
    [[PERSON], [LOCK, TRACKER], [LOCK]].map(
      async (entities) => await run(call(history, { entities, from }))
    )
  );
  assert.ok(person && mixed && lock);
  assert.deepEqual(failureOf(person), missing);
  assert.deepEqual(failureOf(mixed), missing);
  assert.ok(lock._tag === "Success");
  assert.deepEqual(
    lock.success.entities.map((each) => each.entity),
    [LOCK]
  );
  const open = await home([]).run(call(history, { entities: [PERSON], from }));
  assert.ok(open._tag === "Success");
  assert.deepEqual(
    open.success.entities.map((each) => each.entity),
    [PERSON]
  );
});

test("smart-home::devices::list and smart-home::devices::get list a phone without its tracker", async () => {
  const { run } = home();
  const listed = await run(call(listDevices, { query: "phone" }));
  const got = await run(call(getDevice, { device: "fake:dev-phone" }));
  assert.ok(listed._tag === "Success" && got._tag === "Success");
  noPresence(JSON.stringify(listed));
  noPresence(JSON.stringify(got));
  assert.deepEqual(
    listed.success.devices.map((device) => device.entities),
    [["fake:sensor.phone_battery"]]
  );
  assert.deepEqual(got.success.device.entities, ["fake:sensor.phone_battery"]);
  assert.deepEqual(
    got.success.states.map((state) => [state.entity, state.state]),
    [["fake:sensor.phone_battery", "80"]]
  );
  const open = home([]);
  const openListed = await open.run(call(listDevices, { query: "phone" }));
  const openGot = await open.run(call(getDevice, { device: "fake:dev-phone" }));
  assert.ok(openListed._tag === "Success" && openGot._tag === "Success");
  assert.deepEqual(openListed.success.devices[0]?.entities, [
    TRACKER,
    "fake:sensor.phone_battery",
  ]);
  assert.ok(
    openGot.success.states.some(
      (state) => state.entity === TRACKER && state.state === "zqzone"
    )
  );
});

test("areas, actions and backends carry no entity of the home", async () => {
  const { run } = home();
  const answers = await Promise.all([
    run(call(listAreas, {})),
    run(call(listActions, {})),
    run(call(listBackends, {})),
  ]);
  for (const answer of answers) {
    assert.ok(answer._tag === "Success");
    noPresence(JSON.stringify(answer));
  }
});

test("smart-home::image refuses a withheld entity as NotFound and asks no backend", async () => {
  const { fake, run } = home();
  const [person, tracker] = await Promise.all(
    [PERSON, TRACKER].map(async (entity) => await run(call(image, { entity })))
  );
  assert.ok(person && tracker);
  assert.deepEqual(failureOf(person), missing);
  assert.deepEqual(failureOf(tracker), missing);
  assert.deepEqual(fake.uploads, []);
  const camera = await run(call(image, { entity: "fake:camera.door" }));
  assert.ok(camera._tag === "Success");
  const open = await home([]).run(call(image, { entity: PERSON }));
  assert.ok(open._tag === "Success" && open.success.entity === PERSON);
});

test("smart-home::image::link opens no picture of a withheld entity, taken before it was withheld", async () => {
  const { run } = home();
  const record = async (entity: string, key: string) =>
    await run(
      call(stateSet, {
        key: `${PICTURE_RECORD_PREFIX}${key}`,
        scope: "home",
        value: { bucket: "home", entity, key, putAt: Date.now() },
      })
    );
  const personKey = "pictures/00000000-0000-4000-8000-0000000000a1";
  const cameraKey = "pictures/00000000-0000-4000-8000-0000000000a2";
  await record(PERSON, personKey);
  await record("fake:camera.door", cameraKey);
  const person = await run(call(imageLink, { key: personKey }));
  const unrecorded = await run(
    call(imageLink, { key: "pictures/00000000-0000-4000-8000-0000000000a3" })
  );
  assert.ok(person._tag === "Failure" && unrecorded._tag === "Failure");
  assert.equal(person.failure._tag, "Refused");
  assert.equal(person.failure.message, unrecorded.failure.message);
  const camera = await run(call(imageLink, { key: cameraKey }));
  assert.ok(camera._tag === "Success");
});

test("every shortcut list holds no withheld entity", async () => {
  const { run } = home();
  const answers = await Promise.all([
    run(call(listScenes, {})),
    run(call(listAutomations, {})),
    run(call(players, {})),
    run(call(listVacuums, {})),
    run(call(appliances, {})),
  ]);
  for (const answer of answers) {
    assert.ok(answer._tag === "Success");
    noPresence(JSON.stringify(answer));
  }
});

test("a shortcut takes nothing from an entity of a withheld kind", async () => {
  // Any kind can be withheld: the vacuum's map (a camera), the washer's sensors, the speakers.
  const shut = home(["camera", "sensor", "media_player"]);
  const open = home([]);
  const read = async (layer: typeof shut) => ({
    appliances: await layer.run(call(appliances, {})),
    players: await layer.run(call(players, {})),
    search: await layer.run(
      call(search, { player: "fake:media_player.speaker", query: "a song" })
    ),
    vacuums: await layer.run(call(listVacuums, {})),
  });
  const closed = await read(shut);
  const opened = await read(open);
  assert.ok(
    closed.appliances._tag === "Success" &&
      closed.players._tag === "Success" &&
      closed.vacuums._tag === "Success"
  );
  assert.deepEqual(closed.appliances.success.appliances, []);
  assert.deepEqual(closed.players.success.players, []);
  assert.deepEqual(failureOf(closed.search), missing);
  assert.equal(
    closed.vacuums.success.vacuums.find(
      (each) => each.entity === "fake:vacuum.robot"
    )?.map,
    null
  );
  assert.ok(
    opened.appliances._tag === "Success" &&
      opened.players._tag === "Success" &&
      opened.vacuums._tag === "Success" &&
      opened.search._tag === "Success"
  );
  assert.equal(opened.appliances.success.appliances.length, 1);
  assert.equal(opened.players.success.players.length, 1);
  assert.equal(
    opened.vacuums.success.vacuums.find(
      (each) => each.entity === "fake:vacuum.robot"
    )?.map,
    "fake:camera.robot_map"
  );
});

test("another entity naming a person keeps its attributes; the person stays out", async () => {
  const flat = flatOf();
  const [template] = flat.states;
  assert.ok(template !== undefined);
  flat.states.push({
    ...template,
    attributes: { entity_id: ["person.zq", "person.someone"] },
    entity: "group.family",
    kind: "group",
    name: "Family",
    state: "home",
  });
  const { run } = home(undefined, flat);
  const result = await run(
    call(listStates, { entities: ["fake:group.family", PERSON] })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.states.map((state) => [state.entity, state.attributes]),
    [["fake:group.family", { entity_id: ["person.zq", "person.someone"] }]]
  );
});
