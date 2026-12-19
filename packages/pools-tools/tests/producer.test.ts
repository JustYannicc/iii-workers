import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { testLayer } from "iii-effect";
import * as Sql from "iii-effect-adapters/sql-client";
import { databaseInMemory } from "iii-effect-adapters/testing/database";
import { test } from "vitest";

import { createToolUsage } from "../src/server.ts";
import type { Usage } from "../src/server.ts";

test("the four-method interface still works without providing authority to release", async () => {
  const db = databaseInMemory();
  const layer = Layer.merge(Sql.layer(), db.layer).pipe(
    Layer.provideMerge(testLayer())
  );
  await Effect.runPromise(
    Effect.gen(function* checkInterface() {
      const usage = yield* createToolUsage(Effect.void, "pool");
      const { accept, completed, flush, report } = usage;
      const legacy: Usage = { accept, completed, flush, report };
      assert.equal(yield* legacy.accept("member", []), false);
      yield* legacy.completed("member", "call", "jira::issues::get", false);
      yield* legacy.flush();
      assert.ok(
        (yield* legacy.report()).weeks.every((row) => row.count === null)
      );
      const hold = yield* usage.prepare();
      const claim = hold();
      assert.throws(hold);
      claim.release();
      assert.ok(yield* Effect.isFailure(claim.accept("member", [])));
      const second = (yield* usage.prepare())();
      const once = second.accept("member", []);
      assert.equal(yield* once, false);
      assert.ok(yield* Effect.isFailure(once));
      second.invalidate();
      second.release();
    }).pipe(Effect.provide(layer))
  );
});
