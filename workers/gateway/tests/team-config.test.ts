import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  linkSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Schema } from "effect";
import {
  maxTeamRequestMs,
  settlementBudgetMs,
  flushAndSealBudgetMs,
} from "ledger/request-lifetime";
import { test } from "vitest";

import { settings } from "../src/settings.ts";
import {
  gatewayMode,
  managedConfig,
  TeamConfigInvalidError,
  teamConfig,
} from "../src/team/config.ts";
import { unresolvedDeadlineMs } from "../src/team/unresolved.ts";

test("the team report allows for settlement and delivery after transport stops", () => {
  assert.equal(settlementBudgetMs, 4 * unresolvedDeadlineMs);
  assert.equal(
    maxTeamRequestMs + settlementBudgetMs + flushAndSealBudgetMs,
    3_900_000
  );
});

test("personal streams retain their own 25 minute default and four hour limit", () => {
  const decode = Schema.decodeUnknownSync(settings.schema);
  assert.equal(decode({}).streamTotalMinutes, 25);
  assert.equal(decode({ streamTotalMinutes: 240 }).streamTotalMinutes, 240);
  assert.throws(() => decode({ streamTotalMinutes: 241 }));
});

for (const mode of [undefined, "personal", "team"]) {
  const env = mode === undefined ? {} : { GATEWAY_MODE: mode };
  test.each([
    ["GATEWAY_MANAGED_SOCKET", "/run/example.sock"],
    ["GATEWAY_MANAGED_LOCAL_UID", "123"],
    ["GATEWAY_MANAGED_PEER_UID", "456"],
    ["GATEWAY_MANAGED_PEER_GID", "789"],
  ] as const)(`${mode ?? "default"} mode refuses %s`, (setting, value) => {
    assert.throws(() => gatewayMode({ ...env, [setting]: value }));
    assert.throws(() => gatewayMode({ ...env, [setting]: "" }));
  });
}

test("personal is the default, team startup cannot silently fall back", () => {
  assert.equal(gatewayMode({}), "personal");
  assert.equal(gatewayMode({ POOL_SIZE: "1" }), "personal");
  assert.throws(() => gatewayMode({ POOL_LISTEN: "" }));
  for (const setting of [
    "POOL_TOOLS",
    "POOL_USAGE_HEALTH",
    "POOL_AUDIT_HEALTH",
    "POOL_SECRETS_BACKEND",
  ]) {
    assert.throws(() => gatewayMode({ [setting]: "" }));
    assert.throws(() =>
      gatewayMode({ GATEWAY_MODE: "personal", [setting]: "value" })
    );
  }
  assert.throws(() => gatewayMode({ ACCESS_PORT: "39871" }));
  assert.throws(() =>
    gatewayMode({ GATEWAY_MODE: "personal", POOL_PROXY_KEY_FILE: "/key" })
  );
  assert.equal(gatewayMode({ GATEWAY_MODE: "personal" }), "personal");
  assert.equal(gatewayMode({ GATEWAY_MODE: "team" }), "team");
  assert.throws(() => gatewayMode({ GATEWAY_MODE: "teams" }));
  assert.throws(() => gatewayMode({ POOL_NAME: "group" }));
  assert.throws(() => teamConfig({ GATEWAY_MODE: "team" }));
});

test("only explicit service slots can use paid capacity, with separate secrets and an exact HTTPS origin", () => {
  const dir = realpathSync.native(
    mkdtempSync(path.join(tmpdir(), "team-config-"))
  );
  const put = (value: string) => {
    const file = path.join(dir, randomUUID());
    writeFileSync(file, value, { mode: 0o600 });
    return file;
  };
  try {
    const key = randomBytes(32).toString("hex");
    const db = randomUUID();
    const env = {
      GATEWAY_MODE: "team",
      POOL_NAME: "group",
      POOL_SECRETS_BACKEND: "secrets-store",
      POOL_OWNER_FILE: put(randomUUID()),
      POOL_CONSOLE_ORIGIN: "https://example.com",
      POOL_DATABASE_URL_FILE: put(`postgres://role:${db}@127.0.0.1/db`),
      POOL_PROXY_KEY_FILE: put(key),
      POOL_ROUTING_KEY_FILE: put(randomBytes(32).toString("hex")),
      POOL_ACCOUNTS_FILE: put(
        JSON.stringify([
          { provider: "codex", account: "one" },
          { provider: "gemini-api", account: "two", service: true },
          {
            provider: "gemini-api",
            account: "three",
            service: true,
            inactive: true,
          },
        ])
      ),
      POOL_PROXY_SOCKET: path.join(dir, "proxy.sock"),
      POOL_VAULT_SOCKET: path.join(dir, "vault.sock"),
      POOL_SOCKS_SOCKET: path.join(dir, "socks.sock"),
      POOL_EGRESS_FILE: put(
        JSON.stringify({
          route: "test",
          port: 9876,
          hosts: ["example.com"],
          exits: { route: ["192.0.2.1"] },
        })
      ),
    };
    const config = teamConfig(env);
    assert.equal(
      teamConfig({ ...env, POOL_DRAIN_MS: "119999" }).drainMs,
      119_999
    );
    assert.throws(() => teamConfig({ ...env, POOL_DRAIN_MS: "120000" }));
    assert.equal(config.tools, false);
    for (const value of ["", "true", "ENABLED", "enabled ", "enabled"]) {
      assert.equal(
        teamConfig({ ...env, POOL_TOOLS: value }).tools,
        value === "enabled"
      );
    }
    const managedSocket = path.join(dir, "models.sock");
    const managed = {
      ...env,
      GATEWAY_MODE: undefined,
      POOLS_SOCKET: managedSocket,
    };
    for (const [index, read] of [
      (overrides: NodeJS.ProcessEnv) => teamConfig({ ...env, ...overrides }),
      (overrides: NodeJS.ProcessEnv) =>
        managedConfig({ ...managed, ...overrides }),
    ].entries()) {
      assert.equal(read({}).totalMs, maxTeamRequestMs);
      assert.equal(
        read({ POOL_MAX_WAIT_MS: String(maxTeamRequestMs) }).maxWaitMs,
        maxTeamRequestMs
      );
      assert.equal(
        read({ POOL_TOTAL_MS: String(maxTeamRequestMs) }).totalMs,
        maxTeamRequestMs
      );
      assert.equal(read({ POOL_TOTAL_MS: "1000" }).totalMs, 1000);
      for (const setting of ["POOL_TOTAL_MS", "POOL_MAX_WAIT_MS"]) {
        assert.throws(() => read({ [setting]: "3600001" }), {
          name: "TeamConfigInvalidError",
          message:
            index === 1
              ? "Invalid team gateway configuration"
              : `Invalid team gateway configuration: ${setting} must be a whole number from 1 to 3600000`,
        });
      }
    }
    assert.deepEqual(managedConfig(managed), {
      ...config,
      pauseMs: 10_000,
      socket: managedSocket,
    });
    const startupCode = (overrides: NodeJS.ProcessEnv) => {
      let code: number | undefined;
      let failure: unknown;
      try {
        managedConfig({ ...managed, ...overrides }, (value) => {
          code = value;
        });
      } catch (error) {
        failure = error;
      }
      assert.ok(failure instanceof TeamConfigInvalidError);
      assert.equal(failure.message, "Invalid team gateway configuration");
      return code;
    };
    assert.equal(startupCode({ POOL_NAME: "" }), 70);
    assert.equal(
      startupCode({ POOL_OWNER_FILE: path.join(dir, "missing") }),
      71
    );
    assert.equal(startupCode({ POOL_OWNER_FILE: put("not a UUID") }), 72);
    assert.equal(startupCode({ POOL_ROUTING_KEY_FILE: put("not a key") }), 72);
    assert.equal(
      startupCode({ POOL_DATABASE_URL_FILE: put("not a database URL") }),
      78
    );
    assert.equal(config.pauseMs, 0);
    assert.equal(
      managedConfig({ ...managed, POOL_DB_PAUSE_MS: "0" }).pauseMs,
      0
    );
    assert.equal(
      managedConfig({ ...managed, POOL_LEASE_MS: "60000" }).pauseMs,
      0
    );
    assert.equal(
      managedConfig({ ...managed, POOL_RENEW_MS: "6000" }).pauseMs,
      0
    );
    assert.throws(() =>
      managedConfig({
        ...managed,
        POOL_LEASE_MS: "60000",
        POOL_DB_PAUSE_MS: "10000",
      })
    );
    assert.throws(() => teamConfig({ ...env, POOL_DB_PAUSE_MS: "10000" }));
    for (const value of ["", "00", "1", "9999", "10001", " 0"]) {
      assert.throws(() =>
        managedConfig({ ...managed, POOL_DB_PAUSE_MS: value })
      );
    }
    assert.equal(
      managedConfig({ ...managed, POOL_DRAIN_MS: "119999" }).drainMs,
      119_999
    );
    for (const bad of [
      { POOL_DRAIN_MS: "120000" },
      { POOL_DRAIN_MS: "120001" },
      { POOL_LISTEN: "127.0.0.1:5000" },
      { GATEWAY_MODE: "team" },
      { POOLS_SOCKET: undefined },
      { POOLS_SOCKET: "relative" },
      { POOLS_SOCKET: env.POOL_OWNER_FILE },
      { POOLS_SOCKET: env.POOL_VAULT_SOCKET },
      { POOL_USAGE_HEALTH: managedSocket },
      { POOLS_SOCKET: path.join(dir, "VAULT.sock") },
      { POOL_AUDIT_HEALTH: path.join(dir, "MODELS.sock") },
    ]) {
      assert.throws(
        () => managedConfig({ ...managed, ...bad }),
        /Invalid team gateway configuration/u
      );
    }

    const operator = path.join(dir, "operator.json");
    assert.equal(
      managedConfig({ ...managed, POOLS_OPERATOR_HEALTH: operator })
        .operatorHealth,
      operator
    );
    for (const conflict of [
      { POOL_USAGE_HEALTH: operator },
      { POOL_USAGE_HEALTH: `${operator}.availability` },
      { POOL_USAGE_HEALTH: `${operator}.usage-shape` },
      { POOL_AUDIT_HEALTH: `${operator}.secret-store` },
      { POOL_USAGE_HEALTH: `${operator}.missed` },
      { POOL_USAGE_HEALTH: `${operator}.accounts-out` },
      { POOL_SUPERVISION_FILE: `${operator}.usage-shape` },
      { POOLS_SOCKET: `${operator}.usage-shape` },
      { POOL_AUDIT_HEALTH: `${operator}.AVAILABILITY` },
      { POOL_SUPERVISION_FILE: `${operator}.availability` },
      { POOLS_SOCKET: `${operator}.availability` },
      { POOL_AUDIT_HEALTH: operator },
      { POOLS_SOCKET: operator },
      { POOL_SUPERVISION_FILE: operator },
      { POOL_WATCH_ALIAS_FILE: operator },
      { POOLS_OPERATOR_HEALTH: env.POOL_OWNER_FILE },
      { POOLS_OPERATOR_HEALTH: "operator.json" },
    ]) {
      assert.throws(
        () =>
          managedConfig({
            ...managed,
            POOLS_OPERATOR_HEALTH: operator,
            ...conflict,
          }),
        TeamConfigInvalidError
      );
    }

    const captureDir = path.join(dir, "captures");
    const nested = path.join(captureDir, "hour");
    const captureAlias = path.join(dir, "hour-alias");
    mkdirSync(nested, { recursive: true });
    symlinkSync(nested, captureAlias, "dir");
    const signing = put(randomUUID());
    const secondName = path.join(dir, "same-key");
    linkSync(signing, secondName);
    const sampler = put(randomUUID());
    const expected = {
      ...managed,
      POOL_WATCH_ALIAS_FILE: put(randomUUID()),
      POOLS_EXPECTED_INVENTORY_FILE: signing,
      POOLS_SAMPLER_DATABASE_URL_FILE: sampler,
    };
    const alternate = path.join(dir, "linked-inputs");
    symlinkSync(dir, alternate, "dir");
    assert.equal(
      managedConfig(expected).watchAliasFile,
      expected.POOL_WATCH_ALIAS_FILE
    );
    for (const setting of [
      "POOLS_EXPECTED_INVENTORY_FILE",
      "POOL_WATCH_ALIAS_FILE",
      "POOLS_SAMPLER_DATABASE_URL_FILE",
    ] as const) {
      const alias = path.join(alternate, path.basename(expected[setting]));
      assert.equal(realpathSync(alias), expected[setting]);
      assert.throws(
        () => managedConfig({ ...expected, [setting]: alias }),
        TeamConfigInvalidError
      );
    }
    assert.equal(managedConfig(expected).samplerDatabaseFile, sampler);
    assert.equal(managedConfig(expected).expectedInventoryFile, signing);
    for (const output of [
      { POOLS_OPERATOR_HEALTH: secondName },
      { POOL_USAGE_HEALTH: secondName },
      { POOL_AUDIT_HEALTH: signing },
      { POOL_PROXY_SOCKET: signing },
      { POOLS_EXPECTED_INVENTORY_FILE: managedSocket },
      { POOLS_EXPECTED_INVENTORY_FILE: "relative" },
      { POOL_WATCH_ALIAS_FILE: secondName },
      { POOLS_SAMPLER_DATABASE_URL_FILE: secondName },
      { POOLS_SAMPLER_DATABASE_URL_FILE: "relative" },
      { POOL_WATCH_ALIAS_FILE: sampler },
      { POOL_AUDIT_HEALTH: sampler },
      { POOL_PROXY_SOCKET: sampler },
    ]) {
      assert.throws(
        () => managedConfig({ ...expected, ...output }),
        TeamConfigInvalidError
      );
    }
    const capture = {
      ...managed,
      POOLS_CAPTURE_DIR: captureDir,
      POOLS_CAPTURE_KEY_FILE: signing,
    };
    assert.equal(managedConfig(capture).socket, managedSocket);
    for (const output of [
      { POOLS_CAPTURE_DIR: undefined, POOL_USAGE_HEALTH: signing },
      { POOLS_CAPTURE_DIR: path.relative(process.cwd(), captureDir) },
      { POOLS_CAPTURE_DIR: captureAlias },
      { POOLS_CAPTURE_DIR: `${captureAlias}/..` },
      { POOLS_CAPTURE_KEY_FILE: path.relative(process.cwd(), signing) },
      { POOLS_CAPTURE_KEY_FILE: undefined },
      { POOLS_EXPECTED_INVENTORY_FILE: path.join(nested, "draft") },
      { POOL_USAGE_HEALTH: signing },
      { POOL_USAGE_HEALTH: secondName },
      {
        POOL_AUDIT_HEALTH: path.join(dir, path.basename(signing).toUpperCase()),
      },
      { POOLS_OPERATOR_HEALTH: path.join(captureDir, "challenge") },
      { POOL_AUDIT_HEALTH: path.join(captureDir, "challenge") },
      { POOL_USAGE_HEALTH: path.join(captureAlias, "arm") },
      { POOLS_SOCKET: path.join(nested, "reset") },
      { POOL_SOCKS_SOCKET: path.join(captureAlias, "pin") },
    ]) {
      assert.throws(
        () => managedConfig({ ...capture, ...output }),
        TeamConfigInvalidError
      );
    }
    assert.equal(config.expectedBackend, "secrets-store");
    for (const backend of [
      undefined,
      "",
      " ",
      "bad/name",
      "UPPER",
      "x".repeat(49),
    ]) {
      assert.throws(() =>
        teamConfig({ ...env, POOL_SECRETS_BACKEND: backend })
      );
    }
    assert.equal(config.auditHealth, undefined);
    assert.equal(config.usageHealth, undefined);
    const reports = {
      POOL_AUDIT_HEALTH: path.join(dir, "audit"),
      POOL_USAGE_HEALTH: path.join(dir, "usage"),
    };
    const alias = path.join(dir, "alias");
    symlinkSync(dir, alias, "dir");
    const linkedKey = path.join(dir, "linked-key");
    symlinkSync(env.POOL_ROUTING_KEY_FILE, linkedKey);
    const adminKey = put("audit");
    const reported = teamConfig({ ...env, ...reports });
    assert.equal(reported.auditHealth, reports.POOL_AUDIT_HEALTH);
    assert.equal(reported.usageHealth, reports.POOL_USAGE_HEALTH);
    // Another spelling of a reserved file, which a case-insensitive filesystem
    // resolves to it, and a hard link to it are the same file to rename.
    const routingKey = env.POOL_ROUTING_KEY_FILE;
    const lettered = path.join(dir, "reserved-routing-key");
    writeFileSync(lettered, readFileSync(routingKey), { mode: 0o600 });
    const withLettered = {
      ...env,
      ...reports,
      POOL_ROUTING_KEY_FILE: lettered,
    };
    assert.equal(
      teamConfig(withLettered).auditHealth,
      reports.POOL_AUDIT_HEALTH
    );
    const respelled = path.join(dir, "RESERVED-Routing-KEY");
    // Sockets not created yet whose names fold to a portable report name:
    // a ligature, capital sharp s and an invisible character.
    const sockets = {
      ligature: path.join(dir, "\uFB00.sock"),
      sharp: path.join(dir, "stra\u1E9Ee.sock"),
      invisible: path.join(dir, "sum\u200Bmary.sock"),
    };
    for (const socket of Object.values(sockets)) {
      assert.equal(
        teamConfig({ ...env, ...reports, POOL_VAULT_SOCKET: socket })
          .auditHealth,
        reports.POOL_AUDIT_HEALTH
      );
    }
    // A link in a socket's place that leads nowhere yet could lead to a report.
    const danglingSocket = path.join(dir, "dangling.sock");
    symlinkSync(path.join(dir, "later-report"), danglingSocket);
    const notDirectory = put("plain file");
    // A socket reached through a link reserves the link's target too, which
    // a case-sensitive filesystem tells apart from its respelling by name only.
    const socketTarget = path.join(dir, "socket-target");
    writeFileSync(socketTarget, "socket target", { mode: 0o600 });
    const linkedSocket = path.join(dir, "linked.sock");
    symlinkSync(socketTarget, linkedSocket);
    assert.equal(
      teamConfig({ ...env, ...reports, POOL_VAULT_SOCKET: linkedSocket })
        .auditHealth,
      reports.POOL_AUDIT_HEALTH
    );
    // A report never replaces a directory, or a link an input is reached by.
    const sub = path.join(dir, "sub");
    mkdirSync(sub);
    const parentLink = path.join(dir, "parent");
    symlinkSync(sub, parentLink, "dir");
    const hardLink = path.join(dir, "hard-link");
    linkSync(routingKey, hardLink);
    for (const invalid of [
      { POOL_ROUTING_KEY_FILE: lettered, POOL_AUDIT_HEALTH: respelled },
      { POOL_USAGE_HEALTH: hardLink },
      {
        POOL_AUDIT_HEALTH: path.join(dir, "report"),
        POOL_USAGE_HEALTH: path.join(dir, "REPORT"),
      },
      {
        POOL_VAULT_SOCKET: sockets.ligature,
        POOL_AUDIT_HEALTH: path.join(dir, "FF.sock"),
      },
      {
        POOL_VAULT_SOCKET: sockets.sharp,
        POOL_AUDIT_HEALTH: path.join(dir, "STRASSE.sock"),
      },
      {
        POOL_VAULT_SOCKET: sockets.invisible,
        POOL_AUDIT_HEALTH: path.join(dir, "summary.sock"),
      },
      { POOL_VAULT_SOCKET: danglingSocket },
      {
        POOL_VAULT_SOCKET: linkedSocket,
        POOL_AUDIT_HEALTH: path.join(
          path.dirname(socketTarget),
          path.basename(socketTarget).toUpperCase()
        ),
      },
      {
        POOL_VAULT_SOCKET: path.join(parentLink, "live.sock"),
        POOL_AUDIT_HEALTH: parentLink,
      },
      { POOL_USAGE_HEALTH: sub },
      // A device is never a report, even one a rename could replace.
      { POOL_AUDIT_HEALTH: "/dev/null" },
      { POOL_USAGE_HEALTH: path.join(notDirectory, "report") },
      // A report name must be portable: these names are refused outright.
      { POOL_USAGE_HEALTH: path.join(dir, "\u1FB3\u0301") },
      { POOL_AUDIT_HEALTH: path.join(dir, "\u039F\u03A3") },
      { EVENTS_ADMIN_KEY_FILE: adminKey, POOL_USAGE_HEALTH: adminKey },
      { POOL_AUDIT_HEALTH: "relative" },
      { POOL_USAGE_HEALTH: "" },
      { POOL_USAGE_HEALTH: "/" },
      { POOL_AUDIT_HEALTH: env.POOL_ROUTING_KEY_FILE },
      { POOL_USAGE_HEALTH: env.POOL_VAULT_SOCKET },
      { POOL_USAGE_HEALTH: `${dir}/alias/../${path.basename(dir)}/audit` },
      { POOL_USAGE_HEALTH: path.join(alias, "audit") },
      { POOL_USAGE_HEALTH: path.join(alias, "vault.sock") },
      {
        POOL_USAGE_HEALTH: path.join(
          alias,
          path.basename(env.POOL_PROXY_KEY_FILE)
        ),
      },
      {
        POOL_ROUTING_KEY_FILE: linkedKey,
        POOL_USAGE_HEALTH: env.POOL_ROUTING_KEY_FILE,
      },
      { POOL_ROUTING_KEY_FILE: linkedKey, POOL_USAGE_HEALTH: linkedKey },
    ]) {
      assert.throws(
        () => teamConfig({ ...env, ...reports, ...invalid }),
        (thrown) =>
          thrown instanceof TeamConfigInvalidError &&
          !thrown.message.includes(dir) &&
          !thrown.message.includes(path.basename(dir))
      );
    }
    for (const database of [
      "postgres://",
      "postgres:///db",
      "postgresql://127.0.0.1/",
    ]) {
      assert.throws(() =>
        teamConfig({ ...env, POOL_DATABASE_URL_FILE: put(database) })
      );
    }
    assert.equal(teamConfig({ ...env, POOL_LISTEN: "[::1]:3344" }).host, "::1");
    for (const listen of [
      "[::1:3344",
      "127.0.0.1:1e3",
      "127.0.0.1:65536",
      "localhost:3000",
    ]) {
      assert.throws(() => teamConfig({ ...env, POOL_LISTEN: listen }));
    }
    for (const file of [put(key), path.join(dir, key)]) {
      assert.throws(
        () => teamConfig({ ...env, POOL_ACCOUNTS_FILE: file }),
        (thrown) =>
          thrown instanceof TeamConfigInvalidError &&
          !thrown.message.includes(key) &&
          !thrown.message.includes(dir)
      );
    }
    assert.throws(() => teamConfig({ ...env, GATEWAY_MODE: "personal" }));
    assert.deepEqual(config.serviceAccounts, ["two"]);
    assert.deepEqual(config.inactiveAccounts, ["three"]);
    assert.deepEqual(config.accounts, ["one", "two", "three"]);
    assert.throws(() =>
      teamConfig({
        ...env,
        POOL_ACCOUNTS_FILE: put(
          JSON.stringify([
            { account: "one", provider: "codex", inactive: true },
          ])
        ),
      })
    );
    assert.equal(config.tools, false);
    assert.ok(!JSON.stringify(config).includes(key));
    assert.ok(!JSON.stringify(config).includes(db));
    assert.throws(() =>
      teamConfig({ ...env, POOL_CONSOLE_ORIGIN: "https://example.com/path" })
    );
    assert.throws(() =>
      teamConfig({ ...env, POOL_ROUTING_KEY_FILE: env.POOL_PROXY_KEY_FILE })
    );
    assert.throws(() =>
      teamConfig({
        ...env,
        POOL_ACCOUNTS_FILE: put(
          JSON.stringify([{ provider: "gemini-api", account: "two" }])
        ),
      })
    );
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("a refused team configuration names the setting or slot, never a value or path", () => {
  const dir = realpathSync.native(
    mkdtempSync(path.join(tmpdir(), "team-config-named-"))
  );
  const put = (value: string) => {
    const file = path.join(dir, randomUUID());
    writeFileSync(file, value, { mode: 0o600 });
    return file;
  };
  try {
    const pasted = randomBytes(32).toString("hex");
    const slots = (value: readonly object[]) => put(JSON.stringify(value));
    const env = {
      GATEWAY_MODE: "team",
      POOL_NAME: "group",
      POOL_SECRETS_BACKEND: "secrets-store",
      POOL_OWNER_FILE: put(randomUUID()),
      POOL_CONSOLE_ORIGIN: "https://example.com",
      POOL_DATABASE_URL_FILE: put("postgres://role@127.0.0.1/db"),
      POOL_PROXY_KEY_FILE: put(randomBytes(32).toString("hex")),
      POOL_ROUTING_KEY_FILE: put(randomBytes(32).toString("hex")),
      POOL_ACCOUNTS_FILE: slots([{ provider: "codex", account: "one" }]),
      POOL_PROXY_SOCKET: path.join(dir, "proxy.sock"),
      POOL_VAULT_SOCKET: path.join(dir, "vault.sock"),
      POOL_SOCKS_SOCKET: path.join(dir, "socks.sock"),
      POOL_EGRESS_FILE: put(
        JSON.stringify({ route: "r", port: 1, hosts: [], exits: {} })
      ),
    };
    assert.equal(teamConfig(env).pool, "group");
    const cases: [Record<string, string>, string][] = [
      [
        { POOL_ACCOUNTS_FILE: slots([{ provider: "codex", account: pasted }]) },
        "POOL_ACCOUNTS_FILE: slot 1: account must be",
      ],
      [
        {
          POOL_ACCOUNTS_FILE: put(
            `[{"provider":"codex","account":"one","note":"${pasted}"`
          ),
        },
        "POOL_ACCOUNTS_FILE must be a JSON array",
      ],
      [
        {
          POOL_ACCOUNTS_FILE: slots([
            { provider: "codex", account: "one" },
            { provider: "codex", account: "one" },
          ]),
        },
        'POOL_ACCOUNTS_FILE: slot "one": account appears more than once',
      ],
      [
        {
          POOL_ACCOUNTS_FILE: slots([
            { provider: "gemini-api", account: "two" },
          ]),
        },
        'slot "two": a gemini-api slot must be a service slot, and only it',
      ],
      [
        {
          POOL_ACCOUNTS_FILE: slots([
            { provider: "codex", account: "one", inactive: true },
          ]),
        },
        'slot "one": only a service slot can be inactive',
      ],
      [{ POOL_ACCOUNTS_FILE: slots([]) }, "POOL_ACCOUNTS_FILE lists no slots"],
      [
        { POOL_PROXY_KEY_FILE: put(`${pasted}\nextra`) },
        "POOL_PROXY_KEY_FILE must hold 64 lowercase hex digits",
      ],
      [
        { POOL_ROUTING_KEY_FILE: env.POOL_PROXY_KEY_FILE },
        "POOL_PROXY_KEY_FILE and POOL_ROUTING_KEY_FILE must differ",
      ],
      [
        { POOL_OWNER_FILE: path.join(dir, "missing") },
        "POOL_OWNER_FILE cannot be read",
      ],
      [
        { POOL_VAULT_SOCKET: "relative.sock" },
        "POOL_VAULT_SOCKET must be an absolute path",
      ],
      [{ POOL_NAME: "" }, "POOL_NAME is required"],
      [
        {
          POOL_AUDIT_HEALTH: path.join(dir, "audit"),
          POOL_PROXY_SOCKET: `${path.join(dir, "socket")}/`,
        },
        "POOL_PROXY_SOCKET must name a file, not a directory",
      ],
      [
        {
          POOL_AUDIT_HEALTH: path.join(dir, "audit"),
          POOL_PROXY_SOCKET: path.join(put("plain"), "proxy.sock"),
        },
        "POOL_PROXY_SOCKET must be inside an existing folder",
      ],
      [
        { POOL_LEASE_MS: "0" },
        "POOL_LEASE_MS must be a whole number from 1 to 2147483647",
      ],
      [
        { POOL_CONSOLE_ORIGIN: "https://example.com/path" },
        "POOL_CONSOLE_ORIGIN must be an https origin with no path",
      ],
      [
        {
          POOL_DATABASE_URL_FILE: put(
            `postgres://127.0.0.1?password=${pasted}`
          ),
        },
        "POOL_DATABASE_URL_FILE must hold a postgres URL",
      ],
      [
        { POOL_EGRESS_FILE: put(`{"route":"${pasted}"}`) },
        "POOL_EGRESS_FILE must be JSON with route, port, exits and hosts",
      ],
    ];
    for (const [change, want] of cases) {
      assert.throws(
        () => teamConfig({ ...env, ...change }),
        (thrown) =>
          thrown instanceof TeamConfigInvalidError &&
          thrown.message.startsWith("Invalid team gateway configuration: ") &&
          thrown.message.includes(want) &&
          !thrown.message.includes(pasted) &&
          !thrown.message.includes(dir),
        want
      );
    }
    assert.throws(
      () => gatewayMode({ POOL_PROXY_KEY_FILE: "/key" }),
      (thrown) =>
        thrown instanceof TeamConfigInvalidError &&
        thrown.message.includes("POOL_PROXY_KEY_FILE is set") &&
        !thrown.message.includes("/key")
    );
    assert.equal(gatewayMode({}), "personal");
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
