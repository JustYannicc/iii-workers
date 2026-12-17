import { readFileSync, realpathSync } from "node:fs";
import { isIP } from "node:net";
import pathsNode from "node:path";

import { Redacted, Schema } from "effect";

const invalid = () => new Error("Invalid team gateway configuration");

// Only settings owned by the team gateway count. A database client might
// have its own unrelated POOL_* variables in a personal process.
const poolSettings = [
  "ACCESS_PORT",
  "POOL_NAME",
  "POOL_SECRETS_BACKEND",
  "POOL_LISTEN",
  "POOL_CONSOLE_ORIGIN",
  "POOL_OWNER_FILE",
  "POOL_DATABASE_URL_FILE",
  "POOL_PROXY_KEY_FILE",
  "POOL_ROUTING_KEY_FILE",
  "POOL_ACCOUNTS_FILE",
  "POOL_AUDIT_HEALTH",
  "POOL_USAGE_HEALTH",
  "POOL_PROXY_SOCKET",
  "POOL_VAULT_SOCKET",
  "POOL_SOCKS_SOCKET",
  "POOL_EGRESS_FILE",
  "POOL_TOOLS",
  "POOL_LEASE_MS",
  "POOL_RENEW_MS",
  "POOL_DRAIN_MS",
  "POOL_TOTAL_MS",
  "POOL_MAX_AGE_MS",
  "POOL_MAX_QUEUE",
  "POOL_MAX_WAIT_MS",
  "POOL_PIN_MS",
  "POOL_OUTPUT_TOKENS",
  "POOL_ATTEMPT_MICROS",
  "POOL_ATTEMPT_BPS",
] as const;
type Setting = (typeof poolSettings)[number];

export const gatewayMode = (env: NodeJS.ProcessEnv) => {
  if (env.GATEWAY_MODE === "team") {
    return "team";
  }
  if (
    poolSettings.some((name) => env[name] !== undefined) ||
    (env.GATEWAY_MODE !== undefined && env.GATEWAY_MODE !== "personal")
  ) {
    throw invalid();
  }
  return "personal";
};

const Accounts = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      provider: Schema.NonEmptyString,
      service: Schema.optionalKey(Schema.Boolean),
      inactive: Schema.optionalKey(Schema.Boolean),
      account: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,47}$/u)),
    })
  )
);
const Egress = Schema.fromJsonString(
  Schema.Struct({
    route: Schema.NonEmptyString,
    port: Schema.Int,
    exits: Schema.Record(Schema.String, Schema.Array(Schema.String)),
    hosts: Schema.Array(Schema.String),
  })
);
const hex = /^[a-f0-9]{64}$/u;
const integer = /^[1-9]\d*$/u;

const listener = (listen: string) => {
  const address =
    /^(?:\[(?<ipv6>[^\]]+)\]|(?<ipv4>[^:]+)):(?<port>[1-9]\d{0,4})$/u.exec(
      listen
    )?.groups;
  const host = address?.ipv6 ?? address?.ipv4 ?? "";
  const port = Number(address?.port);
  if (
    isIP(host) !== (address?.ipv6 === undefined ? 4 : 6) ||
    !Number.isInteger(port) ||
    port > 65_535
  ) {
    throw invalid();
  }
  return { host, port };
};

// Compare the directory entries rename would replace, even when a
// parent directory is a symlink. Also protect the targets of input links.
const entry = (value: string) => {
  const base = pathsNode.basename(value);
  if (!base || base === "." || base === ".." || value.endsWith(pathsNode.sep)) {
    throw invalid();
  }
  return pathsNode.join(realpathSync.native(pathsNode.dirname(value)), base);
};

const healthReports = (
  env: NodeJS.ProcessEnv,
  path: (name: Setting) => string
) => {
  const reserved = new Set<string>();
  if (
    env.POOL_AUDIT_HEALTH !== undefined ||
    env.POOL_USAGE_HEALTH !== undefined
  ) {
    if (env.EVENTS_ADMIN_KEY_FILE !== undefined) {
      reserved.add(entry(env.EVENTS_ADMIN_KEY_FILE));
      reserved.add(realpathSync.native(env.EVENTS_ADMIN_KEY_FILE));
    }
    for (const setting of poolSettings) {
      if (setting.endsWith("_FILE") || setting.endsWith("_SOCKET")) {
        const value = path(setting);
        reserved.add(entry(value));
        if (setting.endsWith("_FILE")) {
          reserved.add(realpathSync.native(value));
        }
      }
    }
  }
  const report = (name: "POOL_AUDIT_HEALTH" | "POOL_USAGE_HEALTH") => {
    if (env[name] === undefined) {
      return;
    }
    const value = entry(path(name));
    if (reserved.has(value)) {
      throw invalid();
    }
    reserved.add(value);
    return value;
  };
  return {
    auditHealth: report("POOL_AUDIT_HEALTH"),
    usageHealth: report("POOL_USAGE_HEALTH"),
  };
};

const readConfig = (env: NodeJS.ProcessEnv) => {
  if (gatewayMode(env) !== "team") {
    throw invalid();
  }
  const required = (name: Setting) => {
    const value = env[name];
    if (value === undefined || value.trim() === "") {
      throw invalid();
    }
    return value;
  };
  const amount = (name: Setting, fallback: number, max = 2_147_483_647) => {
    const text = env[name] ?? String(fallback);
    const value = Number(text);
    if (!integer.test(text) || !Number.isSafeInteger(value) || value > max) {
      throw invalid();
    }
    return value;
  };
  const path = (name: Setting) => {
    const value = required(name);
    if (!pathsNode.isAbsolute(value)) {
      throw invalid();
    }
    return value;
  };
  const reports = healthReports(env, path);
  const file = (name: Setting) => readFileSync(path(name), "utf-8").trim();
  const secret = (name: Setting) => {
    const value = file(name);
    if (!hex.test(value)) {
      throw invalid();
    }
    return Redacted.make(value);
  };
  const { host, port } = listener(env.POOL_LISTEN ?? "127.0.0.1:39870");
  const origin = required("POOL_CONSOLE_ORIGIN");
  const url = URL.parse(origin);
  const owner = file("POOL_OWNER_FILE");
  const pool = required("POOL_NAME");
  if (
    url?.protocol !== "https:" ||
    url.origin !== origin ||
    !Schema.is(Schema.String.check(Schema.isUUID()))(owner) ||
    !/^[a-zA-Z0-9._-]{1,128}$/u.test(pool)
  ) {
    throw invalid();
  }
  const expectedBackend = required("POOL_SECRETS_BACKEND");
  if (!/^[a-z][a-z0-9-]{0,47}$/u.test(expectedBackend)) {
    throw invalid();
  }
  const credentials = secret("POOL_PROXY_KEY_FILE");
  const routing = secret("POOL_ROUTING_KEY_FILE");
  if (Redacted.value(credentials) === Redacted.value(routing)) {
    throw invalid();
  }
  const accounts = Schema.decodeUnknownSync(Accounts)(
    file("POOL_ACCOUNTS_FILE")
  );
  if (
    accounts.length === 0 ||
    new Set(accounts.map((a) => a.account)).size !== accounts.length ||
    accounts.some(
      (a) =>
        (a.provider === "gemini-api") !== (a.service === true) ||
        (a.inactive === true && a.service !== true)
    )
  ) {
    throw invalid();
  }
  const database = file("POOL_DATABASE_URL_FILE");
  const connection = URL.parse(database);
  if (
    !connection ||
    (connection.protocol !== "postgres:" &&
      connection.protocol !== "postgresql:") ||
    !connection.hostname ||
    connection.pathname.length <= 1
  ) {
    throw invalid();
  }
  return {
    host,
    port,
    owner,
    pool,
    origin,
    accessPort: amount("ACCESS_PORT", 39_871, 65_535),
    expectedBackend,
    ...reports,
    credentials,
    routing,
    database: Redacted.make(database),
    slots: accounts.map(({ account, provider, service, inactive }) => ({
      account,
      provider,
      service: service === true,
      inactive: inactive === true,
    })),
    accounts: accounts.map((a) => a.account),
    inactiveAccounts: accounts.flatMap((a) =>
      a.inactive === true ? [a.account] : []
    ),
    serviceAccounts: accounts.flatMap((a) =>
      a.service === true && a.inactive !== true ? [a.account] : []
    ),
    proxySocket: path("POOL_PROXY_SOCKET"),
    vaultSocket: path("POOL_VAULT_SOCKET"),
    socksSocket: path("POOL_SOCKS_SOCKET"),
    egress: Schema.decodeUnknownSync(Egress)(file("POOL_EGRESS_FILE")),
    ttlMs: amount("POOL_LEASE_MS", 30_000),
    renewMs: amount("POOL_RENEW_MS", 5000),
    drainMs: amount("POOL_DRAIN_MS", 90_000),
    totalMs: amount("POOL_TOTAL_MS", 3_600_000),
    maxAgeMs: amount("POOL_MAX_AGE_MS", 120_000),
    maxQueue: amount("POOL_MAX_QUEUE", 128),
    maxWaitMs: amount("POOL_MAX_WAIT_MS", 5000),
    pinMs: amount("POOL_PIN_MS", 300_000),
    tools: env.POOL_TOOLS === "enabled",
    reserve: {
      tokens: amount("POOL_OUTPUT_TOKENS", 16_384),
      micros: amount("POOL_ATTEMPT_MICROS", 1_000_000),
      basisPoints: amount("POOL_ATTEMPT_BPS", 100, 10_000),
    },
  };
};
// File errors can include paths and schema errors can include raw input.
export const teamConfig = (env: NodeJS.ProcessEnv) => {
  try {
    return readConfig(env);
  } catch {
    throw invalid();
  }
};
export type TeamConfig = ReturnType<typeof teamConfig>;
