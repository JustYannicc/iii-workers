import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isIP } from "node:net";
import pathsNode from "node:path";

import { Redacted, Schema } from "effect";
import type { maxTeamRequestMs } from "ledger/request-lifetime";

import { queuePlaces } from "../queue-share.ts";
import { parseAccounts } from "./config-accounts.ts";
import {
  managedStartupCodeOf,
  TeamConfigInvalidError,
} from "./config-error.ts";
import type { ManagedStartupReporter } from "./config-error.ts";

// Personal startup reads gatewayMode. Keep Ledger out of its bundle.
const lifetime: typeof maxTeamRequestMs = 3_600_000;

// Every refusal names a setting, never its value or a path.
const refuse = (what?: string, managedStartupCode?: 70 | 71 | 72 | 78) =>
  new TeamConfigInvalidError(what, managedStartupCode);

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
  "POOL_DB_PAUSE_MS",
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
type Setting = (typeof poolSettings)[number] | "POOLS_OPERATOR_HEALTH";

// Even an empty setting opts into validation. Only a bare worker may stay stopped.
export const hasManagedSettings = (env: NodeJS.ProcessEnv) =>
  env.GATEWAY_MODE !== undefined ||
  env.EVENTS_ADMIN_KEY_FILE !== undefined ||
  env.POOL_SUPERVISION_FILE !== undefined ||
  poolSettings.some((name) => env[name] !== undefined) ||
  Object.keys(env).some(
    (name) => name.startsWith("POOLS_") && env[name] !== undefined
  );

export const gatewayMode = (env: NodeJS.ProcessEnv) => {
  if (env.GATEWAY_MODE === "managed") {
    if (
      env.ACCESS_PORT !== undefined ||
      Object.keys(env).some((key) => key.startsWith("POOL_"))
    ) {
      throw refuse("managed mode does not accept team settings");
    }
    return "managed";
  }
  if (Object.keys(env).some((key) => key.startsWith("GATEWAY_MANAGED_"))) {
    throw refuse("managed settings require GATEWAY_MODE=managed");
  }
  if (env.GATEWAY_MODE === "team") {
    return "team";
  }
  const stray = poolSettings.find((name) => env[name] !== undefined);
  if (stray !== undefined) {
    throw refuse(`${stray} is set, which needs GATEWAY_MODE=team`);
  }
  if (env.GATEWAY_MODE !== undefined && env.GATEWAY_MODE !== "personal") {
    throw refuse("GATEWAY_MODE must be personal, team or managed");
  }
  return "personal";
};

const Egress = Schema.fromJsonString(
  Schema.Struct({
    route: Schema.NonEmptyString,
    port: Schema.Int,
    exits: Schema.Record(Schema.String, Schema.Array(Schema.String)),
    hosts: Schema.Array(Schema.String),
  })
);
const decodeEgress = Schema.decodeUnknownSync(Egress);
const egressOf = (text: string) => {
  try {
    return decodeEgress(text);
  } catch {
    throw refuse(
      "POOL_EGRESS_FILE must be JSON with route, port, exits and hosts",
      70
    );
  }
};
const hex = /^[a-f0-9]{64}$/u;
const integer = /^[1-9]\d*$/u;

const databasePauseMs = (
  env: NodeJS.ProcessEnv,
  ttlMs: number,
  renewMs: number
) => {
  const value = env.POOL_DB_PAUSE_MS;
  if (value === undefined) {
    return ttlMs === 30_000 && renewMs === 5000 ? 10_000 : 0;
  }
  if (value === "0") {
    return 0;
  }
  if (value === "10000") {
    if (ttlMs === 30_000 && renewMs === 5000) {
      return 10_000;
    }
    throw refuse("POOL_DB_PAUSE_MS requires the default lease and heartbeat");
  }
  throw refuse("POOL_DB_PAUSE_MS must be 0 or 10000");
};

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
    throw refuse("POOL_LISTEN must be an IP address and port");
  }
  return { host, port };
};

// Compare the directory entries rename would replace, even when a
// parent directory is a symlink. Also protect the targets of input links.
const entry = (setting: string, value: string) => {
  const base = pathsNode.basename(value);
  if (!base || base === "." || base === ".." || value.endsWith(pathsNode.sep)) {
    throw refuse(`${setting} must name a file, not a directory`, 71);
  }
  try {
    return pathsNode.join(realpathSync.native(pathsNode.dirname(value)), base);
  } catch {
    throw refuse(undefined, 71);
  }
};

const physicalPath = (value: string) => {
  try {
    return realpathSync.native(value);
  } catch {
    throw refuse(undefined, 71);
  }
};
const pathStat = (value: string, bigint = false) => {
  try {
    return statSync(value, { bigint, throwIfNoEntry: false });
  } catch {
    throw refuse(undefined, 71);
  }
};
const linkStat = (value: string) => {
  try {
    return lstatSync(value, { throwIfNoEntry: false });
  } catch {
    throw refuse(undefined, 71);
  }
};

// A case-insensitive filesystem matches names another spelling also reaches,
// and a hard link names the same file twice. A health report therefore has a
// portable name, and names are compared within their directory's identity,
// which also covers a directory mounted at two paths. Folding drops characters
// a filesystem ignores and repeats upper then lower case until the name is
// stable, so a reserved name that folds to the report's (long s, Kelvin sign,
// ligatures, sharp s) meets it. A file that already exists is also compared
// by its own identity.
const portable = /^[A-Za-z0-9._-]+$/u;
const ignorable = /\p{Default_Ignorable_Code_Point}/gu;
const foldRounds = 4;
const folded = (value: string) => {
  let name = value.normalize("NFD").replaceAll(ignorable, "");
  for (let round = 0; round < foldRounds; round += 1) {
    const next = name.toUpperCase().toLowerCase().normalize("NFD");
    if (next === name) {
      break;
    }
    name = next;
  }
  return name;
};
const identity = (value: string) => {
  // A missing file has no identity yet. Any other failure rejects the setup.
  const stat = pathStat(value, true);
  return stat === undefined ? undefined : `${stat.dev}:${stat.ino}`;
};
// The keys a directory entry is known by: its directory and its folded name,
// both as written and upper-cased first, which differ for a few composed
// characters.
const names = (setting: string, value: string) => {
  const parent = pathStat(pathsNode.dirname(value), true);
  if (parent === undefined || !parent.isDirectory()) {
    throw refuse(`${setting} must be inside an existing folder`, 71);
  }
  const directory = `${parent.dev}:${parent.ino}`;
  const base = pathsNode.basename(value);
  return [
    `${directory}/${folded(base)}`,
    `${directory}/${folded(base.toUpperCase())}`,
  ];
};

// Files the writer puts beside its operator report.
const operatorCompanions = [
  ".availability",
  ".usage-shape",
  ".secret-store",
  ".missed",
  ".renewals",
  ".left-out",
  ".accounts-out",
  ".usage-pages",
  ".answers",
  ".own-refusals",
] as const;

const healthReports = (
  env: NodeJS.ProcessEnv,
  path: (name: Setting) => string,
  socket?: string
) => {
  const reserved = new Set<string>();
  const files = new Set<string>();
  const reserve = (setting: string, value: string) => {
    for (const name of names(setting, value)) {
      reserved.add(name);
    }
    const id = identity(value);
    if (id !== undefined) {
      files.add(id);
    }
  };
  // Only the managed issuer owns these paths. Check ancestor identities
  // too, since a later hour creates its own directory below the root.
  const reserveCapture = (root: string) => {
    if (!pathsNode.isAbsolute(root) || physicalPath(root) !== root) {
      throw refuse(undefined, 71);
    }
    const directory = identity(root);
    if (directory === undefined || !pathStat(root)?.isDirectory()) {
      throw refuse(undefined, 71);
    }
    reserve("POOLS_CAPTURE_DIR", entry("POOLS_CAPTURE_DIR", root));
    const key = env.POOLS_CAPTURE_KEY_FILE;
    if (
      key === undefined ||
      !pathsNode.isAbsolute(key) ||
      physicalPath(key) !== key
    ) {
      throw refuse(undefined, 71);
    }
    reserve("POOLS_CAPTURE_KEY_FILE", entry("POOLS_CAPTURE_KEY_FILE", key));
    return directory;
  };
  const reserveManaged = (socketPath: string) => {
    const root = env.POOLS_CAPTURE_DIR;
    if (root === undefined && env.POOLS_CAPTURE_KEY_FILE !== undefined) {
      throw refuse(undefined, 71);
    }
    const directory = root === undefined ? undefined : reserveCapture(root);
    const separate = (value: string) => {
      const id = identity(value);
      if (
        names("output", value).some((name) => reserved.has(name)) ||
        (id !== undefined && files.has(id))
      ) {
        throw refuse(undefined, 71);
      }
      if (directory === undefined) {
        return;
      }
      let parent = pathsNode.dirname(value);
      while (true) {
        if (identity(parent) === directory) {
          throw refuse(undefined, 71);
        }
        const next = pathsNode.dirname(parent);
        if (next === parent) {
          break;
        }
        parent = next;
      }
    };
    if (env.POOLS_EXPECTED_INVENTORY_FILE !== undefined) {
      for (const file of [
        env.POOLS_EXPECTED_INVENTORY_FILE,
        env.POOL_WATCH_ALIAS_FILE,
        env.POOLS_SAMPLER_DATABASE_URL_FILE,
      ]) {
        if (file === undefined) {
          continue;
        }
        if (!pathsNode.isAbsolute(file) || entry("inventory", file) !== file) {
          throw refuse(undefined, 71);
        }
        separate(file);
        reserve("inventory", file);
      }
    }
    if (env.POOLS_OPERATOR_HEALTH !== undefined) {
      for (const file of [
        env.POOL_SUPERVISION_FILE,
        env.POOL_WATCH_ALIAS_FILE,
        env.POOLS_SAMPLER_DATABASE_URL_FILE,
      ]) {
        if (file !== undefined) {
          reserve("input", entry("input", file));
          if (linkStat(file)?.isSymbolicLink() === true) {
            reserve("input", physicalPath(file));
          }
        }
      }
    }
    if (reserved.size > 0) {
      for (const output of [
        socketPath,
        env.POOL_PROXY_SOCKET,
        env.POOL_VAULT_SOCKET,
        env.POOL_SOCKS_SOCKET,
        env.POOL_AUDIT_HEALTH,
        env.POOL_USAGE_HEALTH,
        env.POOLS_OPERATOR_HEALTH,
        ...operatorCompanions.map((suffix) =>
          env.POOLS_OPERATOR_HEALTH === undefined
            ? undefined
            : `${env.POOLS_OPERATOR_HEALTH}${suffix}`
        ),
      ]) {
        if (output !== undefined) {
          separate(entry("output", output));
        }
      }
    }
  };
  if (socket !== undefined) {
    reserveManaged(socket);
  }
  if (
    env.POOL_AUDIT_HEALTH !== undefined ||
    env.POOL_USAGE_HEALTH !== undefined ||
    (socket !== undefined && env.POOLS_OPERATOR_HEALTH !== undefined)
  ) {
    if (socket !== undefined) {
      reserve("POOLS_SOCKET", entry("POOLS_SOCKET", socket));
    }
    if (env.EVENTS_ADMIN_KEY_FILE !== undefined) {
      reserve(
        "EVENTS_ADMIN_KEY_FILE",
        entry("EVENTS_ADMIN_KEY_FILE", env.EVENTS_ADMIN_KEY_FILE)
      );
      reserve("EVENTS_ADMIN_KEY_FILE", physicalPath(env.EVENTS_ADMIN_KEY_FILE));
    }
    for (const setting of poolSettings) {
      if (setting.endsWith("_FILE") || setting.endsWith("_SOCKET")) {
        const value = path(setting);
        reserve(setting, entry(setting, value));
        // A socket may not exist yet, but a link in its place must lead to
        // something that does: a report must not become its target later.
        const link = linkStat(value);
        if (setting.endsWith("_FILE") || link?.isSymbolicLink() === true) {
          reserve(setting, physicalPath(value));
        }
      }
    }
  }
  const report = (
    name: "POOL_AUDIT_HEALTH" | "POOL_USAGE_HEALTH" | "POOLS_OPERATOR_HEALTH",
    suffix = ""
  ) => {
    if (env[name] === undefined) {
      return;
    }
    const value = entry(name, path(name)) + suffix;
    const id = identity(value);
    // Renaming a report replaces the entry itself: if one exists it must be
    // a regular file, never a link, directory or device.
    const existing = linkStat(value);
    if (
      existing?.isFile() === false ||
      !portable.test(pathsNode.basename(value)) ||
      names(name, value).some((key) => reserved.has(key)) ||
      (id !== undefined && files.has(id))
    ) {
      throw refuse(
        `${name} must be a regular file of its own with a plain name (letters, digits, dot, dash, underscore), not another setting's file`,
        71
      );
    }
    reserve(name, value);
    if (name === "POOLS_OPERATOR_HEALTH" && !suffix) {
      for (const companion of operatorCompanions) {
        report(name, companion);
      }
    }
    return value;
  };
  return {
    ...(socket !== undefined &&
      env.POOLS_EXPECTED_INVENTORY_FILE !== undefined && {
        expectedInventoryFile: env.POOLS_EXPECTED_INVENTORY_FILE,
        watchAliasFile: env.POOL_WATCH_ALIAS_FILE,
        samplerDatabaseFile: env.POOLS_SAMPLER_DATABASE_URL_FILE,
      }),
    auditHealth: report("POOL_AUDIT_HEALTH"),
    usageHealth: report("POOL_USAGE_HEALTH"),
    ...(socket !== undefined &&
      env.POOLS_OPERATOR_HEALTH !== undefined && {
        operatorHealth: report("POOLS_OPERATOR_HEALTH"),
      }),
  };
};

const readConfig = (env: NodeJS.ProcessEnv, socket?: string) => {
  if (gatewayMode(env) !== "team") {
    throw refuse("GATEWAY_MODE must be team");
  }
  if (socket === undefined && env.POOL_DB_PAUSE_MS !== undefined) {
    throw refuse("POOL_DB_PAUSE_MS requires managed gateway startup");
  }
  const required = (name: Setting) => {
    const value = env[name];
    if (value === undefined || value.trim() === "") {
      throw refuse(
        `${name} is required`,
        name.endsWith("_FILE") || name.endsWith("_SOCKET") ? 71 : 70
      );
    }
    return value;
  };
  const amount = (name: Setting, fallback: number, max = 2_147_483_647) => {
    const text = env[name] ?? String(fallback);
    const value = Number(text);
    if (!integer.test(text) || !Number.isSafeInteger(value) || value > max) {
      throw refuse(`${name} must be a whole number from 1 to ${max}`);
    }
    return value;
  };
  const path = (name: Setting) => {
    const value = required(name);
    if (!pathsNode.isAbsolute(value)) {
      throw refuse(`${name} must be an absolute path`, 71);
    }
    return value;
  };
  const reports = healthReports(env, path, socket);
  const file = (name: Setting) => {
    const at = path(name);
    try {
      return readFileSync(at, "utf-8").trim();
    } catch {
      throw refuse(`${name} cannot be read`, 71);
    }
  };
  const secret = (name: Setting) => {
    const value = file(name);
    if (!hex.test(value)) {
      throw refuse(`${name} must hold 64 lowercase hex digits`, 72);
    }
    return Redacted.make(value);
  };
  const { host, port } = listener(env.POOL_LISTEN ?? "127.0.0.1:39870");
  const origin = required("POOL_CONSOLE_ORIGIN");
  const url = URL.parse(origin);
  const owner = file("POOL_OWNER_FILE");
  const pool = required("POOL_NAME");
  if (url?.protocol !== "https:" || url.origin !== origin) {
    throw refuse("POOL_CONSOLE_ORIGIN must be an https origin with no path");
  }
  if (!Schema.is(Schema.String.check(Schema.isUUID()))(owner)) {
    throw refuse("POOL_OWNER_FILE must hold a UUID", 72);
  }
  if (!/^[a-zA-Z0-9._-]{1,128}$/u.test(pool)) {
    throw refuse(
      "POOL_NAME must be 1 to 128 letters, digits, dots, dashes or underscores"
    );
  }
  const expectedBackend = required("POOL_SECRETS_BACKEND");
  if (!/^[a-z][a-z0-9-]{0,47}$/u.test(expectedBackend)) {
    throw refuse(
      "POOL_SECRETS_BACKEND must be a lowercase letter followed by up to 47 lowercase letters, digits or hyphens"
    );
  }
  const credentials = secret("POOL_PROXY_KEY_FILE");
  const routing = secret("POOL_ROUTING_KEY_FILE");
  if (Redacted.value(credentials) === Redacted.value(routing)) {
    throw refuse(
      "POOL_PROXY_KEY_FILE and POOL_ROUTING_KEY_FILE must differ",
      72
    );
  }
  const accounts = parseAccounts(file("POOL_ACCOUNTS_FILE"));
  const database = file("POOL_DATABASE_URL_FILE");
  let connection: URL | null;
  try {
    connection = URL.parse(database);
  } catch {
    throw refuse(
      "POOL_DATABASE_URL_FILE must hold a postgres URL with a host and a database",
      78
    );
  }
  if (
    !connection ||
    (connection.protocol !== "postgres:" &&
      connection.protocol !== "postgresql:") ||
    !connection.hostname ||
    connection.pathname.length <= 1
  ) {
    throw refuse(
      "POOL_DATABASE_URL_FILE must hold a postgres URL with a host and a database",
      78
    );
  }
  const ttlMs = amount("POOL_LEASE_MS", 30_000);
  const renewMs = amount("POOL_RENEW_MS", 5000);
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
    egress: egressOf(file("POOL_EGRESS_FILE")),
    ttlMs,
    renewMs,
    pauseMs: socket === undefined ? 0 : databasePauseMs(env, ttlMs, renewMs),
    // The slot drain deadline is strictly below two minutes.
    drainMs: amount("POOL_DRAIN_MS", 90_000, 119_999),
    totalMs: amount("POOL_TOTAL_MS", lifetime, lifetime),
    // Routing accepts evidence up to and including this operator limit.
    maxAgeMs: amount("POOL_MAX_AGE_MS", 120_000),
    maxQueue: amount("POOL_MAX_QUEUE", queuePlaces),
    maxWaitMs: amount("POOL_MAX_WAIT_MS", 5000, lifetime),
    pinMs: amount("POOL_PIN_MS", 300_000),
    tools: env.POOL_TOOLS === "enabled",
    reserve: {
      tokens: amount("POOL_OUTPUT_TOKENS", 16_384),
      micros: amount("POOL_ATTEMPT_MICROS", 1_000_000),
      basisPoints: amount("POOL_ATTEMPT_BPS", 100, 10_000),
    },
  };
};
// File errors can include paths and schema errors can include raw input, so
// only this module's own refusals pass through; anything else is generic.
export const teamConfig = (env: NodeJS.ProcessEnv) => {
  try {
    return readConfig(env);
  } catch (error) {
    throw error instanceof TeamConfigInvalidError ? error : refuse();
  }
};
export { TeamConfigInvalidError } from "./config-error.ts";
export type TeamConfig = Omit<ReturnType<typeof teamConfig>, "pauseMs"> & {
  readonly pauseMs?: number;
  readonly previous?: {
    readonly owner: string;
    readonly generation: number;
  } | null;
};

// A managed process has no personal mode or TCP listener. Reserve its
// socket path before any health report can replace a directory entry.
export const managedConfig = (
  env: NodeJS.ProcessEnv,
  reportRefusal?: ManagedStartupReporter
) => {
  try {
    const socket = env.POOLS_SOCKET;
    if (
      socket === undefined ||
      socket === "" ||
      !pathsNode.isAbsolute(socket)
    ) {
      throw refuse(undefined, 71);
    }
    if (env.GATEWAY_MODE !== undefined || env.POOL_LISTEN !== undefined) {
      throw refuse();
    }
    if (linkStat(socket) !== undefined) {
      throw refuse(undefined, 71);
    }
    const config = readConfig({ ...env, GATEWAY_MODE: "team" }, socket);
    const reserved = new Set(
      names("POOLS_SOCKET", entry("POOLS_SOCKET", socket))
    );
    if (
      [config.vaultSocket, config.socksSocket, config.proxySocket].some(
        (path) => names("POOLS_SOCKET", path).some((name) => reserved.has(name))
      )
    ) {
      throw refuse(undefined, 71);
    }
    return { ...config, socket };
  } catch (error) {
    if (error instanceof TeamConfigInvalidError) {
      reportRefusal?.(managedStartupCodeOf(error) ?? 70);
    }
    throw refuse();
  }
};
