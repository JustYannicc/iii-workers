import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { evidence } from "../privacy.ts";
import { startAccess } from "./access/index.ts";
import { mint } from "./canary.ts";
import { engineClient } from "./engine-call.ts";
import { startEngine } from "./engine.ts";
import { installWriter } from "./installed-writer.ts";
import { dumpTables, query, sqlRuntime, startCluster } from "./pg.ts";
import type { Cluster, SqlRuntime } from "./pg.ts";
import {
  ACCOUNTS,
  BACKEND,
  EGRESS,
  POOL,
  poolFiles,
  startPools,
  waitReady,
} from "./pools.ts";
import type { PoolFiles, PoolsInstance } from "./pools.ts";
import { start, until } from "./processes.ts";
import { records } from "./records.ts";

export const repo = path.resolve(import.meta.dirname, "../../../../..");
const here = import.meta.dirname;

export interface Assertion {
  readonly name: string;
  readonly pass: boolean;
  readonly knownLimit?: "frozen-owner";
  readonly detail?: unknown;
}

// The canary's distinctive token inside a 43-character url-safe key, so the
// key a drill authenticates with carries the secret canary.
export const keyFrom = (secret: string, salt: string) => {
  const base = secret.replaceAll(/[^A-Za-z0-9_-]/gu, "_");
  return `${base}_${salt}${"x".repeat(43)}`.slice(0, 43);
};

export const openRun = async (
  scope: AsyncDisposableStack,
  drill: string,
  runDir: string,
  sockDir: string,
  pgBin: string,
  options: { leaseMs?: number; renewMs?: number } = {}
) => {
  const log = (line: string) => {
    writeFileSync(
      path.join(runDir, "harness.log"),
      `${new Date().toISOString()} ${line}\n`,
      { flag: "a" }
    );
    process.stdout.write(`[${drill}] ${line}\n`);
  };
  const assertions: Assertion[] = [];
  const check = (name: string, pass: boolean, detail?: Assertion["detail"]) => {
    assertions.push({ name, pass, detail });
    log(
      `${pass ? "PASS" : "FAIL"} ${name}${detail === undefined ? "" : ` ${JSON.stringify(detail)}`}`
    );
    return pass;
  };

  const registration = (conflicts: number, blockedMs: number) => {
    const name =
      "replacement registers on its first attempt after lease expiry";
    const pass = conflicts === 0;
    const detail = { conflicts, blockedMs };
    assertions.push({ name, pass, detail, knownLimit: "frozen-owner" });
    log(
      `${pass ? "PASS" : "EXPECTED FAILURE"} ${name} ${JSON.stringify(detail)}`
    );
  };
  const canaries = mint();
  const issued: Record<string, string> = {};
  const engine = await startEngine(
    scope,
    path.join(sockDir, "engine"),
    runDir,
    drill === "d3"
  );
  log(`scratch engine ${engine.iii} at ${engine.url}`);
  const cluster: Cluster = await startCluster({
    pgBin,
    dataDir: path.join(runDir, "pg"),
    logFile: path.join(runDir, "postgres.log"),
  });
  scope.defer(() => {
    cluster.stop();
  });
  const admin = sqlRuntime(cluster, "postgres");
  try {
    await query(admin, "CREATE DATABASE pools");
  } finally {
    await admin.dispose();
  }
  const db: SqlRuntime = sqlRuntime(cluster, "pools");
  scope.defer(async () => {
    await db.dispose();
  });
  log(`${cluster.version} on 127.0.0.1:${cluster.port}`);

  const accounts =
    drill === "renewal"
      ? ACCOUNTS.map(({ account }) => ({ account, provider: "codex" }))
      : ACCOUNTS;
  const files: PoolFiles = poolFiles(
    runDir,
    sockDir,
    cluster.url("pools"),
    accounts
  );
  const leaseMs = options.leaseMs ?? 30_000;
  const renewMs = options.renewMs ?? 5000;

  // Stand-ins the pools worker reaches over iii.
  const stubConfig = path.join(runDir, "stub-workers.json");
  writeFileSync(
    stubConfig,
    JSON.stringify({
      route: EGRESS.route,
      port: EGRESS.port,
      exit: "exit-a",
      exitAddress: EGRESS.exits["exit-a"][0],
      directAddress: "192.0.2.10",
    })
  );
  const gateway = path.join(repo, "workers/gateway");
  await start("vault-backend", [path.join(here, "vault-backend.ts")], {
    cwd: gateway,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      III_URL: engine.url,
      VAULT_NAME: BACKEND,
      VAULT_DIR: runDir,
    },
    log: path.join(runDir, "vault-backend.log"),
  });
  await start("stub-workers", [path.join(here, "stub-workers.ts")], {
    cwd: gateway,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      III_URL: engine.url,
      STUB_CONFIG: stubConfig,
    },
    log: path.join(runDir, "stub-workers.log"),
  });
  const client = engineClient(engine.url);
  scope.defer(async () => {
    await client.close();
  });
  await until(
    "stand-ins-registered",
    async () => {
      const listed = await client.call<{
        functions: { function_id: string }[];
      }>("engine::functions::list", {});
      const ids = new Set(listed.functions.map((f) => f.function_id));
      return ids.has(`${BACKEND}::secrets::put`) &&
        ids.has("tailscale::egress::verify")
        ? true
        : undefined;
    },
    30_000,
    500
  );
  await Promise.all(
    accounts.map(async ({ account }) => {
      await client.call("secrets::set", {
        name: `pool.${account}`,
        value: files.accountSecrets[account] ?? "",
        consumers: ["pools"],
      });
    })
  );

  // The stub provider on the pool's proxy socket.
  const providerDir = path.join(runDir, "provider");
  mkdirSync(providerDir, { mode: 0o700 });
  writeFileSync(path.join(providerDir, "key"), files.proxyKey, { mode: 0o600 });
  writeFileSync(path.join(providerDir, "slots.json"), JSON.stringify(accounts));
  writeFileSync(path.join(providerDir, "faults.json"), "[]");
  const provider = await start(
    "stub-provider",
    [
      path.join(here, "stub-provider.ts"),
      files.env.POOL_PROXY_SOCKET ?? "",
      providerDir,
    ],
    {
      cwd: gateway,
      env: {
        PATH: process.env.PATH,
        ...(drill === "grant" && { FRESH_INVENTORY: "1" }),
      },
      log: path.join(runDir, "stub-provider.log"),
    }
  );
  await until(
    "stub-provider",
    () => (existsSync(path.join(providerDir, "ready")) ? true : undefined),
    10_000
  );
  const setFaults = (rules: unknown[]) => {
    writeFileSync(path.join(providerDir, "faults.json"), JSON.stringify(rules));
  };
  const lease = async () => {
    const owner = readFileSync(files.ownerFile, "utf-8").trim();
    const rows = await query<{ generation: string; expired: boolean }>(
      db,
      "SELECT generation::text, expires_at <= clock_timestamp() AS expired FROM pool_leases WHERE pool=$1 AND owner=$2",
      [POOL, owner]
    ).catch(() => []);
    const [row] = rows;
    return row === undefined
      ? undefined
      : {
          pool: POOL,
          owner,
          generation: Number(row.generation),
          expired: row.expired,
        };
  };
  const access = await startAccess({
    scope,
    personal: drill === "d3",
    runDir,
    database: { url: cluster.url("pools"), statementLog: cluster.logFile },
    lease: { pool: POOL, ownerFile: files.ownerFile },
    engineUrl: engine.url,
    log,
    onIssued: (key: string) => {
      const n = Object.keys(issued).length;
      issued[`key${n}`] = key;
    },
  });

  let generation = 0;
  const instances: PoolsInstance[] = [];
  let installed: ReturnType<typeof installWriter> | undefined;
  const launch = async (label: string) => {
    if (installed === undefined) {
      const began = performance.now();
      installed = installWriter(repo, runDir);
      log(
        `writer packed and unpacked in ${Math.round(performance.now() - began)} ms`
      );
    }
    const instance = await startPools({
      label,
      ordinal: instances.length,
      installed,
      runDir,
      sockDir,
      files,
      engineUrl: engine.url,
      accessPort: access.port,
      leaseMs,
      renewMs,
    });
    instances.push(instance);
    log(`pools ${label} started, pid ${instance.process.pid}`);
    return instance;
  };
  const ready = async (instance: PoolsInstance, ms?: number) => {
    const next = await until(
      "pools-lease",
      async () => {
        if (!instance.process.running()) {
          throw new Error(
            `pools ${instance.label} exited before acquiring the lease`
          );
        }
        const current = await lease();
        return current && !current.expired && current.generation > generation
          ? current.generation
          : undefined;
      },
      ms ?? 30_000
    );
    await access.bind(instance.socket);
    generation = next;
    await waitReady(instance, ms);
    instance.writer.ready(next);
    log(`pools ${instance.label} ready`);
  };

  const collect = async () => {
    const read = async (source: "logs" | "spans", id: string) => {
      const answer = await client.call(id, { limit: 10_000 }, 30_000);
      const raw = JSON.stringify(answer);
      writeFileSync(path.join(runDir, `engine-${source}.json`), raw);
      return evidence(source, raw).length;
    };
    const tables = await dumpTables(db, path.join(runDir, "table-dump.jsonl"));
    const logs = await read("logs", "engine::logs::list");
    const spans = await read("spans", "engine::traces::spans");
    check(
      "database, engine logs and spans captured",
      tables > 0 && logs > 0 && spans > 0,
      { tables, logs, spans }
    );
  };

  return {
    drill,
    runDir,
    log,
    check,
    registration,
    canaries,
    cluster,
    db,
    files,
    access,
    provider,
    setFaults,
    ...records(db, providerDir),
    lease,
    launch,
    ready,
    instances,
    packedWriter: () => installed?.sha256,
    assertions,
    issued,
    engine,
    client,
    collect,
  };
};
export type Run = Awaited<ReturnType<typeof openRun>>;
