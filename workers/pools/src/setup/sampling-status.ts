// Operator-only. The closed Pools readiness protocol cannot prove a capture.
import { realpathSync, statSync } from "node:fs";
import path from "node:path";

import { PgClient } from "@effect/sql-pg";
import { Effect, Schema } from "effect";
import { SqlError } from "effect/sql";
import { check } from "iii-effect-adapters/generation";
import { managedSession } from "iii-effect-adapters/managed-postgres";

import {
  DEFAULT_MAX_SAMPLE_GAP_MS,
  readings,
} from "../../../watch/src/collector.ts";
import { address, privateFile } from "./address.ts";

const decode = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      services: Schema.Struct({
        pools: Schema.Struct({
          environment: Schema.Struct({
            POOL_NAME: Schema.String.check(
              Schema.isPattern(/^[a-zA-Z0-9._-]{1,128}$/u)
            ),
            POOLS_EXPECTED_INVENTORY_FILE: Schema.optionalKey(
              Schema.Literal("/inventory/expected.json")
            ),
            POOLS_SAMPLER_DATABASE_URL_FILE: Schema.optionalKey(
              Schema.Literal("/identity/sampler.dsn")
            ),
          }),
        }),
        proxy: Schema.Struct({
          environment: Schema.Struct({
            POOL_PROXY_SNAPSHOT: Schema.optionalKey(Schema.Literal("1")),
          }),
        }),
      }),
    })
  )
);

// The pinned driver closes a running query with this fixed local error
// when managedSession ends its scope. A peer disconnect has a different cause.
const timedOut = ({ reason }: SqlError.SqlError) =>
  reason._tag === "StatementTimeoutError" ||
  reason._tag === "LockTimeoutError" ||
  (reason._tag === "ConnectionError" &&
    (reason.message === "PgConnection: Connection timed out" ||
      reason.message === "PgConnection: Connection is closed"));

const status = async (task: string) => {
  const root = statSync(task);
  if (
    realpathSync.native(task) !== task ||
    !root.isDirectory() ||
    root.uid !== process.geteuid?.() ||
    root.mode % 4096 !== 0o700
  ) {
    throw new Error("Private task directory required");
  }
  const file = (name: string) => path.join(task, name);
  const { pools, proxy } = decode(
    privateFile(file("task.json"), 1_048_576)
  ).services;
  const pool = pools.environment.POOL_NAME;
  const snapshot = proxy.environment.POOL_PROXY_SNAPSHOT !== undefined;
  const enabled = pools.environment.POOLS_EXPECTED_INVENTORY_FILE !== undefined;
  const login = pools.environment.POOLS_SAMPLER_DATABASE_URL_FILE !== undefined;
  const generation = Number(privateFile(file("ready"), 64));
  if (
    enabled !== login ||
    (enabled && !snapshot) ||
    !Number.isSafeInteger(generation) ||
    generation < 1
  ) {
    throw new Error("Invalid task");
  }
  const owner = privateFile(file("owner"), 128);
  const readyAt = Math.ceil(statSync(file("ready")).mtimeMs);
  process.env.POOL_NAME = pool;
  process.env.POOL_WATCH_ALIAS_FILE = file("watch-alias.key");
  const live = check({ pool, owner, generation });
  let step = "connecting to Watch";
  const read = Effect.gen(function* inspectSampling() {
    step = "checking the live generation";
    yield* live;
    if (!enabled) {
      return snapshot
        ? "Sampling off: snapshot-only mode."
        : "Sampling off: no sampler inputs configured.";
    }
    // A recent row from a previous generation is not proof of this start.
    const now = Date.now();
    step = "reading Watch history";
    const history = yield* readings(
      Math.max(readyAt, now - DEFAULT_MAX_SAMPLE_GAP_MS + 1),
      now
    );
    step = "rechecking the live generation";
    yield* live;
    const last = history.findLast((row) => row.regular === true);
    const age = last ? Date.now() - last.at : -1;
    if (!last || age < 0 || age >= DEFAULT_MAX_SAMPLE_GAP_MS) {
      return "Sampling absent: no recent regular reading since readiness.";
    }
    const state = last.unavailable === true ? "unavailable" : "recorded";
    return `Sampling ${state}: regular reading at ${last.at} (${age} ms old).`;
  });
  const result = await Effect.runPromise(
    read.pipe(
      Effect.provide(
        managedSession(PgClient, 3250, {
          url: address(file("watch.dsn")),
          connectTimeout: "3 seconds",
          startupParameters: { statement_timeout: "3000" },
        })
      ),
      Effect.match({
        onSuccess: (message) => ({ ok: true, message }),
        onFailure: (failure) =>
          SqlError.isSqlError(failure) && timedOut(failure)
            ? { ok: false, message: `Sampling status timed out while ${step}.` }
            : null,
      })
    )
  );
  if (
    result?.ok === true &&
    Number(privateFile(file("ready"), 64)) !== generation
  ) {
    throw new Error("Task stopped");
  }
  return result;
};

const [task] = process.argv.slice(2);
if (process.argv.length !== 3 || task === undefined || !path.isAbsolute(task)) {
  console.error("Usage: node commands/sampling-status.mjs /absolute/task-path");
  process.exitCode = 2;
} else {
  const result = await status(task).catch(() => null);
  if (result?.ok === true) {
    console.log(result.message);
  } else {
    console.error(
      result?.message ??
        "Sampling status unavailable. Check the task, live generation and Watch history."
    );
    process.exitCode = 1;
  }
}
