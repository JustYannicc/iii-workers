import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect } from "effect";
import { test } from "vitest";

import { notificationDrill } from "./notification-drill.ts";
import { pgliteClient, startPostgres } from "./support/pglite.ts";

const db = await startPostgres();

test("the monitor delivers only new notices and survives a lost receipt and takeover", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "watch-delivery-"));
  try {
    await Effect.runPromise(
      notificationDrill(directory).pipe(Effect.provide(pgliteClient(db)))
    );
  } finally {
    await db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
