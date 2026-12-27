// The lease check and the writer's heartbeat through real PostgreSQL restarts.
// CI starts the container it already uses for these scripts. Elsewhere, name a
// folder of PostgreSQL programs in LEASE_PG_BIN. The database is disposable.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { PgClient } from "@effect/sql-pg";
import { Effect, Exit, Fiber, Redacted, Schedule } from "effect";
import { SqlClient } from "effect/sql";
import { waitFor } from "iii-effect";
import { lookup } from "iii-effect-adapters/generation";
import { startRuntime } from "iii-effect-adapters/pool-runtime";

import { freePort } from "../../../scripts/engine-process.ts";
import { generationFailure } from "../../pools/src/setup/generation-failure.ts";

const image =
  "postgres:18-bookworm@sha256:e742a2668255221388004f3a42b6150a2103f5054ab3a4a93ae9e4f01e551c35";

export interface Server {
  readonly stop: () => Promise<string>;
  readonly crash: () => Promise<string>;
  readonly start: () => Promise<string>;
  readonly remove: () => Promise<string>;
}

// Never blocks: the lease checks go on while the server restarts.
const run = async (program: string, args: readonly string[]) => {
  const { promise, reject, resolve } = Promise.withResolvers<string>();
  execFile(program, args, { timeout: 60_000 }, (failure, stdout) => {
    if (failure) {
      reject(failure);
    } else {
      resolve(stdout.trim());
    }
  });
  return await promise;
};

const container = async (port: number): Promise<Server> => {
  const id = await run("docker", [
    "run",
    "-d",
    "-p",
    `127.0.0.1:${port}:5432`,
    "-e",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    image,
  ]);
  return {
    stop: async () => await run("docker", ["stop", id]),
    crash: async () => await run("docker", ["kill", id]),
    start: async () => await run("docker", ["start", id]),
    remove: async () => await run("docker", ["rm", "-fv", id]),
  };
};

const programs = async (bin: string, port: number): Promise<Server> => {
  const folder = mkdtempSync(path.join(tmpdir(), "lease-restart-"));
  const data = path.join(folder, "data");
  const control = async (...args: string[]) =>
    await run(path.join(bin, "pg_ctl"), [
      "-D",
      data,
      "-l",
      path.join(folder, "log"),
      "-o",
      `-c listen_addresses=127.0.0.1 -c unix_socket_directories= -p ${port}`,
      ...args,
    ]);
  await run(path.join(bin, "initdb"), [
    "-D",
    data,
    "-U",
    "postgres",
    "-A",
    "trust",
  ]);
  await control("start");
  return {
    stop: async () => await control("-m", "fast", "stop"),
    crash: async () => await control("-m", "immediate", "stop"),
    // Returns while the server still recovers, as a container start does.
    start: async () => await control("-W", "start"),
    remove: async () => {
      await control("start").catch(() => "already running");
      await control("-m", "immediate", "stop");
      rmSync(folder, { force: true, recursive: true });
      return folder;
    },
  };
};

const prove = (server: Server, port: number) =>
  Effect.gen(function* restarts() {
    const pool = randomUUID();
    const owner = randomUUID();
    const connection = {
      connectTimeout: "3 seconds",
      database: "postgres",
      host: "127.0.0.1",
      password: Redacted.make("unused"),
      port,
      username: "postgres",
    } as const;
    const look = lookup(pool, owner).pipe(
      Effect.provide(PgClient.layer({ ...connection, maxConnections: 1 }), {
        local: true,
      }),
      Effect.exit,
      Effect.map((exit) =>
        Exit.isSuccess(exit) ? 0 : generationFailure(exit.cause)
      )
    );
    const writer = Effect.gen(function* serve() {
      const sql = yield* SqlClient.SqlClient;
      const faults: string[] = [];
      const runtime = yield* startRuntime({
        drainMs: 1000,
        onLeaseFault: (reason) => {
          faults.push(reason);
        },
        owner,
        pauseMs: 10_000,
        pool,
        probe: () => Effect.succeed(true),
        recover: () => Effect.void,
        renewMs: 5000,
        ttlMs: 30_000,
      });
      yield* sql`CREATE TABLE filler(line text)`;
      yield* sql`CREATE INDEX ON filler(line)`;
      for (const [name, act] of [
        ["ordinary restart", server.stop],
        ["crash with recovery", server.crash],
      ] as const) {
        yield* sql`INSERT INTO filler SELECT md5(i::text) FROM generate_series(1, 200000) i`;
        const codes = new Set<number>();
        const looking = yield* Effect.forkChild(
          look.pipe(
            Effect.tap((code) =>
              Effect.sync(() => {
                codes.add(code);
              })
            ),
            Effect.repeat(Schedule.spaced("10 millis"))
          )
        );
        yield* Effect.promise(act);
        // Down until a heartbeat has met the outage, so its next tries meet
        // the server while it starts and recovers.
        yield* waitFor("the writer stops admitting", () => !runtime.fresh());
        yield* Effect.promise(server.start);
        yield* waitFor(
          `the database answers after the ${name}`,
          look.pipe(Effect.map((code) => code === 0))
        );
        yield* waitFor("the same lease is confirmed again", runtime.fresh);
        yield* Fiber.interrupt(looking);
        assert.deepEqual(faults, []);
        assert.ok(
          [...codes].every((code) => [0, 74, 75].includes(code)),
          `${name}: ${[...codes].join(", ")}`
        );
        console.log(`PASS ${name}: lease check gave ${[...codes].join(", ")}`);
      }
    });
    // A new container initialises and restarts once before it listens for good.
    yield* waitFor(
      "the database listens",
      look.pipe(Effect.map((code) => code === 1))
    );
    yield* writer.pipe(
      Effect.scoped,
      Effect.provide(PgClient.layer(connection))
    );
  });

/** CI's container or LEASE_PG_BIN's programs. Undefined where there is neither. */
export const disposableServer = async () => {
  const bin = process.env.LEASE_PG_BIN;
  if (bin === undefined && process.env.CI !== "true") {
    console.log("SKIPPED database restarts: set LEASE_PG_BIN to run them");
    return;
  }
  const port = await freePort([5432]);
  const server = await (bin === undefined
    ? container(port)
    : programs(bin, port));
  return { port, server };
};

export const proveDatabaseRestarts = async () => {
  const disposable = await disposableServer();
  if (!disposable) {
    return;
  }
  const { port, server } = disposable;
  try {
    await Effect.runPromise(prove(server, port));
  } finally {
    await server.remove();
  }
};
