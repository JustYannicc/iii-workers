import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { PgClient } from "@effect/sql-pg";
import { Effect, Redacted } from "effect";

import {
  acquire,
  lookup,
} from "../../packages/iii-effect-adapters/src/generation.ts";
const url = readFileSync(process.env.PROOF_DSN_FILE, "utf8").trim();
const owner = readFileSync(process.env.PROOF_OWNER_FILE, "utf8").trim();
const generation = Number(
  readFileSync(process.env.PROOF_READY_FILE, "utf8").trim()
);
const check = Effect.gen(function* () {
  const before = yield* lookup("proof", owner);
  if (before.generation !== generation)
    return yield* Effect.die(new Error("lease changed"));
  const attempt = yield* Effect.result(acquire("proof", randomUUID(), 30000));
  if (attempt._tag !== "Failure" || attempt.failure._tag !== "LeaseLost")
    return yield* Effect.die(new Error("competing owner accepted"));
  const after = yield* lookup("proof", owner);
  if (after.owner !== owner || after.generation !== generation)
    return yield* Effect.die(new Error("lease changed"));
});
await Effect.runPromise(
  check.pipe(
    Effect.provide(
      PgClient.layer({ url: Redacted.make(url), maxConnections: 1 })
    )
  )
);
