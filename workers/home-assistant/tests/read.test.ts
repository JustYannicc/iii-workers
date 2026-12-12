// Reading the home through the provider operations: areas, devices, states, actions, history,
// pictures and media.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect } from "effect";
import { call } from "iii-effect";

import {
  actions,
  areas,
  browse,
  devices,
  history,
  image,
  search,
  states,
} from "../src/contracts.ts";
import { scrub } from "../src/model.ts";
import { addressFor } from "../src/upload.ts";
import { newFake, run } from "./fake-ha.ts";
import { serverOf } from "./http-server.ts";

await test("areas come with their floors", async () => {
  const { result } = await run(call(areas, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.floors, [
    { id: "ground", level: 0, name: "Ground floor" },
  ]);
  assert.deepEqual(
    result.success.areas.map((area) => [area.id, area.floor]),
    [
      ["kitchen", "ground"],
      ["living_room", "ground"],
      ["bathroom", "ground"],
      ["garage", null],
    ]
  );
});

await test("devices list their entities and parent, a child in its parent's area, disabled ones left out", async () => {
  const { result } = await run(call(devices, {}));
  assert.ok(result._tag === "Success");
  const byId = new Map(result.success.devices.map((d) => [d.id, d]));
  assert.ok(!byId.has("dev-old"));
  assert.equal(result.success.next_cursor, null);
  assert.equal(byId.get("dev-oven")?.name, "Kitchen oven");
  assert.deepEqual(byId.get("dev-oven")?.entities, [
    "light.oven_lamp",
    "switch.oven_power",
  ]);
  const channel = byId.get("dev-relay-ch1");
  assert.equal(channel?.parent, "dev-relay");
  assert.equal(channel?.area, "garage");
});

await test("devices come a page at a time; the cursor goes back as it came", async () => {
  const { result } = await run(
    Effect.gen(function* pages() {
      const first = yield* call(devices, { limit: 2 });
      const second = yield* call(devices, {
        cursor: first.next_cursor ?? "",
        limit: 2,
      });
      const last = yield* call(devices, {
        cursor: second.next_cursor ?? "",
        limit: 2,
      });
      return [first, second, last];
    })
  );
  assert.ok(result._tag === "Success");
  const [first, second, last] = result.success;
  assert.equal(first?.next_cursor, "2");
  assert.equal(second?.next_cursor, "4");
  assert.equal(last?.next_cursor, null);
  assert.equal(
    new Set(result.success.flatMap((p) => p.devices.map((d) => d.id))).size,
    5
  );
  const odd = await run(call(devices, { cursor: "x" }));
  assert.ok(
    odd.result._tag === "Failure" && odd.result.failure._tag === "Refused"
  );
});

await test("a state carries its kind, key, platform and area, its own else its device's", async () => {
  const { result } = await run(call(states, {}));
  assert.ok(result._tag === "Success");
  const byId = new Map(result.success.states.map((s) => [s.entity, s]));
  const remaining = byId.get("sensor.washer_remaining_time");
  assert.equal(remaining?.kind, "sensor");
  assert.equal(remaining?.key, "remaining_time");
  assert.equal(remaining?.platform, "acme");
  assert.equal(remaining?.area, "bathroom");
  assert.equal(remaining?.device, "dev-washer");
  assert.equal(remaining?.deviceClass, "duration");
  assert.equal(remaining?.unit, "min");
  assert.equal(byId.get("light.lounge")?.area, "living_room");
  // A child device's entity is in its parent's area.
  assert.equal(byId.get("cover.channel_one")?.area, "garage");
  // An old-style group has a state but no registry entry.
  assert.equal(byId.get("group.outside")?.platform, null);
});

await test("states are listed for the entities named, a page at a time", async () => {
  const { result } = await run(
    call(states, {
      entities: ["light.ceiling", "light.lounge", "light.nowhere"],
      limit: 1,
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.states.map((s) => s.entity),
    ["light.ceiling"]
  );
  assert.equal(result.success.next_cursor, "1");
});

await test("states carry no access token, in any attribute, at any depth", async () => {
  const { result } = await run(call(states, {}));
  assert.ok(result._tag === "Success");
  const text = JSON.stringify(result.success);
  for (const secret of [
    "cam-token",
    "player-token",
    "stream-token",
    "sig-token",
  ]) {
    assert.ok(!text.includes(secret), secret);
  }
  const hall = result.success.states.find((s) => s.entity === "camera.hall");
  assert.equal(hall?.attributes.entity_picture, undefined);
  assert.deepEqual(hall?.attributes.nested, {
    still: "/api/x.jpg?authSig=[withheld]&size=1",
  });
});

await test("a signed address or a stream path keeps no credential", () => {
  assert.equal(
    scrub("/api/hls/abc123/master_playlist.m3u8"),
    "/api/hls/[withheld]/master_playlist.m3u8"
  );
  assert.equal(
    scrub("https://ha.example.org/media/x.mp3?authSig=eyJ.a.b&x=1"),
    "https://ha.example.org/media/x.mp3?authSig=[withheld]&x=1"
  );
});

await test("actions list their fields, sections opened, the kinds they target and whether they answer", async () => {
  const { result } = await run(call(actions, {}));
  assert.ok(result._tag === "Success");
  const on = result.success.actions.find((a) => a.action === "light.turn_on");
  assert.deepEqual(on?.kinds, ["light"]);
  assert.deepEqual(
    on?.fields.map((f) => [f.name, f.example, f.required]),
    [
      ["flash", null, false],
      ["brightness_pct", 40, false],
    ]
  );
  assert.equal(on?.returnsResponse, false);
  const searching = result.success.actions.find(
    (a) => a.action === "media_player.search_media"
  );
  assert.equal(searching?.returnsResponse, true);
  const locks = await run(call(actions, { kind: "lock" }));
  assert.ok(locks.result._tag === "Success");
  assert.deepEqual(
    locks.result.success.actions.map((a) => a.action),
    ["lock.unlock"]
  );
});

await test("history comes oldest first, a page of entities at a time", async () => {
  const { fake, result } = await run(
    call(history, {
      entities: ["sensor.washer_status", "camera.hall"],
      from: "2026-12-11T00:00:00Z",
      limit: 1,
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.entities, [
    {
      changes: [
        { at: "2026-12-11T07:00:00.000Z", state: "running" },
        { at: "2026-12-11T08:00:00.000Z", state: "finished" },
      ],
      entity: "sensor.washer_status",
    },
  ]);
  assert.equal(result.success.next_cursor, "1");
  const asked = fake.sent.find(
    (m) => m.type === "history/history_during_period"
  );
  assert.deepEqual(asked?.entity_ids, ["sensor.washer_status"]);
  assert.equal(asked?.no_attributes, true);
  assert.equal(asked?.start_time, "2026-12-11T00:00:00Z");
});

await test("history with attributes carries no access token", async () => {
  const { result } = await run(
    call(history, {
      attributes: true,
      entities: ["camera.hall"],
      from: "2026-12-11T00:00:00Z",
    })
  );
  assert.ok(result._tag === "Success");
  const text = JSON.stringify(result.success);
  assert.ok(!text.includes("old-cam-token"));
  assert.ok(text.includes("Hall"));
});

await test("a camera's picture is put at the address given, with its type; other entities have none", async () => {
  const storage = await serverOf((response) => {
    response.end();
  });
  // One address per type: the picture, a PNG, goes to the PNG one alone.
  const upload = {
    gif: `${storage.base}/gif`,
    jpeg: `${storage.base}/jpeg`,
    png: `${storage.base}/bucket/pictures/camera.hall?sig=x`,
    webp: `${storage.base}/webp`,
  };
  const { events, result } = await run(
    call(image, { entity: "camera.hall", upload })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { mimeType: "image/png", size: 4 });
  assert.equal(storage.received.length, 1);
  const [put] = storage.received;
  assert.equal(put?.method, "PUT");
  assert.equal(put?.path, "/bucket/pictures/camera.hall?sig=x");
  assert.equal(put?.contentType, "image/png");
  assert.equal(put?.body.length, 4);
  // Neither Home Assistant's token nor the signed address is on the wide event.
  const logged = JSON.stringify(events);
  assert.ok(!logged.includes("sig=x"));
  const light = await run(call(image, { entity: "light.ceiling", upload }));
  assert.ok(
    light.result._tag === "Failure" && light.result.failure._tag === "NotFound"
  );
  const gone = await run(call(image, { entity: "camera.gone", upload }));
  assert.ok(
    gone.result._tag === "Failure" && gone.result.failure._tag === "NotFound"
  );
  await storage.close();
});

await test("storage refusing the picture is Unavailable, without the address", async () => {
  const storage = await serverOf((response) => {
    response.writeHead(403);
    response.end();
  });
  const upload = {
    gif: `${storage.base}/bucket/pictures/camera.hall?sig=x`,
    jpeg: `${storage.base}/bucket/pictures/camera.hall?sig=x`,
    png: `${storage.base}/bucket/pictures/camera.hall?sig=x`,
    webp: `${storage.base}/bucket/pictures/camera.hall?sig=x`,
  };
  const { result } = await run(call(image, { entity: "camera.hall", upload }));
  await storage.close();
  assert.ok(result._tag === "Failure" && result.failure._tag === "Unavailable");
  assert.ok(!JSON.stringify(result.failure).includes("sig=x"));
});

await test("search goes through Music Assistant when Home Assistant has it", async () => {
  const fake = newFake();
  fake.responses.set("music_assistant.search", {
    albums: [],
    tracks: [
      {
        artists: [{ name: "A Band" }],
        media_type: "track",
        name: "A Song",
        uri: "library://track/1",
      },
    ],
  });
  const { result } = await run(call(search, { query: "a song" }), { fake });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.results, [
    {
      canPlay: true,
      id: "library://track/1",
      kind: "track",
      subtitle: "A Band",
      title: "A Song",
      type: "track",
    },
  ]);
  const sent = fake.sent.find((m) => m.type === "call_service");
  assert.equal(sent?.domain, "music_assistant");
  // A page of 100 unless told, and one more to know whether another page follows.
  assert.deepEqual(sent?.service_data, {
    config_entry_id: "ma-entry",
    limit: 101,
    name: "a song",
  });
  assert.equal(result.success.next_cursor, null);
});

await test("without Music Assistant, a player that searches itself is asked", async () => {
  const fake = newFake();
  fake.responses.set("media_player.search_media", {
    "media_player.living_room": {
      result: [
        {
          can_play: true,
          media_class: "track",
          media_content_id: "track:1",
          media_content_type: "music",
          title: "A Song",
        },
      ],
    },
  });
  const { result } = await run(call(search, { query: "a song" }), { fake });
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.results.map((r) => [r.id, r.title, r.canPlay]),
    [["track:1", "A Song", true]]
  );
  const named = await run(
    call(search, { player: "media_player.kitchen_ma", query: "x" }),
    { fake: newFake() }
  );
  assert.ok(named.result._tag === "Success");
  const refused = await run(
    call(search, { player: "media_player.nowhere", query: "x" })
  );
  assert.ok(
    refused.result._tag === "Failure" &&
      refused.result.failure._tag === "Refused"
  );
});

await test("browsing a player lists what it can play; an unknown player is NotFound", async () => {
  const { fake, result } = await run(
    call(browse, { id: "library://", player: "media_player.living_room" })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.title, "Library");
  assert.deepEqual(
    result.success.children.map((c) => [c.id, c.canPlay, c.type]),
    [["library://playlists", false, "playlists"]]
  );
  const asked = fake.sent.find((m) => m.type === "media_player/browse_media");
  assert.equal(asked?.media_content_id, "library://");
  const missing = await run(call(browse, { player: "media_player.nowhere" }));
  assert.ok(
    missing.result._tag === "Failure" &&
      missing.result.failure._tag === "NotFound"
  );
});

await test("a picture goes to the address for its type, image/jpg as JPEG; another type has none", () => {
  const upload = { gif: "g", jpeg: "j", png: "p", webp: "w" };
  assert.deepEqual(addressFor(upload, "image/jpg"), {
    contentType: "image/jpeg",
    url: "j",
  });
  assert.deepEqual(addressFor(upload, "IMAGE/PNG; q=1"), {
    contentType: "image/png",
    url: "p",
  });
  assert.equal(addressFor(upload, "text/html"), null);
  assert.equal(addressFor(upload, "image/svg+xml"), null);
});
