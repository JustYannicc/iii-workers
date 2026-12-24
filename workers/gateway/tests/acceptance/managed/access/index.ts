// Synthetic issuer and SCIM directory for the managed identity acceptance run.
// Access is the real worker. Device start, poll and key issuance all go through
// the managed socket so the run covers the merged relay too.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { PgClient } from "@effect/sql-pg";
import { boundAccessClient } from "access/client";
import { issuer } from "access/testing";
import { Effect, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { lookup } from "iii-effect-adapters/generation";
import { privateSql } from "iii-effect-adapters/private-sql";

import { freePort } from "../../../../../../scripts/engine-process.ts";
import { start as startProcess } from "../processes.ts";
import type { Owned } from "../processes.ts";
import { directory, ADMIN_GROUP, policyGroup, TEAM_ROWS } from "./directory.ts";
import { field, post } from "./http.ts";

export interface AccessOptions {
  readonly runDir: string;
  readonly personal: boolean;
  readonly scope: AsyncDisposableStack;
  readonly database: { readonly url: string; readonly statementLog?: string };
  readonly lease: { readonly pool: string; readonly ownerFile: string };
  readonly engineUrl: string;
  readonly log: (line: string) => void;
  readonly onIssued?: (secret: string) => void;
}

export interface DeviceLogin {
  readonly key: string;
  readonly session: string;
  readonly credential: string;
}

export interface AccessHarness {
  readonly kind: "real";
  readonly port: number;
  readonly bind: (socket: string) => Promise<void>;
  readonly deviceLogin: (subject: string, team: string) => Promise<DeviceLogin>;
  readonly signIn: (member: {
    subject: string;
    team: string;
  }) => Promise<string>;
  readonly addAdmin: (subject: string, team: string) => Promise<void>;
  readonly adminSignIn: (subject: string, team: string) => Promise<string>;
  readonly revokeKey: (session: string, credential: string) => Promise<void>;
  readonly move: (subject: string, team: string) => Promise<void>;
  readonly remove: (subject: string) => Promise<void>;
  readonly directoryReads: (
    during: () => Promise<void>
  ) => Promise<{ external: number; store: number | undefined }>;
}

const repo = path.resolve(import.meta.dirname, "../../../../../..");
const accessFolder = path.join(repo, "workers/access");
const lockedStatement =
  /LOG: {2}(?:statement|execute [^:]*): SELECT document,issuer,fingerprint FROM access_directory WHERE singleton FOR UPDATE$/u;

const between = (log: string, open: string, close: string) => {
  const start = log.indexOf(open);
  const end = log.indexOf(close, start);
  return start === -1 || end === -1 ? undefined : log.slice(start, end);
};

const object = (value: Schema.JsonObject | undefined) => {
  assert.ok(value !== undefined, "managed route returned an empty body");
  return value;
};

const ok = (
  status: number,
  value: Schema.JsonObject | undefined,
  route: string
) => {
  assert.equal(status, 200, `${route} refused with ${status}`);
  return object(value);
};

export const startAccess = async (
  options: AccessOptions
): Promise<AccessHarness> => {
  const idp = await issuer();
  options.scope.defer(() => {
    idp.close();
  });
  const scim = randomBytes(32).toString("base64url");
  options.onIssued?.(scim);
  const apiPort = await freePort([]);
  const scimPort = await freePort([apiPort]);
  const config = path.join(options.runDir, "access-config.json");
  const teams = TEAM_ROWS.map((team) => ({
    group: policyGroup(`pool-team-${team}`),
    team,
  }));
  writeFileSync(
    config,
    JSON.stringify({
      databaseUrl: options.database.url,
      scimDigest: createHash("sha256").update(scim).digest("hex"),
      policy: {
        ...idp.oidc,
        teams: options.personal ? [] : teams,
        admins: options.personal ? [] : [ADMIN_GROUP],
        toolsOnly: [],
        entitlements: [],
        maxConcurrent: 3,
        staticPerMinute: 60,
      },
    }),
    { mode: 0o600 }
  );

  const { move, ensureAdmin, remove } = directory(scimPort, scim);
  let relaySocket: string | undefined;
  let accessProcess: Owned | undefined;

  const boundSocket = () => {
    assert.ok(
      relaySocket !== undefined,
      "Access fixture is not bound to Pools"
    );
    return relaySocket;
  };

  const relay = async (
    route: string,
    body: Schema.JsonObject,
    bearer?: string
  ) => await post(boundSocket(), route, body, bearer);

  const deviceLogin = async (
    subject: string,
    team: string
  ): Promise<DeviceLogin> => {
    await move(subject, team);
    const started = await relay("/access/v1/device/start", {});
    const begun = ok(started.status, started.body, "/access/v1/device/start");
    const userCode = field(begun, "userCode");
    const deviceCode = field(begun, "deviceCode");
    options.onIssued?.(userCode);
    options.onIssued?.(deviceCode);
    const { interval, expiresIn } = begun;
    assert.ok(Schema.is(Schema.Int)(interval) && interval > 0);
    assert.ok(Schema.is(Schema.Int)(expiresIn) && expiresIn > interval);
    idp.approve(userCode, subject);
    const deadline = Date.now() + expiresIn * 1000;
    let pollInterval = interval;
    await delay(interval * 1000 + 50);
    const poll = async (): Promise<Schema.JsonObject> => {
      const answer = await relay("/access/v1/device/poll", { deviceCode });
      if (answer.status === 200) {
        return object(answer.body);
      }
      const code = field(answer.body, "error");
      assert.equal(answer.status, 400);
      assert.ok(
        code === "slow_down" || code === "authorization_pending",
        `device poll refused with ${code}`
      );
      if (code === "slow_down") {
        pollInterval += 5;
      }
      assert.ok(
        Date.now() + pollInterval * 1000 < deadline,
        "device sign-in expired"
      );
      await delay(pollInterval * 1000 + 50);
      return await poll();
    };
    const loggedIn = await poll();
    const session = field(loggedIn, "session");
    const issueReply = await relay(
      "/access/v1/keys/issue",
      { kind: "short", includeCredential: true },
      session
    );
    const issued = ok(
      issueReply.status,
      issueReply.body,
      "/access/v1/keys/issue"
    );
    const key = field(issued, "key");
    const credential = field(issued, "credential");
    options.onIssued?.(session);
    options.onIssued?.(key);
    // Access retains this credential id in its audit. Only the key and session are secret.
    return { key, session, credential };
  };

  const adminSignIn = async (subject: string, team: string) => {
    await ensureAdmin(subject, team);
    const codeVerifier = randomBytes(32).toString("base64url");
    const codeChallenge = createHash("sha256")
      .update(codeVerifier)
      .digest("base64url");
    const startReply = await relay("/access/v1/admin/start", {
      redirectUri: "http://127.0.0.1:54321/callback",
      codeChallenge,
    });
    const begun = ok(
      startReply.status,
      startReply.body,
      "/access/v1/admin/start"
    );
    const authorization = idp.authorize(field(begun, "url"), subject);
    options.onIssued?.(authorization.state);
    options.onIssued?.(authorization.code);
    const completeReply = await relay("/access/v1/admin/complete", {
      state: authorization.state,
      code: authorization.code,
      codeVerifier,
    });
    const completed = ok(
      completeReply.status,
      completeReply.body,
      "/access/v1/admin/complete"
    );
    const session = field(completed, "session");
    options.onIssued?.(session);
    return session;
  };

  const revokeKey = async (session: string, credential: string) => {
    const answer = await relay(
      "/access/v1/keys/revoke",
      { credential },
      session
    );
    const body = ok(answer.status, answer.body, "/access/v1/keys/revoke");
    assert.equal(body.revoked, true);
  };

  const bind = async (socket: string) => {
    relaySocket = socket;
    if (accessProcess?.running() === true) {
      await accessProcess.stop();
    }
    const owner = readFileSync(options.lease.ownerFile, "utf-8").trim();
    const token = await Effect.runPromise(
      lookup(options.lease.pool, owner).pipe(
        Effect.provide(
          PgClient.layer({ url: Redacted.make(options.database.url) })
        ),
        privateSql
      )
    );
    accessProcess = await startProcess(
      "access-worker",
      ["src/index.ts", options.runDir],
      {
        cwd: accessFolder,
        env: {
          ACCESS_CONFIG_FILE: config,
          POOL_OWNER_FILE: options.lease.ownerFile,
          POOL_NAME: options.lease.pool,
          ACCESS_PORT: String(apiPort),
          ACCESS_SCIM_PORT: String(scimPort),
          III_URL: options.engineUrl,
          NODE_EXTRA_CA_CERTS: idp.caFile,
          PATH: process.env.PATH,
          HOME: process.env.HOME,
        },
        log: path.join(options.runDir, "access-worker.log"),
      }
    );
    const client = boundAccessClient(apiPort, token);
    const started = Date.now();
    const ready = async (): Promise<void> => {
      if (await client.ready()) {
        return;
      }
      assert.ok(
        accessProcess?.running() === true,
        "Access stopped while starting"
      );
      assert.ok(Date.now() - started < 30_000, "Access did not become ready");
      await delay(200);
      await ready();
    };
    await ready();
    options.log(`real Access bound to the pool lease on 127.0.0.1:${apiPort}`);
  };

  const directoryReads = async (during: () => Promise<void>) => {
    const { statementLog } = options.database;
    const external = idp.requests();
    const open = `access-window-open-${randomUUID()}`;
    const close = `access-window-close-${randomUUID()}`;
    if (statementLog !== undefined) {
      await mark(open);
    }
    await during();
    const externalReads = idp.requests() - external;
    if (statementLog === undefined) {
      return { external: externalReads, store: undefined };
    }
    await mark(close);
    const deadline = Date.now() + 5000;
    const window = async (): Promise<string> => {
      const found = between(readFileSync(statementLog, "utf-8"), open, close);
      if (found !== undefined) {
        return found;
      }
      assert.ok(Date.now() < deadline, "statement log did not catch up");
      await delay(50);
      return await window();
    };
    const found = await window();
    return {
      external: externalReads,
      store: found.split("\n").filter((line) => lockedStatement.test(line))
        .length,
    };
  };

  const pg = PgClient.layer({ url: Redacted.make(options.database.url) });
  const mark = async (marker: string) => {
    await Effect.runPromise(
      Effect.gen(function* markLog() {
        const sql = yield* SqlClient.SqlClient;
        yield* sql.unsafe(`SELECT '${marker}' AS marker`);
      }).pipe(Effect.provide(pg), privateSql)
    );
  };

  return {
    kind: "real",
    port: apiPort,
    bind,
    deviceLogin,
    signIn: async ({ subject, team }) => {
      const login = await deviceLogin(subject, team);
      return login.key;
    },
    addAdmin: ensureAdmin,
    adminSignIn,
    revokeKey,
    move,
    remove,
    directoryReads,
  };
};
