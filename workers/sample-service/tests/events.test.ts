// Run the event's own poll, with accounts as connect lists them and a feed per account.
import assert from "node:assert/strict";

import { request } from "connect/contracts";
import { asSent } from "connect/testing";
import type { Sent } from "connect/testing";
import { Effect, Layer, Schema } from "effect";
import { call, implement, memoryState, serve, testLayer } from "iii-effect";
import { connectAccounts } from "removed-accounts/testing";
import { test } from "vitest";

import { ItemChange, itemChanged } from "../src/contracts.ts";
import { itemEvents } from "../src/events.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";

const readPlace = Schema.decodeUnknownSync(
  Schema.Struct({
    cursor: Schema.String,
    owner: Schema.Struct({ account: Schema.String }),
  })
);
const readChange = Schema.decodeUnknownSync(ItemChange);

test("each account has its own cursor and a refusal leaves the others running", async () => {
  const accounts = connectAccounts(service.id);
  accounts.add("work");
  accounts.add("home");
  const state = memoryState();
  const sent: Sent[] = [];
  const raised: ItemChange[] = [];
  const at = "2026-12-10T10:00:00Z";
  const connect = serve(
    implement(request, (input) =>
      Effect.sync(() => {
        const asked = asSent(input);
        sent.push(asked);
        const { account = "", query } = asked;
        if (account === "work" && query?.cursor === "work-1") {
          return { account, body: "slow down", status: 429 };
        }
        const first = query?.cursor === undefined;
        return {
          account,
          body: {
            changes: first ? [] : [{ at, id: "i1", kind: "created" }],
            cursor: first ? `${account}-1` : `${account}-2`,
          },
          status: 200,
        };
      })
    )
  );
  const worker = itemEvents.layer.pipe(
    Layer.provide(
      settings.of({ due_limit: 1000, event_attempts: 5, poll_seconds: 60 })
    ),
    Layer.provideMerge(accounts.layer),
    Layer.provideMerge(connect),
    Layer.provideMerge(
      testLayer({
        intercept: (made, proceed) =>
          made.functionId === itemChanged.id
            ? Effect.tap(proceed, () =>
                Effect.sync(() => {
                  raised.push(readChange(made.payload));
                })
              )
            : proceed,
        observed: (id) => id === itemChanged.id,
        state,
      })
    )
  );
  const poll = call(itemEvents.spec, {});
  const result = await Effect.runPromise(
    poll.pipe(Effect.andThen(poll), Effect.provide(worker))
  );
  assert.deepEqual(
    sent.map(({ account, method, path, query }) => [
      account,
      method,
      path,
      query?.cursor,
    ]),
    [
      ["work", "GET", "/v1/items/changes", undefined],
      ["home", "GET", "/v1/items/changes", undefined],
      ["work", "GET", "/v1/items/changes", "work-1"],
      ["home", "GET", "/v1/items/changes", "home-1"],
    ]
  );
  const refused = result.looks?.find(({ key }) => key === "work");
  assert.ok(refused?.failed !== undefined);
  // Only the account that answered advances. Each cursor still names its owner.
  const place = (account: string) =>
    readPlace(
      state("state::get", {
        key: `${itemChanged.id}/${account}`,
        scope: "changes",
      })?.value
    );
  assert.deepEqual(place("work"), {
    cursor: "work-1",
    owner: { account: "work" },
  });
  assert.deepEqual(place("home"), {
    cursor: "home-2",
    owner: { account: "home" },
  });
  assert.deepEqual(raised, [
    {
      account: "home",
      at,
      event_id: JSON.stringify(["home", "i1", at]),
      item_id: "i1",
      kind: "created",
    },
  ]);
});
