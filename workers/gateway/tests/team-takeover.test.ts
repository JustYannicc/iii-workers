import { Effect } from "effect";
import { test } from "vitest";

import { postgres } from "./team-postgres.ts";
import { takeover } from "./team-takeover.ts";

test("renewal refusal aborts the proxy and client before lease expiry and the next vault swap", async () => {
  await Effect.runPromise(takeover(false).pipe(Effect.provide(postgres)));
});

test("an owner frozen across a successor swap discards the old stream on resume", async () => {
  await Effect.runPromise(takeover(true).pipe(Effect.provide(postgres)));
});
