import "iii-effect/private";
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";

import { Clock, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import {
  acquire,
  createLeaseTable,
  heldFor,
  LeaseLost,
} from "iii-effect-adapters/generation";
import { onTestFinished, test } from "vitest";

import { accountAudit } from "../src/proxy/account-audit.ts";
import { claimDigestKey, serveVault } from "../src/proxy/vault.ts";
import { createRouteState, postgres } from "./team-postgres.ts";

const envelope = () => randomBytes(48).toString("base64url");
const account = "slot";
const name = "pool.slot";

interface FenceFault {
  readonly step: "claim" | "commit";
  readonly failure: "short lease" | "slow check";
}

const exercise = (
  scenario:
    | "unclaimed"
    | "matching"
    | "matching-busy"
    | "mismatch"
    | "disconnect",
  fault?: FenceFault
) =>
  Effect.gen(function* refresh() {
    const dir = mkdtempSync("/tmp/refresh-");
    onTestFinished(() => {
      rmSync(dir, { recursive: true, force: true });
    });
    const socket = `${dir}/vault`;
    const key = randomBytes(32).toString("hex");
    const before = envelope();
    const claimed = envelope();
    let current = before;
    let swaps = 0;
    const backend = testLayer({
      name: "gateway",
      intercept: ({ functionId, payload }) => {
        switch (functionId) {
          case "secrets::status": {
            return Effect.succeed({ key: { ok: true } });
          }
          case "secrets::get": {
            return Effect.succeed({
              name,
              ref: `secret://${name}`,
              store: "vault",
              backend: "fixture",
              consumers: ["gateway"],
            });
          }
          case "secrets::resolve": {
            return Effect.succeed({ name, value: current });
          }
          case "secrets::compare-and-set": {
            swaps += 1;
            const { expected, value } = Schema.decodeUnknownSync(
              Schema.Struct({ expected: Schema.String, value: Schema.String })
            )(payload);
            const swapped = expected === current;
            if (swapped) {
              current = value;
            }
            return Effect.succeed({ swapped });
          }
          default: {
            return Effect.die("unexpected backend call");
          }
        }
      },
    });
    yield* createLeaseTable;
    yield* createRouteState;
    const token = yield* acquire(randomUUID(), randomUUID(), 60_000);
    const sql = yield* SqlClient.SqlClient;
    const latest = sql`SELECT phase,outcome,claim_digest FROM pool_account_audit WHERE pool=${token.pool} AND account=${account} ORDER BY started_at DESC LIMIT 1`;
    let locks = 0;
    let busy = scenario === "disconnect";
    let busyAfter = Number.POSITIVE_INFINITY;
    const peer = new AbortController();
    const finished = Promise.withResolvers<undefined>();
    const journal = yield* accountAudit(token, {
      accounts: [account],
      drainMs: scenario === "disconnect" ? 2000 : 250,
      liveHolds: () =>
        Effect.sync(() => {
          locks += 1;
          if (scenario === "disconnect" && locks === 2) {
            peer.abort();
            // If the server misses the close, the next poll would allow a swap.
            busy = false;
            return 1;
          }
          return busy || locks > busyAfter ? 1 : 0;
        }),
    });
    const elapsed = yield* TestClock.make();
    const checks: number[] = [];
    yield* serveVault({
      ttlMs: 60_000,
      audit: {
        ...journal,
        perform: (...args) =>
          journal.perform(...args).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                finished.resolve(undefined);
              })
            )
          ),
      },
      check: Effect.void,
      holds: (ms) =>
        Effect.gen(function* leaseCheck() {
          checks.push(ms);
          const step = swaps === 0 ? "claim" : "commit";
          if (fault?.step === step) {
            if (fault.failure === "short lease") {
              return yield* new LeaseLost();
            }
            // The check succeeds exactly at the 500 ms refusal boundary.
            yield* elapsed.adjust(500);
          }
          yield* heldFor(token, ms).pipe(
            Effect.provideService(SqlClient.SqlClient, sql)
          );
        }),
      socket,
      key,
      accounts: [account],
      expectedBackend: "fixture",
      readiness: async () => await Promise.resolve(false),
    }).pipe(
      Effect.provide(backend),
      Effect.provideService(Clock.Clock, fault ? elapsed : yield* Clock.Clock)
    );
    const send = (step: "claim" | "commit", expected: string, value: string) =>
      Effect.promise(async () => {
        const reply = Promise.withResolvers<{ status: number; body: string }>();
        const req = request(
          {
            socketPath: socket,
            agent: false,
            path: "/vault",
            method: "POST",
            signal: peer.signal,
            headers: {
              authorization: `Bearer ${key}`,
              "x-pool-operation": "refresh",
              "x-pool-step": step,
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (chunk: Buffer) => {
              chunks.push(chunk);
            });
            res.on("end", () => {
              reply.resolve({
                status: res.statusCode ?? 0,
                body: Buffer.concat(chunks).toString(),
              });
            });
          }
        );
        req.on("error", (error) => {
          if (peer.signal.aborted) {
            reply.resolve({ status: 0, body: "" });
          } else {
            reply.reject(error);
          }
        });
        req.end(JSON.stringify({ account, expected, value }));
        return await reply.promise;
      });
    const timeout = {
      status: 409,
      body: JSON.stringify({ status: "not_rotated", reason: "drain_timeout" }),
    };
    if (scenario === "unclaimed") {
      busy = false;
      assert.deepEqual(yield* send("commit", before, claimed), {
        status: 403,
        body: "",
      });
      assert.equal(swaps, 0);
      assert.deepEqual(yield* latest, []);
      return;
    }
    const result = yield* send("claim", before, claimed);
    if (scenario === "disconnect") {
      assert.equal(result.status, 0);
      yield* Effect.promise(async () => {
        await finished.promise;
      });
      assert.deepEqual(yield* latest, [
        { phase: "abandoned", outcome: "abandoned", claim_digest: null },
      ]);
      assert.equal(swaps, 0);
      return;
    }
    assert.deepEqual(checks, [11_000]);
    if (fault?.step === "claim") {
      assert.deepEqual(result, { status: 403, body: "" });
      assert.equal(swaps, 0);
      assert.deepEqual(yield* latest, [
        { phase: "pending", outcome: "denied", claim_digest: null },
      ]);
      return;
    }
    assert.equal(result.status, 200);
    const claim = {
      phase: "claimed",
      outcome: null,
      claim_digest: createHmac("sha256", claimDigestKey(key))
        .update(claimed)
        .digest("hex"),
    };
    assert.deepEqual(yield* latest, [claim]);
    // The stored digest is never keyed with the socket's bearer key.
    assert.notEqual(
      claim.claim_digest,
      createHmac("sha256", Buffer.from(key, "hex"))
        .update(claimed)
        .digest("hex")
    );
    const initialLocks = locks;
    if (scenario === "matching-busy") {
      // The digest matches, but a hold is live when the commit locks the
      // slot, so the commit must drain and give up rather than swap.
      busyAfter = initialLocks;
      assert.deepEqual(yield* send("commit", claimed, envelope()), timeout);
      assert.ok(locks - initialLocks > 1);
      assert.equal(swaps, 1);
      assert.deepEqual(yield* latest, [claim]);
      return;
    }
    if (scenario === "mismatch") {
      // The first lock sees zero holds. Only a digest mismatch forces
      // a new poll, which now sees a busy account.
      busyAfter = initialLocks + 1;
      assert.deepEqual(yield* send("commit", envelope(), envelope()), timeout);
      assert.equal(swaps, 1);
      assert.deepEqual(yield* latest, [claim]);
      return;
    }
    const commit = yield* send("commit", claimed, envelope());
    assert.deepEqual(checks, [11_000, 11_000]);
    if (fault?.step === "commit") {
      assert.deepEqual(commit, { status: 403, body: "" });
      assert.equal(swaps, 1);
      assert.deepEqual(yield* latest, [
        { phase: "pending", outcome: "uncertain", claim_digest: null },
      ]);
      return;
    }
    assert.equal(commit.status, 200);
    assert.equal(locks - initialLocks, 1);
    assert.equal(swaps, 2);
    assert.deepEqual(yield* latest, [
      { phase: "pending", outcome: "applied", claim_digest: null },
    ]);
  }).pipe(Effect.scoped, Effect.provide(postgres));

for (const scenario of [
  "unclaimed",
  "matching",
  "matching-busy",
  "mismatch",
  "disconnect",
] as const) {
  test(`refresh through the vault socket: ${scenario}`, async () => {
    await Effect.runPromise(exercise(scenario));
  });
}

for (const step of ["claim", "commit"] as const) {
  for (const failure of ["short lease", "slow check"] as const) {
    test(`refresh ${step} refuses a ${failure} before the swap`, async () => {
      await Effect.runPromise(exercise("matching", { step, failure }));
    });
  }
}
