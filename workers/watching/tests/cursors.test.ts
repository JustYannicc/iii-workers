// Reading on with cursors: a call that cannot say where it reads on from is refused, so its caller never
// takes the first page for the next one. No engine.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call, implement } from "iii-effect";
import { test } from "vitest";

import {
  listLists,
  listReleases,
  listSubscriptions,
  providerContracts,
  versionLive,
} from "../src/contracts.ts";
import { withWatching } from "../src/testing.ts";

const demo = providerContracts("demo");
const since = "2026-12-01T00:00:00Z";

/** A service with more than one page of everything, and the pages it was asked for. */
const paged = () => {
  const asked: string[] = [];
  const page = (cursor: string | undefined) => {
    asked.push(cursor ?? "first");
    return {
      account: "default",
      next_cursor: cursor === undefined ? "p2" : null,
    };
  };
  const { run } = withWatching([
    versionLive("demo"),
    implement(demo.lists, ({ cursor }) =>
      Effect.sync(() => ({ ...page(cursor), lists: [] }))
    ),
    implement(demo.releases, ({ cursor }) =>
      Effect.sync(() => ({ ...page(cursor), items: [] }))
    ),
    implement(demo.subscriptions, ({ cursor }) =>
      Effect.sync(() => ({ ...page(cursor), subscriptions: [] }))
    ),
  ]);
  return { asked, run };
};

const reads = {
  "watching::lists::list": (cursors: Readonly<Record<string, string>>) =>
    call(listLists, { cursors }).pipe(Effect.asVoid),
  "watching::releases::list": (cursors: Readonly<Record<string, string>>) =>
    call(listReleases, { cursors, since }).pipe(Effect.asVoid),
  "watching::subscriptions::list": (
    cursors: Readonly<Record<string, string>>
  ) => call(listSubscriptions, { cursors }).pipe(Effect.asVoid),
};

for (const [id, read] of Object.entries(reads)) {
  test(`${id}: a cursor under a key that names no service is refused without quoting the key, and nobody is asked`, async () => {
    const { asked, run } = paged();
    const refused = await run(read({ Demo: "p2", demo: "p2" }));
    assert.ok(refused._tag === "Failure");
    assert.match(
      String(refused.failure),
      /this key names no service.*\["cursors"\]\["…"\]/su
    );
    assert.deepEqual(asked, []);
  });

  test(`${id}: a cursor under a service, or an account of it, is read on from`, async () => {
    const { asked, run } = paged();
    const next = await run(read({ demo: "p2", "demo/home": "p3" }));
    assert.equal(next._tag, "Success");
    assert.deepEqual(asked.toSorted(), ["p2", "p3"]);
  });

  test(`${id}: cursors without an entry are refused, and nobody is asked`, async () => {
    const { asked, run } = paged();
    const refused = await run(read({}));
    assert.ok(refused._tag === "Failure");
    assert.match(String(refused.failure), /nothing to read on from/u);
    assert.deepEqual(asked, []);
  });
}
