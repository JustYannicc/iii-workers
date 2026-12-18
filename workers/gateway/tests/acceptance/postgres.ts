import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { freePort } from "../../../../scripts/engine-process.ts";
import { marker } from "./privacy.ts";
import type { Scratch } from "./scratch.ts";

/** A local cluster with no Unix socket, no inherited PG variables and no external connection string. */
export const postgres = async (
  scope: AsyncDisposableStack,
  engine: Scratch
) => {
  const { env, cwd } = engine;
  const port = await freePort([5432]);
  const password = marker();
  const passwordFile = path.join(cwd, "pg-pass");
  const log = path.join(cwd, "postgres.log");
  const data = path.join(cwd, "postgres");
  const options = { env, cwd, stdio: "pipe", timeout: 30_000 } as const;
  writeFileSync(passwordFile, password, { mode: 0o600 });
  execFileSync(
    "initdb",
    [
      "-D",
      data,
      "--username=postgres",
      "--auth=scram-sha-256",
      `--pwfile=${passwordFile}`,
      "--locale=C",
      "--encoding=UTF8",
    ],
    options
  );
  unlinkSync(passwordFile);
  writeFileSync(
    path.join(data, "postgresql.auto.conf"),
    [
      "listen_addresses = '127.0.0.1'",
      "unix_socket_directories = ''",
      `port = ${port}`,
      "",
    ].join("\n")
  );
  const control = (...args: string[]) =>
    execFileSync("pg_ctl", ["-D", data, "-l", log, "-w", ...args], options);
  const pid = path.join(data, "postmaster.pid");
  // Registered first, so a start that times out after launching still stops.
  scope.defer(() => {
    if (existsSync(pid)) {
      control("stop", "-m", "fast");
    }
    if (existsSync(pid)) {
      throw new Error("PostgreSQL did not stop");
    }
  });
  control("start");
  return {
    password,
    databaseUrl: `postgresql://postgres:${password}@127.0.0.1:${port}/postgres`,
    output: () => readFileSync(log, "utf-8"),
  };
};
