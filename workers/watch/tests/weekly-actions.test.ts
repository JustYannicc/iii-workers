import { rmSync } from "node:fs";

import { Effect } from "effect";
import { test } from "vitest";

import { directory } from "./support/monitor-history.ts";
import { pgliteClient, startPostgres } from "./support/pglite.ts";
import {
  afterRestore,
  bootstrap,
  boundedActions,
  changedActions,
  retryActions,
  weeklyActions,
} from "./weekly-actions.ts";

test("a withheld account resurfaces in each weekly digest after takeover", async () => {
  const db = await startPostgres();
  try {
    await Effect.runPromise(
      bootstrap.pipe(
        Effect.andThen(weeklyActions),
        Effect.provide(pgliteClient(db))
      )
    );
    const restored = await db.clone();
    try {
      await Effect.runPromise(
        afterRestore.pipe(
          Effect.andThen(retryActions),
          Effect.andThen(changedActions),
          Effect.andThen(boundedActions),
          Effect.provide(pgliteClient(restored))
        )
      );
    } finally {
      await restored.close();
    }
  } finally {
    await db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
