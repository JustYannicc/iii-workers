// Two accounts run through the event's real poll and its cursor store.
import assert from "node:assert/strict";

import { request } from "connect/contracts";
import { Effect, Layer, Schema } from "effect";
import { call, implement, serve, testLayer } from "iii-effect";
import { connectAccounts } from "removed-accounts/testing";
import { test } from "vitest";

import { TaskChange, taskChanged } from "../src/contracts.ts";
import { taskEvents } from "../src/events.ts";
import { settings } from "../src/settings.ts";

const sync = (sync_token: string) => ({
  resource_types: ["items"],
  sync_token,
});

test("only while observed, every account uses its own token and reports the same task separately", async () => {
  const accounts = connectAccounts("todoist");
  accounts.add("first");
  accounts.add("second");
  const sent: unknown[] = [];
  const raised: TaskChange[] = [];
  let listening = false;
  const connect = serve(
    implement(request, ({ account = "", body }) =>
      Effect.sync(() => {
        sent.push([account, body]);
        return {
          account,
          body: {
            items: [{ id: "t1", updated_at: "2026-12-01T00:00:00Z" }],
            sync_token: `token-${account}`,
          },
          labels: [],
          status: 200,
        };
      })
    )
  );
  const layer = taskEvents.layer.pipe(
    Layer.provide(
      settings.of({ due_limit: 1000, event_attempts: 5, poll_seconds: 60 })
    ),
    Layer.provideMerge(connect),
    Layer.provideMerge(accounts.layer),
    Layer.provideMerge(
      testLayer({
        observed: () => listening,
        intercept: (asked, proceed) =>
          asked.functionId === taskChanged.id
            ? Effect.tap(proceed, () =>
                Effect.sync(() => {
                  raised.push(
                    Schema.decodeUnknownSync(TaskChange)(asked.payload)
                  );
                })
              )
            : proceed,
      })
    )
  );
  const look = call(taskEvents.spec, {});
  await Effect.runPromise(
    Effect.gen(function* observe() {
      yield* look;
      assert.deepEqual(sent, []);
      listening = true;
      yield* look;
      assert.deepEqual(raised, []);
      yield* look;
    }).pipe(Effect.provide(layer))
  );
  assert.deepEqual(sent, [
    ["first", sync("*")],
    ["second", sync("*")],
    ["first", sync("token-first")],
    ["second", sync("token-second")],
  ]);
  assert.deepEqual(
    raised.map(({ account }) => account),
    ["first", "second"]
  );
  assert.equal(new Set(raised.map(({ event_id }) => event_id)).size, 2);
});
