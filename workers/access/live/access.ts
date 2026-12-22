// Run with a running worktree scratch engine and a fresh loopback PostgreSQL database.
import "iii-effect/private";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { PgClient } from "@effect/sql-pg";
import { Effect, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";
import {
  acquire,
  check as checkLease,
  createLeaseTable,
  release,
} from "iii-effect-adapters/generation";
import { privateSql, PrivateSqlError } from "iii-effect-adapters/private-sql";

import { freePort } from "../../../scripts/engine-process.ts";
import {
  accessClient,
  boundAccessClient,
  isAccessDenied,
  isAccessForbidden,
  isAccessKeyMissing,
  isAccessOutcomeUnknown,
  isAccessRateLimited,
  AccessVerificationError,
} from "../src/client.ts";
import type { AccessPath } from "../src/client.ts";
import { accessProviderForOwner } from "../src/gateway-provider.ts";
import { digest, manage, secret } from "../src/keys.ts";
import { enrollment } from "../src/queries.ts";
import { store } from "../src/store.ts";
import { issuer } from "../src/testing.ts";
import { SettingsSchema } from "../src/trust.ts";
import { checkDailyCall, dailyProof } from "./daily.ts";
import { field, provisioning } from "./provisioning.ts";
import { toolsClaims } from "./tools.ts";

const port = Number(process.env.ACCESS_TEST_PORT);
const password = process.env.ACCESS_TEST_PASSWORD;
assert.ok(
  password !== undefined &&
    password.length > 0 &&
    Number.isInteger(port) &&
    port > 1024 &&
    port !== 5432 &&
    port <= 65_535
);
// The disposable server's statement log (log_statement=all, no parameter values).
const statementLog = process.env.ACCESS_TEST_STATEMENT_LOG;
assert.ok(statementLog !== undefined && path.isAbsolute(statementLog));
// The log_statement line itself, never a duration or bind line repeating it.
const lockedRead =
  /LOG: {2}(?:statement|execute [^:]*): SELECT document,issuer,fingerprint FROM access_directory WHERE singleton FOR UPDATE$/u;
const databaseUrl = `postgresql://postgres:${encodeURIComponent(password)}@127.0.0.1:${port}/postgres`;
const pg = PgClient.layer({ url: Redacted.make(databaseUrl) });
const owner = randomUUID();
const pool = randomUUID();
const initialize = Effect.gen(function* initialize() {
  const sql = yield* SqlClient.SqlClient;
  assert.deepEqual(
    yield* sql`SELECT tablename FROM pg_tables WHERE schemaname='public'`,
    []
  );
  // The read count and the secret sweep rely on statement logging without values.
  const [settings] = yield* sql<{
    statements: string;
    parameters: string;
  }>`SELECT current_setting('log_statement') AS statements, current_setting('log_parameter_max_length') AS parameters`;
  assert.deepEqual(settings, { statements: "all", parameters: "0" });
  yield* createLeaseTable;
  return yield* acquire(pool, owner, 180_000);
});
const token = await Effect.runPromise(
  initialize.pipe(Effect.provide(pg), privateSql)
);
// Counts the locked directory reads `during` causes, between two marker
// statements, once the closing marker is in the log.
const mark = async (marker: string) => {
  await Effect.runPromise(
    Effect.gen(function* markLog() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql.unsafe(`SELECT '${marker}' AS marker`);
    }).pipe(Effect.provide(pg), privateSql)
  );
};
const logWindow = async (
  open: string,
  close: string,
  deadline = Date.now() + 5000
): Promise<string> => {
  const log = readFileSync(statementLog, "utf-8");
  const start = log.indexOf(open);
  const end = log.indexOf(close, start);
  if (start !== -1 && end !== -1) {
    return log.slice(start, end);
  }
  assert.ok(Date.now() < deadline, "statement log did not catch up");
  await delay(50);
  return await logWindow(open, close, deadline);
};
const storeReads = async (during: () => Promise<void>) => {
  const open = `access-window-open-${randomUUID()}`;
  const close = `access-window-close-${randomUUID()}`;
  await mark(open);
  await during();
  await mark(close);
  const window = await logWindow(open, close);
  return window.split("\n").filter((line) => lockedRead.test(line)).length;
};
const folder = mkdtempSync(path.join(tmpdir(), "access-test-"));
const idp = await issuer();
const scim = secret();
const apiPort = await freePort([]);
const scimPort = await freePort([apiPort]);
const file = path.join(folder, "config");
const ownerFile = path.join(folder, "owner");
const subject = randomUUID();
const grant = {
  provider: "lab",
  organization: "org",
  workspace: "workspace",
  project: "project",
  product: "product",
  group: "staff",
  expiresAt: Date.now() + 180_000,
};
writeFileSync(ownerFile, owner, { mode: 0o600 });
writeFileSync(
  file,
  JSON.stringify({
    databaseUrl,
    scimDigest: digest(scim),
    policy: {
      ...idp.oidc,
      teams: [
        { group: "staff", team: "team" },
        { group: "support", team: "service" },
      ],
      admins: ["staff"],
      toolsOnly: [],
      entitlements: [
        grant,
        { ...grant, group: "other" },
        { ...grant, expiresAt: 0 },
      ],
      maxConcurrent: 3,
      staticPerMinute: 2,
    },
  }),
  { mode: 0o600 }
);
const env = {
  ACCESS_CONFIG_FILE: file,
  POOL_OWNER_FILE: ownerFile,
  POOL_NAME: pool,
  ACCESS_PORT: String(apiPort),
  ACCESS_SCIM_PORT: String(scimPort),
  NODE_EXTRA_CA_CERTS: idp.caFile,
  PATH: process.env.PATH,
  HOME: process.env.HOME,
};
const launch = () =>
  spawn(
    process.execPath,
    [
      "--env-file=../../.env",
      "--import",
      "../../scripts/engine-check.ts",
      "src/index.ts",
    ],
    { env, stdio: "pipe" }
  );
let child = launch();
const logs: Buffer[] = [];
const capture = () => {
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (chunk: Buffer) => {
      logs.push(chunk);
    });
  }
};
capture();
const call = () =>
  execFileSync("pnpm", ["call", "access::status"], {
    cwd: "../..",
    env: { PATH: process.env.PATH, HOME: process.env.HOME },
    encoding: "utf-8",
  });
const json = async (response: Response) => {
  assert.equal(response.headers.get("cache-control"), "no-store");
  const value: unknown = await response.json();
  assert.ok(Schema.is(Schema.Record(Schema.String, Schema.Json))(value));
  return { status: response.status, value };
};
const request = async (
  route: string,
  body: Schema.JsonObject,
  auth?: string,
  method = "POST"
) => {
  const directory = route.startsWith("/scim/");
  const response = await fetch(
    `http://127.0.0.1:${directory ? scimPort : apiPort}${route}`,
    {
      method,
      headers: {
        "content-type": directory
          ? "application/scim+json"
          : "application/json",
        authorization: `Bearer ${auth ?? scim}`,
      },
      body: JSON.stringify(body),
    }
  );
  return await json(response);
};
const signal = () => AbortSignal.timeout(5000);
const health = accessClient(apiPort);
const client = boundAccessClient(apiPort, token);
const exchange = async (
  route: AccessPath,
  body: Schema.JsonObject,
  session?: string
) =>
  await json(
    await client.exchange(
      route,
      Buffer.from(JSON.stringify(body)),
      session,
      AbortSignal.timeout(5000)
    )
  );
const ready = async (deadline = Date.now() + 15_000): Promise<void> => {
  if (Date.now() >= deadline || child.exitCode !== null) {
    throw new Error("Access did not start");
  }
  try {
    const response = await fetch(`http://127.0.0.1:${apiPort}/internal/keys`);
    assert.equal(response.status, 401);
  } catch (error) {
    if (!(error instanceof TypeError)) {
      throw error;
    }
    await delay(100);
    await ready(deadline);
  }
};
const stop = async () => {
  if (child.exitCode === null && child.signalCode === null) {
    child.kill();
    await once(child, "exit");
  }
};
const beginLogin = async (identity: string) => {
  const start = await exchange("/access/v1/device/start", {});
  assert.equal(start.status, 200);
  const deviceCode = field(start.value, "deviceCode");
  idp.approve(field(start.value, "userCode"), identity);
  assert.ok(Schema.is(Schema.Struct({ interval: Schema.Int }))(start.value));
  await delay(start.value.interval * 1000);
  return deviceCode;
};
try {
  await ready();
  assert.ok(await client.ready());
  assert.equal(await health.ready({ ...token, owner: randomUUID() }), false);
  assert.equal(await health.ready({ ...token, pool: randomUUID() }), false);
  assert.equal(
    await health.ready({ ...token, generation: token.generation + 1 }),
    false
  );
  assert.equal(await accessClient(scimPort).ready(token), false);
  const provider = await Effect.runPromise(
    accessProviderForOwner(apiPort, pool, owner).pipe(
      Effect.provide(pg),
      privateSql
    )
  );
  const associate = async (value: string) =>
    await Effect.runPromise(
      provider.verdict({ value: Redacted.make(value) }, signal())
    );
  const base = "/scim/v2";
  const schema = "urn:ietf:params:scim:schemas:core:2.0:";
  const user = {
    schemas: [`${schema}User`],
    userName: "one",
    externalId: subject,
    active: true,
  };
  const noAuth = await request(`${base}/Users`, user, secret());
  assert.equal(noAuth.status, 401);
  const created = await request(`${base}/Users`, user);
  assert.equal(created.status, 201);
  const id = field(created.value, "id");
  const group = await request(`${base}/Groups`, {
    schemas: [`${schema}Group`],
    displayName: "Work",
    externalId: "staff",
    members: [{ value: id }],
  });
  assert.equal(group.status, 201);
  const deviceCode = await beginLogin(subject);
  const poll = async () =>
    await exchange("/access/v1/device/poll", { deviceCode });
  const attempts = await Promise.all([poll(), poll()]);
  assert.deepEqual(
    attempts.map((x) => x.status).toSorted((a, b) => a - b),
    [200, 400]
  );
  const session = field(
    attempts.find((x) => x.status === 200)?.value,
    "session"
  );
  const readOnly = Effect.gen(function* unchangedDirectory() {
    const sql = yield* SqlClient.SqlClient;
    const snapshot = sql`SELECT xmin::text AS revision, (SELECT count(*)::text FROM access_audit) AS audits FROM access_directory`;
    const before = yield* snapshot;
    yield* sql.withTransaction(
      Effect.gen(function* held() {
        yield* sql`SELECT singleton FROM access_directory FOR UPDATE`;
        const current = yield* Effect.promise(
          async () => await health.ready(token)
        );
        assert.ok(current);
      })
    );
    assert.deepEqual(yield* snapshot, before);
  });
  await Effect.runPromise(readOnly.pipe(Effect.provide(pg), privateSql));
  const verifiedSession = await client.verifySession(session);
  // A device sign-in never grants administrator rights.
  assert.equal(verifiedSession.admin, false);
  assert.deepEqual(verifiedSession.entitlements, []);
  const adminSignIn = async (verifier: string, presented = verifier) => {
    const begun = await exchange("/access/v1/admin/start", {
      redirectUri: "http://127.0.0.1:53682/callback",
      codeChallenge: createHash("sha256").update(verifier).digest("base64url"),
    });
    assert.equal(begun.status, 200);
    const approval = idp.authorize(field(begun.value, "url"), subject);
    return await exchange("/access/v1/admin/complete", {
      ...approval,
      codeVerifier: presented,
    });
  };
  const intercepted = await adminSignIn(secret(), secret());
  assert.deepEqual(intercepted, {
    status: 400,
    value: { error: "access_denied" },
  });
  const signedIn = await adminSignIn(secret());
  assert.equal(signedIn.status, 200);
  const admin = field(signedIn.value, "session");
  const verifiedAdmin = await client.verifySession(admin);
  assert.ok(verifiedAdmin.admin);
  assert.deepEqual(verifiedAdmin.entitlements, [grant]);
  const adminIssue = await exchange(
    "/access/v1/keys/issue",
    { kind: "short" },
    admin
  );
  assert.equal(adminIssue.status, 401);
  await assert.rejects(
    client.listKeys(session, 0, signal()),
    isAccessForbidden
  );
  const issue = async (kind: string) => {
    const response = await exchange("/access/v1/keys/issue", { kind }, session);
    assert.deepEqual(Object.keys(response.value).toSorted(), [
      "expiresAt",
      "key",
    ]);
    return field(response.value, "key");
  };
  const key = await issue("short");
  const principal = await client.verify(key);
  assert.equal(principal.team, "team");
  assert.equal(principal.admin, false);
  await assert.rejects(client.verifySession(key), isAccessDenied);
  const wrongKey = await request(
    "/internal/keys/revoke",
    { credential: principal.credential },
    key
  );
  assert.equal(wrongKey.status, 401);
  const staticKey = await issue("static");
  const checks = await Promise.allSettled(
    Array.from({ length: 6 }, async () => await client.verify(staticKey))
  );
  assert.equal(
    checks.filter((result) => result.status === "fulfilled").length,
    2
  );
  assert.ok(
    checks.every(
      (result) =>
        result.status === "fulfilled" || isAccessRateLimited(result.reason)
    )
  );
  const list = async (offset: number) =>
    await client.listKeys(admin, offset, signal());
  const revoke = async (credential: string) =>
    await client.revokeKey(admin, credential, signal());
  await assert.rejects(client.listKeys(key, 0, signal()), isAccessDenied);
  await assert.rejects(
    client.revokeKey(key, principal.credential, signal()),
    isAccessDenied
  );
  await assert.rejects(revoke(verifiedSession.credential), isAccessKeyMissing);
  await assert.rejects(revoke(verifiedAdmin.credential), isAccessKeyMissing);
  const referenced = async () => {
    const issued = await exchange(
      "/access/v1/keys/issue",
      { kind: "short", includeCredential: true },
      session
    );
    const bearer = field(issued.value, "key");
    const credential = field(issued.value, "credential");
    const checked = await client.verify(bearer);
    assert.equal(checked.credential, credential);
    return { bearer, credential };
  };
  const selected = await referenced();
  const sibling = await referenced();
  // Enough keys to fill a page. Issued one after another: the paging is what is
  // tested here, and a burst would race each exchange's one-second readiness proof.
  const issueMany = async (
    left: number,
    done: string[] = []
  ): Promise<string[]> =>
    left === 0
      ? done
      : await issueMany(left - 1, [...done, await issue("short")]);
  const peers = await issueMany(61);
  const full = await list(0);
  assert.equal(full.keys.length, 64);
  assert.equal(full.next, 64);
  assert.ok(Buffer.byteLength(JSON.stringify(full)) <= 16_384);
  const last = await list(full.next);
  assert.equal(last.next, null);
  assert.equal(last.keys.length, 1);
  const entries = [...full.keys, ...last.keys];
  const ids = new Set(entries.map((entry) => entry.credential));
  assert.equal(ids.size, 65);
  assert.ok(ids.has(selected.credential) && ids.has(sibling.credential));
  assert.ok(!ids.has(verifiedSession.credential));
  assert.ok(!ids.has(verifiedAdmin.credential));
  assert.ok(!JSON.stringify(entries).includes(principal.caller));
  assert.deepEqual(await revoke(selected.credential), { revoked: true });
  await assert.rejects(revoke(selected.credential), isAccessKeyMissing);
  await assert.rejects(client.verify(selected.bearer), isAccessDenied);
  const checkSibling = async () => {
    const checked = await client.verify(sibling.bearer);
    assert.equal(checked.credential, sibling.credential);
  };
  await checkSibling();
  const remaining = await list(0);
  assert.equal(remaining.next, null);
  const batch = await issue("tools");
  const expired = await issue("tools");
  await Effect.runPromise(
    toolsClaims(file, token, apiPort, batch, expired).pipe(
      Effect.scoped,
      Effect.provide(pg),
      privateSql
    )
  );
  const removed = await issue("tools");
  const reference = await client.verifyTools(removed);
  const revokedTools = await request(
    "/internal/keys/revoke",
    { credential: reference.credential },
    admin
  );
  assert.equal(revokedTools.status, 200);
  await assert.rejects(client.consumeTools(removed), isAccessDenied);
  await stop();
  assert.equal(await health.ready(token), false);
  assert.deepEqual(await associate(key), { _tag: "Unavailable" });
  await assert.rejects(client.verify(key), {
    name: "AccessVerificationError",
    reason: "unavailable",
  });
  child = launch();
  capture();
  await ready();
  assert.ok(await health.ready(token));
  await assert.rejects(client.consumeTools(batch), isAccessDenied);
  await assert.rejects(client.verify(selected.bearer), isAccessDenied);
  await checkSibling();
  const verified = await client.verify(key);
  assert.equal(verified.caller, principal.caller);
  assert.match(call(), /"ready":\s*true/u);
  // A malformed directory must fail closed without exposing stored fields via
  // the HTTP response, the readiness call or the worker's diagnostics.
  const marker = randomUUID();
  const replaceDocument = async (document: string) =>
    await Effect.gen(function* replace() {
      const sql = yield* SqlClient.SqlClient;
      const [row] = yield* sql<{
        document: string;
      }>`SELECT document FROM access_directory WHERE singleton`;
      assert.ok(row);
      yield* sql`UPDATE access_directory SET document=${document} WHERE singleton`;
      return row.document;
    }).pipe(Effect.provide(pg), privateSql, Effect.runPromise);
  const original = await replaceDocument(
    JSON.stringify({ unrecognized: marker })
  );
  try {
    const denied = await request("/internal/verify", {}, key);
    assert.equal(denied.status, 503);
    assert.ok(!JSON.stringify(denied.value).includes(marker));
    const status = call();
    assert.match(status, /"ready":\s*false/u);
    assert.ok(!status.includes(marker));
  } finally {
    await replaceDocument(original);
  }
  const recovered = await client.verify(key);
  assert.equal(recovered.caller, principal.caller);
  const config: unknown = JSON.parse(readFileSync(file, "utf-8"));
  assert.ok(Schema.is(SettingsSchema)(config));
  const { policy } = config;
  // The final fence fails inside the transaction. Revocation observes
  // rollback. A key list keeps its existing handling of an incidental audit.
  const failFence = (auditOnly: boolean) =>
    Effect.gen(function* rejectedWrite() {
      let passes = 0;
      const fence = Effect.gen(function* guard() {
        yield* checkLease(token);
        passes += 1;
        if (passes === 2) {
          return yield* Effect.fail(
            new PrivateSqlError({ reason: "unknown", outcome: "uncertain" })
          );
        }
      });
      const failure = yield* Effect.flip(
        store(policy, fence).transact(
          (tx) => {
            if (auditOnly) {
              manage(tx, admin);
            } else {
              manage(tx, admin, sibling.credential);
            }
          },
          auditOnly ? "read" : "write"
        )
      );
      return { passes, failure, auditOnly };
    });
  const outcomes = await Effect.runPromise(
    Effect.all([failFence(false), failFence(true)]).pipe(
      Effect.provide(pg),
      privateSql
    )
  );
  for (const { passes, failure, auditOnly } of outcomes) {
    assert.equal(failure.status, auditOnly ? 500 : 503);
    assert.equal(failure.code, auditOnly ? "outcome_unknown" : "unavailable");
    assert.equal(passes, 2);
  }
  await checkSibling();
  // A failed outbox insert must roll back both the revocation and its private audit.
  const rejectAudit = async (reject: boolean) => {
    await Effect.gen(function* inject() {
      const sql = yield* SqlClient.SqlClient;
      yield* reject
        ? sql`ALTER TABLE events_admin_outbox ADD CONSTRAINT reject_change CHECK (false) NOT VALID`
        : sql`ALTER TABLE events_admin_outbox DROP CONSTRAINT reject_change`;
    }).pipe(Effect.provide(pg), privateSql, Effect.runPromise);
  };
  await rejectAudit(true);
  try {
    const denied = await request(
      "/internal/keys/revoke",
      { credential: sibling.credential },
      admin
    );
    assert.equal(denied.status, 503);
    assert.deepEqual(denied.value, { error: "unavailable" });
    // The bound client cannot distinguish an older listener's generic 503.
    await assert.rejects(revoke(sibling.credential), isAccessOutcomeUnknown);
  } finally {
    await rejectAudit(false);
  }
  await checkSibling();
  const revoked = await request(
    "/internal/keys/revoke",
    { credential: principal.credential },
    admin
  );
  assert.equal(revoked.status, 200);
  await assert.rejects(client.verify(key), isAccessDenied);
  const next = await issue("short");
  const patch = async (Operations: Schema.JsonObject[]) =>
    await request(
      `${base}/Users/${id}`,
      {
        schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
        Operations,
      },
      scim,
      "PATCH"
    );
  const deactivate = { op: "replace", path: "active", value: false };
  const invalid = await patch([
    deactivate,
    { op: "add", path: "id", value: "other" },
  ]);
  assert.equal(invalid.status, 400);
  const unchanged = await client.verify(next);
  assert.equal(unchanged.team, "team");
  const began = Date.now();
  const updated = await patch([deactivate]);
  assert.equal(updated.status, 200);
  await assert.rejects(client.verify(next), isAccessDenied);
  await assert.rejects(client.verifySession(session), isAccessDenied);
  await assert.rejects(client.verifySession(admin), isAccessDenied);
  assert.ok(Date.now() - began < 60_000);
  const check = Effect.gen(function* inspect() {
    const sql = yield* SqlClient.SqlClient;
    const counts = yield* enrollment({ from: 0, to: Date.now() + 1 });
    const history = (team: string) =>
      counts.intervals.filter((x) => x.team === team).map((x) => x.enrolled);
    assert.deepEqual(history("team"), [0, 1, 0]);
    assert.deepEqual(history("service"), [0]);
    const records = yield* sql`SELECT actor, action, target FROM access_audit`;
    const revocations = records.filter((row) => row.action === "revoke");
    assert.equal(revocations.length, 3);
    assert.ok(!revocations.some((row) => row.target === sibling.credential));
    const projections = yield* sql`SELECT * FROM events_admin_outbox`;
    assert.equal(projections.length, revocations.length);
    for (const event of projections) {
      assert.equal(event.operation, "key.revoke");
      assert.equal(event.outcome, "applied");
      const data = JSON.stringify(event);
      for (const { actor, target } of revocations) {
        assert.ok(
          !data.includes(String(actor)) && !data.includes(String(target))
        );
      }
    }
    assert.equal(
      records.filter(
        (row) =>
          row.action === "revoke" &&
          row.actor === principal.caller &&
          row.target === selected.credential
      ).length,
      1
    );
    assert.ok(
      records.some(
        (row) => row.action === "revoke" && row.actor === principal.caller
      )
    );
    const data = JSON.stringify([
      records,
      yield* sql`SELECT * FROM access_directory`,
    ]);
    const statements = readFileSync(statementLog, "utf-8");
    for (const value of [
      session,
      admin,
      key,
      next,
      selected.bearer,
      sibling.bearer,
      ...peers,
      staticKey,
      deviceCode,
      scim,
      batch,
      expired,
      removed,
      marker,
    ]) {
      assert.ok(
        !data.includes(value) &&
          !Buffer.concat(logs).includes(value) &&
          !statements.includes(value)
      );
    }
  });
  await Effect.runPromise(check.pipe(Effect.provide(pg), privateSql));
  const provisioned = await provisioning({
    associate,
    client,
    idp,
    storeReads,
    staff: field(group.value, "id"),
    provision: async (resource, body, method) =>
      await request(`${base}/${resource}`, body, scim, method),
    signIn: async (identity) =>
      await exchange("/access/v1/device/poll", {
        deviceCode: await beginLogin(identity),
      }),
    exchange,
  });
  const afterwards = readFileSync(statementLog, "utf-8");
  const workerLog = Buffer.concat(logs).toString("utf-8");
  for (const value of provisioned) {
    assert.ok(!afterwards.includes(value) && !workerLog.includes(value));
  }
  await Effect.runPromise(
    dailyProof(policy, token).pipe(Effect.provide(pg), privateSql)
  );
  await checkDailyCall();
  await Effect.runPromise(release(token).pipe(Effect.provide(pg), privateSql));
  await assert.rejects(
    client.verify(next),
    (failure: Error) =>
      failure instanceof AccessVerificationError &&
      failure.reason === "unavailable"
  );
  assert.equal(await health.ready(token), false);
  const nextToken = await Effect.runPromise(
    acquire(pool, owner, 180_000).pipe(Effect.provide(pg))
  );
  assert.ok(nextToken.generation > token.generation);
  assert.equal(await health.ready(token), false);
  assert.equal(await health.ready(nextToken), false);
  const lost = await request("/access/v1/device/start", {});
  assert.equal(lost.status, 503);
  assert.match(call(), /"ready":\s*false/u);
  await stop();
  child = launch();
  capture();
  await ready();
  assert.equal(await health.ready(token), false);
  const replacement = boundAccessClient(apiPort, nextToken);
  assert.ok(await replacement.ready());
  assert.deepEqual(await associate(next), { _tag: "Unavailable" });
  assert.equal(await client.ready(), false);
  await Promise.all(
    [
      client.verify,
      client.verifySession,
      client.consumeTools,
      client.verifyTools,
    ].map(async (checkOld) => {
      await assert.rejects(checkOld(next), {
        name: "AccessVerificationError",
        reason: "unavailable",
      });
    })
  );
  await assert.rejects(list(0), { reason: "unavailable" });
  await assert.rejects(revoke(sibling.credential), { reason: "unavailable" });
  await assert.rejects(exchange("/access/v1/logout", {}, session), {
    name: "AccessExchangeError",
    reason: "unavailable",
  });
  await assert.rejects(replacement.verify(next), isAccessDenied);
  await Effect.runPromise(release(nextToken).pipe(Effect.provide(pg)));
  console.log(
    "Private login, SCIM team transfer, concurrent limits, restart, revocation, enrollment, audit and lease loss passed."
  );
} finally {
  await stop();
  idp.close();
  rmSync(folder, { recursive: true, force: true });
}
