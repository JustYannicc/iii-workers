// One card through the actual watch layer, with only connect standing in for Trello.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import { Effect, Layer, Result } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { cardWatch } from "../src/card-watch-contracts.ts";
import { cardWatching } from "../src/card-watch.ts";
import { settings } from "../src/settings.ts";
import { CARD } from "./fixtures.ts";

const start = call(cardWatch.watch, {
  expires_at: new Date(Date.now() + 86_400_000).toISOString(),
  thing: { card_id: CARD.id },
  watch_id: "w1",
});

const layer = cardWatching.layer.pipe(
  Layer.provide(
    settings.of({
      dueLimit: 1000,
      eventAccounts: [],
      eventAttempts: 5,
      pollSeconds: 60,
    })
  )
);

test("one card stays quiet without an observer and ends once when marked done", async () => {
  let done = false;
  const { run, sent } = withConnect(layer, () => ({
    body: { ...CARD, dueComplete: done },
    status: 200,
  }));
  const result = await run(
    Effect.gen(function* follow() {
      const first = yield* start;
      done = true;
      const pass = yield* call(cardWatch.watchLook, {});
      const last = yield* start;
      const status = yield* call(cardWatch.watchStatus, { watch_id: "w1" });
      return { first, last, pass, status };
    })
  );
  const { first, last, pass, status } = Result.getOrThrow(result);
  assert.equal(first.status, "active");
  assert.equal(first.health.observed, false);
  assert.deepEqual(first.snapshot, {
    account: "work",
    card_id: CARD.id,
    state: "open",
  });
  assert.equal(pass.looked, 0);
  assert.equal(sent.length, 2);
  assert.equal(sent[0]?.path, `/1/cards/${CARD.id}`);
  assert.equal(sent[0]?.query?.fields, "dateLastActivity,dueComplete");
  assert.equal(last.status, "completed");
  assert.equal(last.snapshot.state, "done");
  assert.deepEqual(
    last.untold.map(({ kind }) => kind),
    ["done"]
  );
  assert.equal(status.stopped_because, "done");
  assert.deepEqual(status.untold, []);
});

test("only a previously seen card can end as gone", async () => {
  const missing = withConnect(layer, { body: {}, status: 404 });
  const failed = await missing.run(start);
  assert.equal(Result.getOrThrow(Result.flip(failed))._tag, "WatchUnreadable");

  let shown = true;
  const { run } = withConnect(layer, () =>
    shown ? { body: CARD, status: 200 } : { body: {}, status: 404 }
  );
  const result = await run(
    Effect.gen(function* follow() {
      yield* start;
      shown = false;
      return yield* start;
    })
  );
  const last = Result.getOrThrow(result);
  assert.equal(last.snapshot.state, "gone");
  assert.deepEqual(
    last.untold.map(({ kind }) => kind),
    ["gone"]
  );
});
