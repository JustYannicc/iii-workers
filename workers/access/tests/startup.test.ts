import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { Cause, Effect, Exit, Option, Predicate } from "effect";
import {
  acquire,
  createLeaseTable,
  lookup,
  release,
} from "iii-effect-adapters/generation";
import { beforeAll, describe, test } from "vitest";

import { verify } from "../src/keys.ts";
import { listeners } from "../src/server.ts";
import { postgres } from "./postgres.ts";
import { policy, prepared, snapshot } from "./write-fixture.ts";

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

test("a new generation distinguishes the two busy listeners from a directory failure", async (t) => {
  const busy = createServer().listen(0, "127.0.0.1");
  t.onTestFinished(() => {
    busy.close();
  });
  await once(busy, "listening");
  const address = busy.address();
  assert.ok(address !== null && !Predicate.isString(address));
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
      assert.equal(yield* ready, true);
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
