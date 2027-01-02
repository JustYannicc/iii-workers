// The layer over its backends: found by id, used only on its contract, ids namespaced, lists
// read to the end and paged, a problem for each backend that could not answer.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import { fire } from "iii-effect-adapters/testing/schedule";
import { stateGet } from "iii-effect/state";
import { test } from "vitest";

import {
  appliances,
  callAction,
  getDevice,
  getState,
  history,
  image,
  imageLink,
  listActions,
  listAreas,
  listBackends,
  listDevices,
  listStates,
  listAutomations,
  listScenes,
  listVacuums,
  players,
} from "../src/contracts.ts";
import { picturesSweep } from "../src/handlers/pictures-sweep.ts";
import { PICTURE_RECORD_PREFIX } from "../src/storage.ts";
import { HomeTestStorage, withHome } from "../src/testing.ts";
import { fakeBackend, flatOf } from "./fake-backend.ts";

const PictureRecord = Schema.Struct({
  bucket: Schema.String,
  entity: Schema.String,
  key: Schema.String,
  putAt: Schema.Int,
});

test("a backend is found by its function ids and its ids carry its name", async () => {
  const { live } = fakeBackend("fake");
  const { run } = withHome(live);
  const result = await run(call(listStates, { kind: "light" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.states.map((s) => [s.entity, s.area]),
    [
      ["fake:light.ceiling", "fake:living_room"],
      ["fake:light.desk", "fake:office"],
      ["fake:light.opener", null],
      ["fake:light.porch", "fake:porch"],
    ]
  );
  assert.deepEqual(result.success.problems, []);
});

test("every page of a backend is read before the layer filters and pages", async () => {
  const { live } = fakeBackend("fake");
  // Every state, those of withheld kinds included.
  const { run } = withHome(live, { settings: { withheld: [] } });
  // The fake answers five states a page; the layer still sees all of them.
  const first = await run(call(listStates, { limit: 10 }));
  assert.ok(first._tag === "Success");
  assert.equal(first.success.states.length, 10);
  assert.equal(first.success.next_cursor, "10");
  const rest = await run(call(listStates, { cursor: "10", limit: 100 }));
  assert.ok(rest._tag === "Success");
  assert.equal(rest.success.next_cursor, null);
  assert.equal(
    first.success.states.length + rest.success.states.length,
    flatOf().states.length
  );
});

test("a backend holding more than readLimit is a problem, not a read without bound", async () => {
  const flat = flatOf();
  const [template] = flat.states;
  assert.ok(template !== undefined);
  for (let n = 0; n < 120; n += 1) {
    flat.states.push({
      ...template,
      entity: `sensor.many_${n}`,
      kind: "sensor",
    });
  }
  const { live } = fakeBackend("fake", flat);
  const { run } = withHome(live, { settings: { readLimit: 100 } });
  const result = await run(call(listStates, { limit: 10 }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.states, []);
  assert.deepEqual(
    result.success.problems.map((p) => p.backend),
    ["fake"]
  );
  assert.match(result.success.problems[0]?.reason ?? "", /readLimit/u);
});

test("areas from two backends come a page at a time, floors on every page", async () => {
  const one = fakeBackend("one");
  const two = fakeBackend("two");
  const { run } = withHome([...one.live, ...two.live]);
  const whole = await run(call(listAreas, {}));
  assert.ok(whole._tag === "Success");
  assert.equal(whole.success.next_cursor, null);
  const pageFrom = async (
    cursor: string | undefined,
    seen: readonly string[]
  ): Promise<readonly string[]> => {
    const page = await run(
      call(
        listAreas,
        cursor === undefined ? { limit: 1 } : { cursor, limit: 1 }
      )
    );
    assert.ok(page._tag === "Success");
    assert.ok(page.success.areas.length <= 1);
    assert.deepEqual(page.success.floors, whole.success.floors);
    const now = [...seen, ...page.success.areas.map((area) => area.id)];
    return page.success.next_cursor === null || now.length > 20
      ? now
      : await pageFrom(page.success.next_cursor, now);
  };
  const seen = await pageFrom(undefined, []);
  assert.deepEqual(
    seen,
    whole.success.areas.map((area) => area.id)
  );
  assert.ok(seen.some((id) => id.startsWith("one:")));
  assert.ok(seen.some((id) => id.startsWith("two:")));
});

test("two backends side by side; one down is a problem, not a failure", async () => {
  const one = fakeBackend("one");
  const downFlat = flatOf();
  downFlat.connected = false;
  const two = fakeBackend("two", downFlat);
  const { run } = withHome([...one.live, ...two.live]);
  const result = await run(call(listAreas, {}));
  assert.ok(result._tag === "Success");
  assert.ok(result.success.areas.every((area) => area.id.startsWith("one:")));
  assert.deepEqual(
    result.success.problems.map((p) => p.backend),
    ["two"]
  );
  const backends = await run(call(listBackends, {}));
  assert.ok(backends._tag === "Success");
  assert.deepEqual(
    backends.success.backends.map((b) => [b.backend, b.usable]),
    [
      ["one", true],
      ["two", false],
    ]
  );
});

test("a backend on another contract is listed and not used", async () => {
  const oldFlat = flatOf();
  oldFlat.contract = 0;
  const { live } = fakeBackend("old", oldFlat);
  const { run } = withHome(live);
  const backends = await run(call(listBackends, {}));
  assert.ok(backends._tag === "Success");
  assert.equal(backends.success.backends[0]?.usable, false);
  assert.match(String(backends.success.backends[0]?.reason), /contract 0/u);
  const state = await run(call(getState, { entity: "old:light.ceiling" }));
  assert.ok(state._tag === "Failure" && state.failure._tag === "NotFound");
});

test("one entity, one device, an unknown one", async () => {
  const { live } = fakeBackend("fake");
  const { run } = withHome(live);
  const state = await run(
    call(getState, { entity: "fake:sensor.washer_remaining" })
  );
  assert.ok(state._tag === "Success");
  assert.equal(state.success.unit, "min");
  const device = await run(call(getDevice, { device: "fake:dev-robot" }));
  assert.ok(device._tag === "Success");
  assert.deepEqual(device.success.states.map((s) => s.entity).toSorted(), [
    "fake:camera.robot_map",
    "fake:vacuum.robot",
  ]);
  const missing = await run(call(getState, { entity: "fake:light.nowhere" }));
  assert.ok(missing._tag === "Failure" && missing.failure._tag === "NotFound");
});

test("devices filter by area and words, and page", async () => {
  const { live } = fakeBackend("fake");
  const { run } = withHome(live);
  const kitchen = await run(call(listDevices, { area: "fake:kitchen" }));
  assert.ok(kitchen._tag === "Success");
  assert.deepEqual(
    kitchen.success.devices.map((d) => d.id),
    ["fake:dev-oven"]
  );
  const page = await run(call(listDevices, { limit: 2 }));
  assert.ok(page._tag === "Success");
  assert.equal(page.success.next_cursor, "2");
});

test("actions list whether they always need a person", async () => {
  const { live } = fakeBackend("fake");
  const { run } = withHome(live);
  const result = await run(call(listActions, {}));
  assert.ok(result._tag === "Success");
  const byName = new Map(
    result.success.actions.map((a) => [a.action, a.sensitive])
  );
  assert.equal(byName.get("light.turn_on"), true);
  assert.equal(byName.get("lock.unlock"), true);
});

test("history pages through each backend's own pages", async () => {
  const { live } = fakeBackend("fake");
  const { run } = withHome(live);
  const first = await run(
    call(history, { entities: ["fake:light.ceiling", "fake:light.desk"] })
  );
  assert.ok(first._tag === "Success");
  assert.deepEqual(
    first.success.entities.map((e) => e.entity),
    ["fake:light.ceiling"]
  );
  assert.equal(first.success.next_cursor, "0|1");
  const second = await run(
    call(history, {
      cursor: "0|1",
      entities: ["fake:light.ceiling", "fake:light.desk"],
    })
  );
  assert.ok(second._tag === "Success");
  assert.deepEqual(
    second.success.entities.map((e) => e.entity),
    ["fake:light.desk"]
  );
  assert.equal(second.success.next_cursor, null);
});

const keyFromUpload = (uploads: readonly string[]) => {
  const upload = uploads.at(-1);
  assert.ok(upload !== undefined);
  return new URL(upload).pathname.split("/").slice(2).join("/");
};

test("pictures use the machine bucket, get random keys and are recorded", async () => {
  const storage = new HomeTestStorage();
  const { fake, live } = fakeBackend("fake", flatOf(), storage);
  const { run } = withHome(live, {
    settings: {
      pictures: { maxBytes: 4, minutes: 5 },
    },
    picturesBucket: "pictures-test",
    storage,
  });
  const first = await run(call(image, { entity: "fake:camera.door" }));
  const second = await run(call(image, { entity: "fake:camera.door" }));
  assert.ok(first._tag === "Success");
  assert.ok(second._tag === "Success");
  assert.match(first.success.key, /^pictures\/[0-9a-f-]{36}$/u);
  assert.notEqual(first.success.key, second.success.key);
  assert.equal(first.success.key.includes("camera.door"), false);
  assert.deepEqual(first.success, {
    bucket: "pictures-test",
    entity: "fake:camera.door",
    key: first.success.key,
    mimeType: "image/png",
    size: 4,
  });
  assert.deepEqual(second.success, {
    bucket: "pictures-test",
    entity: "fake:camera.door",
    key: second.success.key,
    mimeType: "image/png",
    size: 4,
  });
  assert.equal(storage.get("pictures-test", first.success.key)?.size, 4);
  assert.equal(storage.get("pictures-test", second.success.key)?.size, 4);
  const recorded = await run(
    call(stateGet, {
      key: `${PICTURE_RECORD_PREFIX}${first.success.key}`,
      scope: "home",
    })
  );
  assert.ok(recorded._tag === "Success");
  const record = Schema.decodeUnknownSync(PictureRecord)(recorded.success);
  assert.deepEqual(record, {
    bucket: "pictures-test",
    entity: "fake:camera.door",
    key: first.success.key,
    putAt: record.putAt,
  });
  assert.ok(Number.isSafeInteger(record.putAt));
  assert.deepEqual(fake.uploads, [
    `https://storage.example.com/pictures-test/${first.success.key}?method=PUT&type=image/png`,
    `https://storage.example.com/pictures-test/${second.success.key}?method=PUT&type=image/png`,
  ]);
});

test("a picture with a non-image content type is refused and deleted", async () => {
  const storage = new HomeTestStorage();
  const { fake, live } = fakeBackend("fake", flatOf(), storage);
  fake.imageContentType = "text/plain";
  const { run } = withHome(live, { storage });
  const result = await run(call(image, { entity: "fake:camera.door" }));
  assert.ok(result._tag === "Failure" && result.failure._tag === "Refused");
  const key = keyFromUpload(fake.uploads);
  assert.equal(storage.get("home", key), undefined);
  const record = await run(
    call(stateGet, {
      key: `${PICTURE_RECORD_PREFIX}${key}`,
      scope: "home",
    })
  );
  assert.ok(record._tag === "Success");
  assert.equal(record.success, null);
  assert.equal(result.failure.message.includes("camera.door"), false);
  assert.equal(result.failure.message.includes(key), false);
});

test("a stored size that differs from the backend answer is refused and deleted", async () => {
  const storage = new HomeTestStorage();
  const { fake, live } = fakeBackend("fake", flatOf(), storage);
  fake.imageReportedSize = 3;
  const { run } = withHome(live, { storage });
  const result = await run(call(image, { entity: "fake:camera.door" }));
  assert.ok(result._tag === "Failure" && result.failure._tag === "Refused");
  const key = keyFromUpload(fake.uploads);
  assert.equal(storage.get("home", key), undefined);
  const record = await run(
    call(stateGet, {
      key: `${PICTURE_RECORD_PREFIX}${key}`,
      scope: "home",
    })
  );
  assert.ok(record._tag === "Success");
  assert.equal(record.success, null);
  assert.equal(result.failure.message.includes("camera.door"), false);
  assert.equal(result.failure.message.includes(key), false);
});

test("a picture above pictures.maxBytes is refused and deleted", async () => {
  const storage = new HomeTestStorage();
  const { fake, live } = fakeBackend("fake", flatOf(), storage);
  const { run } = withHome(live, {
    settings: {
      pictures: { maxBytes: 3, minutes: 5 },
    },
    picturesBucket: "pictures-test",
    storage,
  });
  const result = await run(call(image, { entity: "fake:camera.door" }));
  assert.ok(result._tag === "Failure" && result.failure._tag === "Refused");
  const key = keyFromUpload(fake.uploads);
  assert.equal(storage.get("pictures-test", key), undefined);
  const record = await run(
    call(stateGet, {
      key: `${PICTURE_RECORD_PREFIX}${key}`,
      scope: "home",
    })
  );
  assert.ok(record._tag === "Success");
  assert.equal(record.success, null);
  assert.equal(result.failure.message.includes(key), false);
});

test("the scheduled sweep deletes only recorded pictures past pictures.minutes", async () => {
  const storage = new HomeTestStorage();
  const outsider = "pictures/00000000-0000-4000-8000-000000000001";
  storage.put("pictures-test", outsider, {
    body: new Uint8Array([1]),
    content_type: "image/png",
  });
  const { fake, live } = fakeBackend("fake", flatOf(), storage);
  const { run, runWithTestClock } = withHome(live, {
    settings: {
      pictures: { maxBytes: 4, minutes: 5 },
    },
    picturesBucket: "pictures-test",
    storage,
  });
  const result = await runWithTestClock(
    Effect.gen(function* sweepAtDifferentAges() {
      const old = yield* call(image, { entity: "fake:camera.door" });
      yield* TestClock.adjust("4 minutes");
      const fresh = yield* call(image, { entity: "fake:camera.door" });
      yield* TestClock.adjust("2 minutes");
      const sweep = yield* fire(picturesSweep);
      return { fresh, old, sweep };
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.sweep.ran, true);
  assert.equal(storage.get("pictures-test", result.success.old.key), undefined);
  assert.notEqual(
    storage.get("pictures-test", result.success.fresh.key),
    undefined
  );
  assert.notEqual(storage.get("pictures-test", outsider), undefined);
  const expiredRecord = await run(
    call(stateGet, {
      key: `${PICTURE_RECORD_PREFIX}${result.success.old.key}`,
      scope: "home",
    })
  );
  assert.ok(expiredRecord._tag === "Success");
  assert.equal(expiredRecord.success, null);
  const freshRecord = await run(
    call(stateGet, {
      key: `${PICTURE_RECORD_PREFIX}${result.success.fresh.key}`,
      scope: "home",
    })
  );
  assert.ok(freshRecord._tag === "Success");
  assert.notEqual(freshRecord.success, null);
  assert.deepEqual(fake.uploads, [
    `https://storage.example.com/pictures-test/${result.success.old.key}?method=PUT&type=image/png`,
    `https://storage.example.com/pictures-test/${result.success.fresh.key}?method=PUT&type=image/png`,
  ]);
});

test("smart-home::image::link signs a GET for a recorded picture in the machine bucket", async () => {
  const storage = new HomeTestStorage();
  const { live } = fakeBackend("fake", flatOf(), storage);
  const { run } = withHome(live, {
    settings: {
      pictures: { maxBytes: 4, minutes: 5 },
    },
    picturesBucket: "pictures-test",
    storage,
  });
  const picture = await run(call(image, { entity: "fake:camera.door" }));
  assert.ok(picture._tag === "Success");
  const result = await run(call(imageLink, { key: picture.success.key }));
  assert.ok(result._tag === "Success");
  assert.equal(
    result.success.url,
    `https://storage.example.com/pictures-test/${picture.success.key}?method=GET`
  );
  assert.ok(Date.parse(result.success.expires) > Date.now());
  assert.ok(Date.parse(result.success.expires) <= Date.now() + 5 * 60_000);
});

test("smart-home::image::link refuses an unrecorded key without echoing it", async () => {
  const key = "pictures/00000000-0000-4000-8000-000000000001";
  const storage = new HomeTestStorage();
  storage.put("home", key, {
    body: new Uint8Array([1]),
    content_type: "image/png",
  });
  const { live } = fakeBackend("fake", flatOf(), storage);
  const { run } = withHome(live, { storage });
  const result = await run(call(imageLink, { key }));
  assert.ok(result._tag === "Failure" && result.failure._tag === "Refused");
  assert.equal(result.failure.message.includes(key), false);
  assert.notEqual(storage.get("home", key), undefined);
});

test("with no backend, reads are empty and say nothing is there", async () => {
  const { run } = withHome([]);
  const result = await run(call(listStates, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.states, []);
  const backends = await run(call(listBackends, {}));
  assert.ok(backends._tag === "Success");
  assert.deepEqual(backends.success.backends, []);
});

test("what a backend does not find comes back under the layer's id", async () => {
  const { live } = fakeBackend("fake");
  const { run } = withHome(live);
  const noColon = await run(call(getState, { entity: "fake:light.nowhere" }));
  assert.ok(noColon._tag === "Failure" && noColon.failure._tag === "NotFound");
  assert.ok("id" in noColon.failure);
  assert.equal(noColon.failure.id, "fake:light.nowhere");
});

test("a wide event says how many of each kind a call names, never an id", async () => {
  const { live } = fakeBackend("fake");
  const { events, run } = withHome(live, {
    settings: { sensitive: { withoutAsking: ["light"] } },
  });
  await run(
    call(callAction, {
      action: "light.turn_on",
      target: { entities: ["fake:light.ceiling", "fake:light.desk"] },
    })
  );
  await run(call(getState, { entity: "fake:light.ceiling" }));
  await run(call(listStates, { area: "fake:living_room" }));
  const logged = JSON.stringify(events);
  for (const id of ["ceiling", "desk", "living_room"]) {
    assert.ok(!logged.includes(id), id);
  }
  assert.ok(logged.includes("light: 2"));
});

test("a failure's wide event names kinds only: no id, no data, whatever failed", async () => {
  const { live } = fakeBackend("fake");
  const { events, run } = withHome(live, {
    settings: { sensitive: { withoutAsking: ["fan"] } },
  });
  const outcomes = await Promise.all([
    // Sensitive, with a value in its data and ids in its target.
    run(
      call(callAction, {
        action: "climate.set_temperature",
        data: { temperature: "secret-4711" },
        target: { entities: ["fake:climate.living", "fake:lock.front_door"] },
      })
    ),
    // NotFound.
    run(call(getState, { entity: "fake:light.nowhere" })),
    // NotFound from the backend: an action it does not have.
    run(
      call(callAction, {
        action: "nope.nothing",
        target: { entities: ["fake:light.desk"] },
      })
    ),
    // Refused, BackendFailed and Unavailable from the backend, each with a value in its reason.
    ...["refusing", "failing", "down"].map(
      async (light) =>
        await run(
          call(callAction, {
            action: "fan.turn_on",
            target: { entities: [`fake:fan.${light}`] },
          })
        )
    ),
  ]);
  assert.deepEqual(
    outcomes.map((outcome) =>
      outcome._tag === "Failure" ? outcome.failure._tag : "Success"
    ),
    [
      "Sensitive",
      "NotFound",
      "Sensitive",
      "Refused",
      "BackendFailed",
      "Unavailable",
    ]
  );
  assert.ok(outcomes.every((outcome) => outcome._tag === "Failure"));
  // The caller still gets the detail.
  const [sensitive] = outcomes;
  assert.ok(
    sensitive?._tag === "Failure" &&
      sensitive.failure._tag === "Sensitive" &&
      sensitive.failure.matched.length > 0
  );
  const logged = JSON.stringify(events);
  for (const leak of [
    "secret-4711",
    "refusing",
    "failing",
    "fan.down",
    "climate.living",
    "front_door",
    "nowhere",
    "light.desk",
  ]) {
    assert.ok(!logged.includes(leak), leak);
  }
});

test("an offline home leaves problems on every list and cannot rule out a lamp", async () => {
  const down = flatOf();
  down.connected = false;
  const { run } = withHome([
    ...fakeBackend("up").live,
    ...fakeBackend("away", down).live,
  ]);
  const state = await run(call(getState, { entity: "away:light.ceiling" }));
  assert.ok(state._tag === "Failure" && state.failure._tag === "Unavailable");
  const results = await run(
    Effect.all([
      call(listVacuums, {}),
      call(appliances, {}),
      call(players, {}),
      call(listScenes, {}),
      call(listAutomations, {}),
    ])
  );
  assert.ok(results._tag === "Success");
  assert.ok(results.success[0].vacuums.length > 0);
  for (const page of results.success) {
    assert.deepEqual(
      page.problems.map((problem) => problem.backend),
      ["away"]
    );
  }
});

test("a configured backend with no worker is unavailable", async () => {
  const { run } = withHome([], { backends: ["away"] });
  const state = await run(call(getState, { entity: "away:light.ceiling" }));
  assert.ok(state._tag === "Failure" && state.failure._tag === "Unavailable");
  const list = await run(call(listStates, {}));
  assert.ok(list._tag === "Success");
  assert.equal(list.success.problems[0]?.backend, "away");
  const unknown = await run(call(getState, { entity: "other:light.ceiling" }));
  assert.ok(unknown._tag === "Failure" && unknown.failure._tag === "NotFound");
});

test("failed discovery cannot look like a home with no backends", async () => {
  const { run } = withHome([], { discoveryFails: true });
  const result = await run(call(listBackends, {}));
  assert.ok(result._tag === "Failure" && result.failure._tag === "Unavailable");
});
