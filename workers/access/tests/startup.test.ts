import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import type { Server } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { Cause, Effect, Exit, Option, Predicate } from "effect";
import { SqlClient } from "effect/sql";
import {
  acquire,
  createLeaseTable,
  lookup,
  release,
} from "iii-effect-adapters/generation";
import { beforeAll, describe, test } from "vitest";

import { digest, secret, verify } from "../src/keys.ts";
import { listeners } from "../src/server.ts";
import { postgres } from "./postgres.ts";
import { policy, prepared, snapshot } from "./write-fixture.ts";

const bound = (server: Server) => {
  const address = server.address();
  assert.ok(address !== null && !Predicate.isString(address));
  return address;
};

describe.each([
  ["1", 100],
  ["0", 1],
] as const)("startup exit mode %s", (mode, expected) => {
  let status: number | null;
  let output: string;
  let root: string;
  beforeAll(() => {
    root = mkdtempSync(path.join(tmpdir(), "access-"));
    try {
      const file = path.join(root, "config");
      writeFileSync(file, "invalid-private-content", { mode: 0o600 });
      const result = spawnSync(process.execPath, ["src/index.ts"], {
        encoding: "utf-8",
        env: {
          ACCESS_CONFIG_FILE: file,
          ACCESS_MANAGED_EXITS: mode,
          POOL_NAME: "example",
          POOL_OWNER_FILE: file,
        },
      });
      ({ status } = result);
      output = result.stdout + result.stderr;
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  test("only managed startup classifies a refusal without disclosing the file", () => {
    assert.equal(status, expected);
    assert.ok(!output.includes("invalid-private-content"));
    assert.ok(!output.includes(root));
  });
});

describe("a provisioning address nobody planned for", () => {
  let status: number | null;
  beforeAll(() => {
    const root = mkdtempSync(path.join(tmpdir(), "access-"));
    try {
      const file = path.join(root, "config");
      const owner = path.join(root, "owner");
      const settings = {
        databaseUrl: "postgresql://example@127.0.0.1:1/example",
        policy,
        scimDigest: "0".repeat(64),
      };
      writeFileSync(file, JSON.stringify(settings), { mode: 0o600 });
      writeFileSync(owner, "example", { mode: 0o600 });
      ({ status } = spawnSync(process.execPath, ["src/index.ts"], {
        env: {
          ACCESS_CONFIG_FILE: file,
          ACCESS_MANAGED_EXITS: "1",
          ACCESS_SCIM_HOST: "::",
          // Nothing listens at either address, so a start that got past the settings ends otherwise or not at all.
          III_URL: "ws://127.0.0.1:1",
          POOL_NAME: "example",
          POOL_OWNER_FILE: owner,
        },
        timeout: 10_000,
      }));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  test("is refused as configuration although every file is valid", () => {
    assert.equal(status, 100);
  });
});

test("only the provisioning listener can leave loopback, and only when told to", async () => {
  const bearer = secret();
  await Effect.runPromise(
    Effect.gen(function* addresses() {
      yield* createLeaseTable;
      const token = yield* acquire("example", "first", 60_000);
      const settings = {
        policy,
        databaseUrl: "unused",
        scimDigest: digest(bearer),
      };
      const closed = yield* listeners(token, settings, 0, 0);
      assert.equal(bound(closed.api).address, "127.0.0.1");
      assert.equal(bound(closed.directory).address, "127.0.0.1");
      const open = yield* listeners(token, settings, 0, 0, "0.0.0.0");
      assert.equal(bound(open.api).address, "127.0.0.1");
      const { address, port } = bound(open.directory);
      assert.equal(address, "0.0.0.0");
      const answer = (target: string, headers: Record<string, string>) =>
        Effect.promise(async () => {
          const reply = await fetch(`http://127.0.0.1:${port}${target}`, {
            headers,
          });
          return reply.status;
        });
      const own = { authorization: `Bearer ${bearer}` };
      const users = "/scim/v2/Users";
      for (const target of [users, "/scim/v2/Other", "/internal/keys", "/"]) {
        for (const wrong of [{}, { authorization: `Bearer ${secret()}` }]) {
          assert.equal(yield* answer(target, wrong), 401, target);
        }
        assert.equal(yield* answer(target, own), target === users ? 200 : 404);
      }
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

test("a new generation distinguishes the two busy listeners from a directory failure", async (t) => {
  const busy = createServer().listen(0, "127.0.0.1");
  t.onTestFinished(() => {
    busy.close();
  });
  await once(busy, "listening");
  const address = bound(busy);
  const settings = {
    policy,
    databaseUrl: "unused",
    scimDigest: "0".repeat(64),
  };
  await Effect.runPromise(
    Effect.gen(function* restart() {
      yield* createLeaseTable;
      const first = yield* acquire("example", "first", 60_000);
      yield* Effect.scoped(listeners(first, settings, 0, 0));
      yield* release(first);
      const next = yield* acquire("example", "next", 60_000);
      assert.equal(yield* Effect.isFailure(lookup("example", "first")), true);
      for (const [api, scim, expected] of [
        [address.port, 0, 104],
        [0, address.port, 105],
      ] as const) {
        const failure = yield* Effect.flip(
          Effect.scoped(listeners(next, settings, api, scim))
        );
        assert.equal(failure.exitCode, expected);
      }
      const stale = yield* Effect.flip(
        Effect.scoped(listeners(first, settings, 0, 0))
      );
      assert.equal(stale.exitCode, 103);
      const { ready } = yield* listeners(next, settings, 0, 0);
      // PostgreSQL notes the last transaction that locked the row in it.
      // Readiness only looks, so it never waits for a commit.
      const lastLock = Effect.gen(function* readLastLock() {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql`SELECT xmax::text FROM pool_leases`;
      });
      const before = yield* lastLock;
      assert.equal(yield* ready, true);
      assert.deepEqual(yield* lastLock, before);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

test("a policy no sign-in can use stops the start before it ends a session or key", async () => {
  const mistakes = [
    { authorizationEndpoint: "https://example.org/authorize?prompt=none" },
    { authorizationEndpoint: "http://example.org/authorize" },
    { deviceEndpoint: "http://example.org/device" },
    { tokenEndpoint: "not an address" },
    { jwksUri: "https://user@example.org/keys" },
    { verificationOrigin: "https://example.org/#top" },
  ];
  await Effect.runPromise(
    Effect.gen(function* refuse() {
      yield* createLeaseTable;
      const token = yield* acquire("example", "first", 60_000);
      const { directory, session, admin } = yield* prepared;
      const before = yield* snapshot;
      for (const mistake of mistakes) {
        const settings = {
          policy: { ...policy, ...mistake },
          databaseUrl: "unused",
          scimDigest: "0".repeat(64),
        };
        const exit = yield* Effect.exit(
          Effect.scoped(listeners(token, settings, 0, 0))
        );
        const [field] = Object.keys(mistake);
        assert.ok(Exit.isFailure(exit), field);
        assert.deepEqual(yield* snapshot, before, field);
        const refusal = Cause.findErrorOption(exit.cause);
        assert.ok(Option.isSome(refusal), field);
        assert.equal(refusal.value.exitCode, 100, field);
      }
      // The store serves only the policy it holds, so this one is still there.
      const kept = yield* directory.transact(
        (tx) =>
          [session, admin].map((key) => verify(tx, key, "session").caller),
        "read"
      );
      assert.deepEqual(kept, ["abc", "abc"]);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});
