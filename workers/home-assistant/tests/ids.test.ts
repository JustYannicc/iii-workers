// Ids a caller hands the backend: only Home Assistant's own shape gets through, and nothing that
// does not is sent to Home Assistant or fetched with its token.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Option, Redacted, Schema } from "effect";
import { call } from "iii-effect";

import {
  act,
  browse,
  history,
  image,
  reach,
  search,
  states,
} from "../src/contracts.ts";
import { fetchUnder, pathUrl } from "../src/ha/wire.ts";
import { newFake, run, TOKEN } from "./fake-ha.ts";
import { serverOf } from "./http-server.ts";

const TRAVERSALS = [
  "camera.x/../../api/backups",
  "camera.x%2F..%2F..",
  "camera.%2e%2e",
  "camera.x?a=1",
  "camera.x#f",
  "../camera.x",
  "https://example.com/api/states",
  "/api/states",
  "//example.com/api/states",
  "CAMERA.HALL",
  "camera.Hall",
];

/** Whether the run was refused, and nothing it sent or fetched holds the id. */
const refusedQuietly = (
  outcome: Awaited<ReturnType<typeof run>>,
  id: string
) => {
  const { fake, result } = outcome;
  assert.ok(result._tag === "Failure", id);
  const failureTag = Schema.decodeUnknownOption(
    Schema.Struct({ _tag: Schema.String })
  )(result.failure);
  const tag = Option.isSome(failureTag) ? failureTag.value._tag : "";
  // Refused by the contract's id pattern (CallFailed, invalid input) or by the handler's own check.
  assert.ok(
    tag === "NotFound" || tag === "Refused" || tag === "CallFailed",
    `${id}: ${tag}`
  );
  assert.deepEqual(fake.fetched, [], id);
  assert.ok(!JSON.stringify(fake.sent).includes(id), id);
  assert.ok(
    !fake.sent.some(
      (m) =>
        m.type === "call_service" ||
        m.type === "extract_from_target" ||
        m.type === "history/history_during_period" ||
        m.type === "media_player/browse_media"
    ),
    id
  );
};

await test("a picture is fetched for a camera's id and nothing else; a path in the id is refused", async () => {
  const storage = await serverOf((response) => {
    response.end();
  });
  const upload = {
    gif: `${storage.base}/pictures/camera.hall`,
    jpeg: `${storage.base}/pictures/camera.hall`,
    png: `${storage.base}/pictures/camera.hall`,
    webp: `${storage.base}/pictures/camera.hall`,
  };
  const fine = await run(call(image, { entity: "camera.hall", upload }));
  assert.ok(fine.result._tag === "Success");
  assert.deepEqual(fine.fake.fetched, ["/api/camera_proxy/camera.hall"]);
  const runs = await Promise.all(
    TRAVERSALS.map(async (entity) => ({
      entity,
      outcome: await run(call(image, { entity, upload })),
    }))
  );
  await storage.close();
  // Only the one picture asked for was put; a refused id puts nothing.
  assert.equal(storage.received.length, 1);
  for (const { entity, outcome } of runs) {
    refusedQuietly(outcome, entity);
  }
});

await test("every function that takes an entity refuses one of another shape, sending nothing", async () => {
  const bad = "light.x/../y";
  const from = "2026-12-11T00:00:00Z";
  const calls = [
    [
      bad,
      async () =>
        await run(call(history, { entities: ["light.ceiling", bad], from })),
    ],
    [bad, async () => await run(call(states, { entities: [bad] }))],
    [bad, async () => await run(call(browse, { player: bad }))],
    [bad, async () => await run(call(search, { player: bad, query: "x" }))],
    [
      bad,
      async () =>
        await run(
          call(reach, { action: "light.turn_on", target: { entities: [bad] } })
        ),
    ],
    [
      bad,
      async () =>
        await run(
          call(act, { action: "light.turn_on", target: { entities: [bad] } })
        ),
    ],
    [
      "a/../b",
      async () =>
        await run(
          call(act, { action: "light.turn_on", target: { areas: ["a/../b"] } })
        ),
    ],
    [
      "d?x=1",
      async () =>
        await run(
          call(reach, {
            action: "light.turn_on",
            target: { devices: ["d?x=1"] },
          })
        ),
    ],
  ] as const;
  const outcomes = await Promise.all(
    calls.map(async ([id, each]) => ({ id, outcome: await each() }))
  );
  for (const { id, outcome } of outcomes) {
    refusedQuietly(outcome, id);
  }
});

await test("an action name is two plain parts of call_service: it cannot name another command", async () => {
  const fake = newFake();
  const runs = await Promise.all(
    [
      "light.turn_on.x",
      'light.turn_on","type":"auth',
      "config/entries.delete",
      "light",
    ].map(async (action) => await run(call(act, { action }), { fake }))
  );
  // The contract's pattern refuses each before the handler runs.
  for (const { result } of runs) {
    assert.ok(
      result._tag === "Failure" &&
        result.failure._tag === "CallFailed" &&
        result.failure.code === "invalid_input"
    );
  }
  assert.ok(!fake.sent.some((m) => m.type === "call_service"));
});

await test("a path is fetched only as plain segments at the configured origin, under its own path", () => {
  const base = "https://ha.example.org";
  assert.equal(
    pathUrl(base, "/api/camera_proxy/camera.hall")?.href,
    "https://ha.example.org/api/camera_proxy/camera.hall"
  );
  assert.equal(
    pathUrl("https://ha.example.org/home/", "/api/image_proxy/image.map")?.href,
    "https://ha.example.org/home/api/image_proxy/image.map"
  );
  for (const path of [
    "/api/camera_proxy/camera.x/../../api/backups",
    "/api/camera_proxy/camera.x%2F..%2F..",
    "/api/camera_proxy/camera.%2e%2e",
    "/api/camera_proxy/%2e%2e/backups",
    "/api/camera_proxy/camera.x?a=1",
    "/api/camera_proxy/camera.x#f",
    "/api/camera_proxy/./camera.x",
    "//other.example.org/api",
    "https://other.example.org/api/states",
    "/api/camera_proxy/https://other.example.org/x",
    "api/camera_proxy/camera.x",
    "/api/camera_proxy/camera x",
  ]) {
    assert.equal(pathUrl(base, path), null, path);
  }
});

await test("a picture's fetch follows no redirect: the token never leaves for the other address", async () => {
  const elsewhere = await serverOf((response) => {
    response.end("stolen");
  });
  const redirecting = await serverOf((response) => {
    response.writeHead(302, { location: `${elsewhere.base}/steal` });
    response.end();
  });
  const fine = await serverOf((response) => {
    response.writeHead(200, { "content-type": "image/jpeg" });
    response.end("jpeg");
  });
  const token = Redacted.make(TOKEN);
  const { signal } = new AbortController();
  try {
    await assert.rejects(
      fetchUnder(
        redirecting.base,
        token,
        "/api/camera_proxy/camera.hall",
        2,
        signal
      )
    );
    assert.deepEqual(redirecting.asked, ["/api/camera_proxy/camera.hall"]);
    assert.deepEqual(elsewhere.asked, []);
    const got = await fetchUnder(
      fine.base,
      token,
      "/api/camera_proxy/camera.hall",
      2,
      signal
    );
    assert.equal(got.status, 200);
    assert.equal(new TextDecoder().decode(got.bytes), "jpeg");
    // A full address or a path that leaves the instance is never fetched.
    await Promise.all(
      [
        `${elsewhere.base}/steal`,
        "//127.0.0.1/steal",
        "/api/camera_proxy/../../steal",
      ].map(async (path) => {
        await assert.rejects(
          fetchUnder(fine.base, token, path, 2, signal),
          path
        );
      })
    );
    assert.deepEqual(fine.asked, ["/api/camera_proxy/camera.hall"]);
  } finally {
    await Promise.all([elsewhere.close(), redirecting.close(), fine.close()]);
  }
});
