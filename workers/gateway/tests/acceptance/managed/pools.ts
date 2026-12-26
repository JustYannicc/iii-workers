// The packed Pools worker on a synthetic host. Every file, key and socket
// lives in the run folder, except the sockets, whose short directory macOS needs.
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import type { OutgoingHttpHeaders } from "node:http";
import { request } from "node:http";
import path from "node:path";

import type { installWriter } from "./installed-writer.ts";
import { start, until } from "./processes.ts";
import type { Owned } from "./processes.ts";
import { writerFiles } from "./writer-exit.ts";

export const POOL = "proof-pool";
export const BACKEND = "proof-vault";
export const ACCOUNTS = [
  { provider: "proof", account: "a1" },
  { provider: "proof", account: "a2" },
] as const;
export const EGRESS = {
  route: "proof",
  port: 19_080,
  exits: { "exit-a": ["192.0.2.9"] },
  hosts: ["provider.proof.example"],
};

const hex = () => randomBytes(32).toString("hex");
const secretFile = (file: string, value: string) => {
  writeFileSync(file, `${value}\n`, { mode: 0o600 });
  return file;
};

export interface PoolFiles {
  readonly dir: string;
  readonly ownerFile: string;
  readonly accountSecrets: Record<string, string>;
  readonly proxyKey: string;
  readonly env: Record<string, string>;
}

// Files every generation of the pool shares: owner, keys, accounts, database.
export const poolFiles = (
  runDir: string,
  sockDir: string,
  databaseUrl: string,
  accounts: readonly { provider: string; account: string }[] = ACCOUNTS
): PoolFiles => {
  const dir = path.join(runDir, "pool");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const proxyKey = hex();
  const ownerFile = secretFile(path.join(dir, "owner"), randomUUID());
  return {
    dir,
    ownerFile,
    proxyKey,
    accountSecrets: Object.fromEntries(
      accounts.map(({ account }) => [
        account,
        randomBytes(48).toString("base64url"),
      ])
    ),
    env: {
      POOL_NAME: POOL,
      POOL_SECRETS_BACKEND: BACKEND,
      POOL_CONSOLE_ORIGIN: "https://example.com",
      POOL_OWNER_FILE: ownerFile,
      POOL_DATABASE_URL_FILE: secretFile(
        path.join(dir, "database-url"),
        databaseUrl
      ),
      POOL_PROXY_KEY_FILE: secretFile(path.join(dir, "proxy-key"), proxyKey),
      POOL_ROUTING_KEY_FILE: secretFile(path.join(dir, "routing-key"), hex()),
      POOL_ACCOUNTS_FILE: secretFile(
        path.join(dir, "accounts.json"),
        JSON.stringify(accounts)
      ),
      POOL_EGRESS_FILE: secretFile(
        path.join(dir, "egress.json"),
        JSON.stringify(EGRESS)
      ),
      POOL_PROXY_SOCKET: path.join(sockDir, "proxy.sock"),
      EVENTS_ADMIN_KEY_FILE: secretFile(
        path.join(dir, "events-admin.key"),
        hex()
      ),
    },
  };
};

export interface PoolsInstance {
  readonly label: string;
  readonly socket: string;
  readonly process: Owned;
  readonly writer: ReturnType<ReturnType<typeof writerFiles>["observe"]>;
}

export const startPools = async (options: {
  label: string;
  ordinal: number;
  installed: ReturnType<typeof installWriter>;
  runDir: string;
  sockDir: string;
  files: PoolFiles;
  engineUrl: string;
  accessPort: number;
  leaseMs: number;
  renewMs: number;
}): Promise<PoolsInstance> => {
  const sockets = path.join(options.sockDir, options.label);
  mkdirSync(sockets, { recursive: true, mode: 0o700 });
  const socket = path.join(sockets, "door.sock");
  const writer = writerFiles(options.runDir, options.ordinal);
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    III_URL: options.engineUrl,
    POOLS_SOCKET: socket,
    ACCEPTANCE_HOST_SOCKET: socket,
    ...writer.env,
    POOLS_PEER_UID: "10003",
    POOLS_PEER_GID: "10004",
    ...options.files.env,
    POOL_VAULT_SOCKET: path.join(sockets, "vault.sock"),
    POOL_SOCKS_SOCKET: path.join(sockets, "socks.sock"),
    ACCESS_PORT: String(options.accessPort),
    POOL_LEASE_MS: String(options.leaseMs),
    POOL_RENEW_MS: String(options.renewMs),
    POOL_DRAIN_MS: "5000",
    // The stub keeps one provider reading for the whole run (see stub-provider.ts).
    POOL_MAX_AGE_MS: "900000",
  };
  const child = await start(
    `pools-${options.label}`,
    [
      "--import",
      path.join(import.meta.dirname, "fixture-host.ts"),
      options.installed.entry,
    ],
    {
      cwd: options.installed.dir,
      env,
      log: path.join(options.runDir, `pools-${options.label}.log`),
    }
  );
  return {
    label: options.label,
    socket,
    process: child,
    writer: writer.observe(child),
  };
};

export interface Answer {
  readonly status: number;
  readonly contentType: string;
  readonly bytes: number;
  readonly chunks: readonly { readonly at: number; readonly bytes: number }[];
  readonly end: "complete" | "aborted" | "error" | "no_response";
  readonly sawDone: boolean;
  readonly inventoryRefusal: boolean;
  readonly startedAt: number;
  readonly endedAt: number;
}

const inventoryBody = JSON.stringify({
  error: { code: "inventory_unavailable", message: "inventory_unavailable" },
});

// One HTTP request on the managed socket. The body is never written anywhere.
export const send = async (
  socket: string,
  options: {
    method?: "GET" | "POST";
    path: string;
    key?: string;
    body?: unknown;
    onChunk?: ((count: number, bytes: number) => void) | undefined;
    timeoutMs?: number;
  }
): Promise<Answer> => {
  const startedAt = Date.now();
  const chunks: { at: number; bytes: number }[] = [];
  let tail = "";
  let inventoryHint = false;
  const done = Promise.withResolvers<Answer>();
  const finish = (status: number, contentType: string, end: Answer["end"]) => {
    const bytes = chunks.reduce((n, c) => n + c.bytes, 0);
    done.resolve({
      status,
      contentType,
      bytes,
      inventoryRefusal:
        status === 503 &&
        end === "complete" &&
        inventoryHint &&
        bytes === inventoryBody.length &&
        tail === inventoryBody,
      chunks,
      end,
      sawDone: tail.includes("[DONE]"),
      startedAt,
      endedAt: Date.now(),
    });
  };
  const headers: OutgoingHttpHeaders = { connection: "close" };
  if (options.key !== undefined) {
    headers.authorization = `Bearer ${options.key}`;
  }
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
  }
  const req = request(
    {
      socketPath: socket,
      method: options.method ?? "POST",
      path: options.path,
      headers,
      agent: false,
      timeout: options.timeoutMs ?? 60_000,
    },
    (res) => {
      const status = res.statusCode ?? 0;
      inventoryHint = res.headers["retry-after"] === "5";
      const contentType = res.headers["content-type"] ?? "";
      res.on("data", (chunk: Buffer) => {
        chunks.push({ at: Date.now(), bytes: chunk.length });
        tail = (tail + chunk.toString("utf-8")).slice(-inventoryBody.length);
        options.onChunk?.(chunks.length, chunk.length);
      });
      res.on("end", () => {
        finish(status, contentType, res.complete ? "complete" : "aborted");
      });
      res.on("aborted", () => {
        finish(status, contentType, "aborted");
      });
      res.on("error", () => {
        finish(status, contentType, "error");
      });
      res.on("close", () => {
        finish(status, contentType, res.complete ? "complete" : "aborted");
      });
    }
  );
  req.on("timeout", () => {
    done.reject(new Error("managed client timed out"));
    req.destroy();
  });
  req.on("error", () => {
    finish(0, "", "no_response");
  });
  req.end(
    options.body === undefined ? undefined : JSON.stringify(options.body)
  );
  return await done.promise;
};

export const waitReady = async (instance: PoolsInstance, ms = 90_000) =>
  await until(
    "pools-ready",
    async () => {
      if (!instance.process.running()) {
        throw new Error(`pools ${instance.label} exited while starting`);
      }
      const answer = await send(instance.socket, {
        method: "GET",
        path: "/readyz",
        timeoutMs: 5000,
      });
      return answer.status === 200 ? true : undefined;
    },
    ms,
    500
  );
