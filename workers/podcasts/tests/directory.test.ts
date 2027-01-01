import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { call, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { search } from "../src/contracts.ts";
import { searchLive } from "../src/directory.ts";

const find = async (results: readonly unknown[], limit: number) =>
  await Effect.runPromise(
    call(search, { limit, query: "trains" }).pipe(
      Effect.provide(
        serve(searchLive).pipe(
          Layer.provideMerge(
            testLayer({
              intercept: ({ functionId }, proceed) =>
                functionId === "web::fetch"
                  ? Effect.succeed({
                      body: JSON.stringify({ results }),
                      ok: true,
                    })
                  : proceed,
              name: "podcasts",
            })
          )
        )
      )
    )
  );

const show = { collectionName: "Trains", feedUrl: "/trains.xml" };
const podcasts = [{ address: show.feedUrl, title: show.collectionName }];

test("a full directory page may have more matches even when some cannot be shown", async () => {
  const found = await find(
    [
      show,
      { collectionName: "Missing feed" },
      { feedUrl: "/no-title.xml" },
      {},
    ],
    4
  );
  assert.deepEqual(found, { left_out: 3, more: true, podcasts });
});

test("a short directory page can have all its matches left out", async () => {
  const found = await find(
    [
      { ...show, feedUrl: null },
      { ...show, collectionName: " " },
    ],
    3
  );
  assert.deepEqual(found, { left_out: 2, more: false, podcasts: [] });
});

test("a complete match counts toward the limit and leaves nothing out", async () => {
  assert.deepEqual(await find([show], 1), {
    left_out: 0,
    more: true,
    podcasts,
  });
  assert.deepEqual(await find([show], 2), {
    left_out: 0,
    more: false,
    podcasts,
  });
});
