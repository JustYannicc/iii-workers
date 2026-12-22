import assert from "node:assert/strict";

import { Effect } from "effect";
import { afterAll, test } from "vitest";

import { Browser } from "../src/browser.ts";
import { restore } from "../src/session.ts";
import type { Saved } from "../src/store.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { startStandIn } from "./stand-in/site.ts";

const source = await startStandIn();
const destination = await startStandIn();

afterAll(async () => {
  await Promise.all([source.close(), destination.close()]);
});

const restoreStored = async (
  saved: Saved,
  robots: "away" | "failed" | "here" = "here"
) => {
  const visits: string[] = [];
  let turns = 0;
  const take = Effect.sync(() => {
    turns += 1;
  });
  const browser = fakeBrowser({
    send: async (url, init) => {
      visits.push(url.href);
      if (url.pathname === "/robots.txt") {
        if (robots === "away") {
          return Response.redirect(destination.origin);
        }
        if (robots === "failed") {
          throw new Error("the browser could not load the document");
        }
      }
      return await fetch(url, init);
    },
  });
  return await Effect.runPromise(
    Effect.result(
      Effect.scoped(
        Effect.gen(function* restoring() {
          const service = yield* Browser;
          const tab = yield* service.open({ visible: false, ttlMs: 10_000 });
          const restored = yield* Effect.result(
            restore(tab, saved, take, {
              id: "stand-in",
              origins: [source.origin],
            })
          );
          const landed = yield* tab.probe({});
          return {
            landed,
            restored,
            turns,
            visits,
            stores: [
              yield* tab.storage("local", landed.origin),
              yield* tab.storage("session", landed.origin),
            ],
          };
        })
      ).pipe(Effect.provide(browser.layer))
    )
  );
};

const savedAtSource = (): Saved => ({
  cookies: [],
  saved_at: "2026-12-15T00:00:00.000Z",
  session_storage: { [source.origin]: { "session-key": "session-value" } },
  storage: { [source.origin]: { "local-key": "local-value" } },
});

test("restoring storage stops before writing when the saved origin redirects off-site", async () => {
  source.redirectHome.to = destination.origin;
  const result = await restoreStored(savedAtSource(), "away");

  assert.equal(result._tag, "Success", JSON.stringify(result));
  const outcome = result.success;
  assert.equal(outcome.turns, 2);
  assert.equal(outcome.restored._tag, "Failure");
  if (outcome.restored._tag === "Failure") {
    assert.equal(
      outcome.restored.failure.reason,
      "restoring the session stopped: the page went to another origin"
    );
  }
  assert.equal(
    outcome.landed.origin,
    destination.origin,
    "the fake browser reports the actual post-redirect origin"
  );
  assert.deepEqual(
    outcome.stores[0],
    {},
    "no local storage reached the destination"
  );
  assert.deepEqual(
    outcome.stores[1],
    {},
    "no session storage reached the destination"
  );
});

test("restoring storage still writes both areas on the saved origin", async () => {
  source.redirectHome.to = destination.origin;
  const result = await restoreStored(savedAtSource());

  assert.equal(result._tag, "Success", JSON.stringify(result));
  const outcome = result.success;
  assert.equal(outcome.restored._tag, "Success");
  assert.equal(outcome.landed.origin, source.origin);
  assert.deepEqual(outcome.visits, [`${source.origin}/robots.txt`]);
  assert.equal(outcome.turns, 1);
  assert.deepEqual(outcome.stores[0], { "local-key": "local-value" });
  assert.deepEqual(outcome.stores[1], { "session-key": "session-value" });
});

for (const robots of ["away", "failed"] as const) {
  test(`robots.txt ${robots} — the home page takes a second turn`, async () => {
    source.redirectHome.to = undefined;
    const result = await restoreStored(savedAtSource(), robots);
    assert.ok(result._tag === "Success");
    const { landed, restored, stores, turns, visits } = result.success;
    assert.equal(restored._tag, "Success");
    assert.equal(landed.origin, source.origin);
    assert.equal(landed.path, "/");
    assert.equal(turns, 2);
    assert.deepEqual(
      visits.filter((url) => url.startsWith(source.origin)),
      [`${source.origin}/robots.txt`, `${source.origin}/`]
    );
    assert.deepEqual(stores, [
      { "local-key": "local-value" },
      { "session-key": "session-value" },
    ]);
  });
}
