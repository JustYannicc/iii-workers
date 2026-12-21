import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { testLayer } from "iii-effect";
import { layer as sqlLayer } from "iii-effect-adapters/sql-client";
import { test } from "vitest";

import { requireNoGrantStore } from "../src/team/grant-recovery.ts";

test("only a confirmed absence of all grant tables permits admission", async () => {
  await Promise.all(
    [true, false, null, undefined].map(async (found) => {
      const rows = found === undefined ? [] : [{ found }];
      const db = sqlLayer({ dialect: "postgres" }).pipe(
        Layer.provide(
          testLayer({
            intercept: ({ functionId, payload }) => {
              assert.equal(functionId, "database::query");
              const query = JSON.stringify(payload);
              assert.match(query, /pg_catalog\.pg_class/u);
              assert.match(query, /watch_grant_attempts/u);
              assert.match(query, /watch_grant_decisions/u);
              assert.match(query, /watch_grant_feed/u);
              return Effect.succeed({
                columns: [{ name: "found", type: "bool" }],
                rows,
                row_count: rows.length,
                truncated: false,
              });
            },
          })
        )
      );
      assert.equal(
        await Effect.runPromise(
          requireNoGrantStore.pipe(Effect.isSuccess, Effect.provide(db))
        ),
        found === false
      );
    })
  );
});
