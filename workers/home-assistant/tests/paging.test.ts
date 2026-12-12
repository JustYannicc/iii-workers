// The lists that come a page at a time: areas (floors on the first page), actions, search results
// and a browse level. A cursor goes back as it came; one no list gave is Refused.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Schema } from "effect";
import { call } from "iii-effect";

import { actions, areas, browse, search } from "../src/contracts.ts";
import { newFake, run } from "./fake-ha.ts";

await test("areas come a page at a time, every floor on the first page only", async () => {
  const { result } = await run(
    Effect.gen(function* pages() {
      const first = yield* call(areas, { limit: 3 });
      const second = yield* call(areas, {
        cursor: first.next_cursor ?? "",
        limit: 3,
      });
      return [first, second];
    })
  );
  assert.ok(result._tag === "Success");
  const [first, second] = result.success;
  assert.deepEqual(
    first?.areas.map((a) => a.id),
    ["kitchen", "living_room", "bathroom"]
  );
  assert.equal(first?.floors.length, 1);
  assert.equal(first?.next_cursor, "3");
  assert.deepEqual(
    second?.areas.map((a) => a.id),
    ["garage"]
  );
  assert.deepEqual(second?.floors, []);
  assert.equal(second?.next_cursor, null);
  const odd = await run(call(areas, { cursor: "-1" }));
  assert.ok(
    odd.result._tag === "Failure" && odd.result.failure._tag === "Refused"
  );
});

await test("actions come a page at a time, in the order of their names", async () => {
  const { result } = await run(
    Effect.gen(function* pages() {
      const first = yield* call(actions, { limit: 2 });
      const rest = yield* call(actions, { cursor: first.next_cursor ?? "" });
      return [first, rest];
    })
  );
  assert.ok(result._tag === "Success");
  const [first, rest] = result.success;
  assert.deepEqual(
    first?.actions.map((a) => a.action),
    ["light.turn_on", "lock.unlock"]
  );
  assert.equal(first?.next_cursor, "2");
  assert.deepEqual(
    rest?.actions.map((a) => a.action),
    ["media_player.search_media"]
  );
  assert.equal(rest?.next_cursor, null);
});

const track = (n: number) => ({
  media_type: "track",
  name: `Track ${n}`,
  uri: `library://track/${n}`,
});

await test("Music Assistant's results page on: asked for one more, each page follows the one before", async () => {
  const fake = newFake();
  const all = Array.from({ length: 5 }, (_, n) => track(n));
  fake.responses.set("music_assistant.search", { tracks: all });
  const { result } = await run(
    Effect.gen(function* pages() {
      const first = yield* call(search, { limit: 2, query: "track" });
      const second = yield* call(search, {
        cursor: first.next_cursor ?? "",
        limit: 2,
        query: "track",
      });
      const last = yield* call(search, {
        cursor: second.next_cursor ?? "",
        limit: 2,
        query: "track",
      });
      return [first, second, last];
    }),
    { fake }
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.map((p) => [p.results.map((r) => r.id), p.next_cursor]),
    [
      [["library://track/0", "library://track/1"], "2"],
      [["library://track/2", "library://track/3"], "4"],
      [["library://track/4"], null],
    ]
  );
  const limits = fake.sent
    .filter((m) => m.type === "call_service")
    .map((m) => {
      const data = Schema.is(Schema.JsonObject)(m.service_data)
        ? m.service_data
        : {};
      return data.limit;
    });
  assert.deepEqual(limits, [3, 5, 7]);
});

await test("a browse level comes a page at a time", async () => {
  const fake = newFake();
  fake.responses.set("media_player/browse_media", {
    children: Array.from({ length: 3 }, (_, n) => ({
      can_play: true,
      media_class: "track",
      media_content_id: `track:${n}`,
      media_content_type: "music",
      title: `Track ${n}`,
    })),
    title: "Tracks",
  });
  const { result } = await run(
    call(browse, {
      cursor: "2",
      limit: 2,
      player: "media_player.living_room",
    }),
    { fake }
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.children.map((c) => c.id),
    ["track:2"]
  );
  assert.equal(result.success.next_cursor, null);
  assert.equal(result.success.title, "Tracks");
});
