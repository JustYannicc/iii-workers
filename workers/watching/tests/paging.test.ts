// Paging across services to the end: everything each service holds arrives exactly once, and a
// service that fails part way reads on from where it stopped once it is back.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect } from "effect";
import { call, implement } from "iii-effect";

import {
  listSubscriptions,
  providerContracts,
  ServiceFailed,
  versionLive,
} from "../src/contracts.ts";
import type { Subscription } from "../src/contracts.ts";
import { withWatching } from "../src/testing.ts";

/** A service holding `count` subscriptions, paged by offset; `down` makes a page fail. */
const holding = (
  service: string,
  count: number,
  down: () => boolean = () => false
) => {
  const contracts = providerContracts(service);
  const all: Subscription[] = Array.from({ length: count }, (_, index) => ({
    id: `${service}-${index}`,
    kind: "channel",
    name: `${service} ${index}`,
    service,
    url: `https://example.com/${service}/${index}`,
  }));
  return [
    versionLive(service),
    implement(contracts.subscriptions, ({ cursor, limit }) => {
      if (down()) {
        return Effect.fail(
          new ServiceFailed({ code: "unavailable", reason: "away", service })
        );
      }
      const from = Number(cursor ?? 0);
      const size = limit ?? 50;
      const page = all.slice(from, from + size);
      return Effect.succeed({
        account: "default",
        next_cursor: from + size < all.length ? String(from + size) : null,
        subscriptions: page,
      });
    }),
  ];
};

/** Reads every page, passing next_cursors back until none is left; returns ids and the calls made. */
const readAll = async (
  run: ReturnType<typeof withWatching>["run"],
  beforeEachCall: (made: number) => void = () => {}
) => {
  const ids: string[] = [];
  const pages = async (
    cursors: Readonly<Record<string, string>> | undefined,
    made: number
  ): Promise<number> => {
    beforeEachCall(made);
    const result = await run(
      call(listSubscriptions, {
        limit: 50,
        ...(cursors === undefined ? {} : { cursors }),
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    ids.push(...result.success.subscriptions.map(({ id }) => id));
    const next = result.success.next_cursors;
    return Object.keys(next).length === 0 || made >= 100
      ? made + 1
      : await pages(next, made + 1);
  };
  const calls = await pages(undefined, 0);
  return { calls, ids };
};

await test("450 from one service and 30 from another, paged to the end, arrive exactly once", async () => {
  const { run } = withWatching([
    ...holding("big", 450),
    ...holding("small", 30),
  ]);
  const { calls, ids } = await readAll(run);
  assert.equal(ids.length, 480);
  assert.equal(new Set(ids).size, 480);
  assert.equal(ids.filter((id) => id.startsWith("big-")).length, 450);
  assert.equal(ids.filter((id) => id.startsWith("small-")).length, 30);
  assert.equal(calls, 9);
});

await test("a service that fails part way reads on from where it stopped, losing and repeating nothing", async () => {
  let away = false;
  const { run } = withWatching([
    ...holding("big", 450, () => away),
    ...holding("small", 30),
  ]);
  // The third and fourth calls find the big service away; it is back from the fifth.
  const { ids } = await readAll(run, (made) => {
    away = made === 2 || made === 3;
  });
  assert.equal(ids.length, 480);
  assert.equal(new Set(ids).size, 480);
});
