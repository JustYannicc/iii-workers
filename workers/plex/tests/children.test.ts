// Plex can return fewer children than requested even when another page follows.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import { Layer } from "effect";
import { call, serve } from "iii-effect";
import { test } from "vitest";

import { getItem, listCollectionItems } from "../src/contracts.ts";
import { getItemLive } from "../src/functions.ts";
import { listCollectionItemsLive } from "../src/library.ts";
import { plexTv } from "../src/service.ts";
import { onServer, reaching, testSettings } from "./servers.ts";

const childrenOf = (type: string, count: number, size: number) =>
  withConnect(
    serve(getItemLive, listCollectionItemsLive).pipe(
      Layer.provide(testSettings)
    ),
    reaching(({ path, query }) => {
      const start = Number(query?.["X-Plex-Container-Start"] ?? 0);
      const children = Array.from({ length: count }, (_, index) => ({
        ratingKey: String(index + 1),
        type: type === "show" ? "season" : "episode",
      }));
      const MediaContainer = path.endsWith("/children")
        ? { Metadata: children.slice(start, start + size), totalSize: count }
        : { Metadata: [{ ratingKey: "900", type, viewOffset: 5000 }] };
      return { body: { MediaContainer }, status: 200 };
    }),
    { service: plexTv.service }
  );

test("a collection continues after a short page and stops at its total even on a full page", async () => {
  const { run } = childrenOf("collection", 3, 2);
  const first = await run(call(listCollectionItems, { collection: "900" }));
  assert.ok(first._tag === "Success");
  assert.equal(first.success.next_cursor, "2");
  const last = await run(
    call(listCollectionItems, {
      collection: "900",
      cursor: first.success.next_cursor,
    })
  );
  assert.ok(last._tag === "Success");
  assert.deepEqual(
    [...first.success.items, ...last.success.items].map(({ id }) => id),
    ["1", "2", "3"]
  );
  assert.equal(last.success.next_cursor, null);
  const full = await childrenOf("collection", 50, 50).run(
    call(listCollectionItems, { collection: "900" })
  );
  assert.ok(full._tag === "Success");
  assert.equal(full.success.items.length, 50);
  assert.equal(full.success.next_cursor, null);
});

for (const type of ["season", "show"]) {
  test(`each page of a ${type} keeps the parent and its position`, async () => {
    const { run } = childrenOf(type, 51, 50);
    const first = await run(call(getItem, { id: "900" }));
    assert.ok(first._tag === "Success");
    assert.equal(first.success.children.length, 50);
    assert.equal(first.success.next_children_cursor, "50");
    const last = await run(
      call(getItem, {
        children_cursor: first.success.next_children_cursor,
        id: "900",
      })
    );
    assert.ok(last._tag === "Success");
    assert.equal(last.success.item.id, "900");
    assert.deepEqual(last.success.item, first.success.item);
    assert.equal(last.success.position_seconds, 5);
    assert.deepEqual(
      last.success.children.map(({ id }) => id),
      ["51"]
    );
    assert.equal(last.success.next_children_cursor, null);
  });
}

test("a short page of episodes can still have a next page", async () => {
  const { run } = childrenOf("season", 3, 2);
  const result = await run(call(getItem, { id: "900" }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.children.length, 2);
  assert.equal(result.success.next_children_cursor, "2");
});

test("a film has no children and needs no second request", async () => {
  const { run, sent } = childrenOf("movie", 0, 50);
  const result = await run(call(getItem, { id: "900" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.children, []);
  assert.equal(result.success.next_children_cursor, null);
  assert.equal(onServer(sent).length, 1);
});

for (const cursor of ["", "0", "-1", "1.5", "1e2", "9007199254740993"]) {
  test(`the invalid offset "${cursor}" never starts again from the first child`, async () => {
    const { run, sent } = childrenOf("season", 2, 1);
    const collection = await run(
      call(listCollectionItems, { collection: "900", cursor })
    );
    const show = await run(
      call(getItem, { children_cursor: cursor, id: "900" })
    );
    assert.equal(collection._tag, "Failure");
    assert.equal(show._tag, "Failure");
    assert.equal(sent.length, 0);
  });
}
