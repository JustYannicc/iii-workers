// The vault's swap path against the real account journal and Events outbox.
// Needs a fresh, disposable loopback PostgreSQL with an empty public schema:
//   PROXY_TEST_PORT=<port> PROXY_TEST_PASSWORD=<password> \
//     pnpm exec node workers/gateway/tests/proxy-dispatch-live.ts
// The secrets backend is in memory and holds no credential. Never point it at
// a shared database. tests/proxy-dispatch.test.ts covers the vault's own
// checks without a database.
import "iii-effect/private";
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { CallFailed, testLayer } from "iii-effect";
import {
  acquire,
  check,
  createLeaseTable,
  heldFor,
  release,
} from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { privateSql } from "iii-effect-adapters/private-sql";
import { payloadsOffTraces } from "iii-effect/payloads-off";

import { accountAudit } from "../src/proxy/account-audit.ts";
import type { VaultOperation } from "../src/proxy/account-audit.ts";
import { claimDigestKey, serveVault } from "../src/proxy/vault.ts";
import { proxyDatabase } from "./proxy-audit-live.ts";

const envelope = () => randomBytes(48).toString("base64url");

const requestRecord = (
  socket: string,
  key: string,
  account: string,
  write?: { operation: string; expected: string; value: string }
) =>
  Effect.promise(async () => {
    const answer = Promise.withResolvers<{ status: number; body: string }>();
    const req = request(
      {
        socketPath: socket,
        method: "POST",
        path: "/vault",
        headers: { authorization: `Bearer ${key}` },
      },
      (response) => {
        let body = "";
        response.setEncoding("utf-8");
        response.on("data", (chunk: string) => {
          body += chunk;
        });
        response.on("error", answer.reject);
        response.on("end", () => {
          answer.resolve({ status: response.statusCode ?? 0, body });
        });
      }
    );
    req.on("error", answer.reject);
    if (write) {
      req.setHeader("X-Pool-Operation", write.operation);
      if (write.operation === "refresh") {
        req.setHeader("X-Pool-Step", "commit");
      }
    }
    req.end(
      JSON.stringify({
        account,
        expected: write?.expected ?? "",
        value: write?.value ?? "",
      })
    );
    return await answer.promise;
  });

// replace: a successor takes the lease and quarantines during the final
// metadata read. lost: the lease moves then, but no successor has opened the
// journal yet, so only the fence keeps the stale writer from resolving.
type Fault = "replace" | "lost" | "tracing" | "reply" | "none";
// Everything private any scenario used, checked against all process output.
const privateItems: string[] = [];
const scenario = (dir: string, operation: VaultOperation, fault: Fault) =>
  Effect.gen(function* exerciseDispatch() {
    const sql = yield* SqlClient.SqlClient;
    const pool = randomUUID();
    const owners = [randomUUID(), randomUUID()] as const;
    const first = yield* acquire(pool, owners[0], 60_000);
    const key = randomBytes(32).toString("hex");
    const target = `slot-${randomBytes(8).toString("hex")}`;
    const sibling = `slot-${randomBytes(8).toString("hex")}`;
    const retiring = operation === "account.retire";
    const enrolling = operation === "account.enroll";
    const expected = enrolling ? "empty" : envelope();
    const value = retiring ? "empty" : envelope();
    const healthy = envelope();
    privateItems.push(
      target,
      sibling,
      pool,
      key,
      healthy,
      expected,
      value,
      ...owners
    );
    const last = enrolling ? `pool-key.${target}` : `pool.${target}`;
    const socket = `${dir}/writer`;
    const replacement = `${dir}/next`;
    let current = expected;
    let swaps = 0;
    let waiting = false;
    let checked = false;
    let traced = false;
    let successor: Generation | undefined;
    // A writer's startup creates the journal and the Events outbox.
    const journal = yield* accountAudit(first);
    if (operation === "refresh") {
      yield* journal.perform(target, "refresh", Effect.succeed("applied"), {
        step: "claim",
        digest: createHmac("sha256", claimDigestKey(key))
          .update(expected)
          .digest("hex"),
      });
    }
    const initial = yield* sql`SELECT delivery FROM events_admin_outbox`;
    const duringMetadata = Effect.gen(function* interleave() {
      if (waiting) {
        return;
      }
      const pending = yield* sql`SELECT id FROM pool_account_audit
        WHERE pool=${pool} AND account=${target} AND outcome IS NULL AND phase='pending'`;
      if (pending.length === 0) {
        return;
      }
      waiting = true;
      // These transactions complete before the last metadata answer leaves
      // the backend. No sleeps and no job can steal the old lease back.
      if (fault === "replace" || fault === "lost") {
        yield* release(first);
        successor = yield* acquire(pool, owners[1], 60_000);
      }
      if (fault === "replace" && successor !== undefined) {
        yield* accountAudit(successor);
      }
    }).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.orDie);
    const backend = testLayer({
      name: "gateway",
      intercept: ({ functionId, payload }) => {
        if (functionId === "secrets::status") {
          return Effect.succeed({ key: { ok: true } });
        }
        if (functionId === "secrets::get") {
          const { name } = Schema.decodeUnknownSync(
            Schema.Struct({ name: Schema.String })
          )(payload);
          return (name === last ? duringMetadata : Effect.void).pipe(
            Effect.as({
              name,
              ref: `secret://${name}`,
              store: "vault",
              backend: "fixture",
              consumers: ["gateway"],
            })
          );
        }
        if (functionId === "secrets::resolve") {
          const { ref } = Schema.decodeUnknownSync(
            Schema.Struct({ ref: Schema.String })
          )(payload);
          const name = ref.slice("secret://".length);
          return Effect.succeed({
            name,
            value: name === `pool.${sibling}` ? healthy : current,
          });
        }
        if (functionId === "secrets::compare-and-set") {
          swaps += 1;
          traced ||= !payloadsOffTraces();
          const input = Schema.decodeUnknownSync(
            Schema.Struct({
              name: Schema.String,
              expected: Schema.String,
              value: Schema.String,
            })
          )(payload);
          assert.ok(
            input.name === `pool.${target}` &&
              input.expected === current &&
              input.value === value
          );
          current = input.value;
          if (fault === "reply") {
            return Effect.fail(
              new CallFailed({
                functionId,
                code: "TIMEOUT",
                message: "missing reply",
              })
            );
          }
          return Effect.succeed({ swapped: true });
        }
        return Effect.die("unexpected operation");
      },
    });
    const open = (token: Generation, path: string) =>
      Effect.gen(function* openWriter() {
        const audit = yield* accountAudit(token);
        const guard = (
          lease: Effect.Effect<void, unknown, SqlClient.SqlClient>
        ) =>
          Effect.gen(function* confirmOwner() {
            if (!checked && waiting && token === first && swaps === 0) {
              checked = true;
              // Flip after admission, while the last ownership read is pending.
              if (fault === "tracing") {
                process.env.III_DISABLE_TRACE_PAYLOADS = "0";
              }
            }
            yield* lease;
          }).pipe(Effect.provideService(SqlClient.SqlClient, sql), privateSql);
        yield* serveVault({
          ttlMs: 60_000,
          audit,
          check: guard(check(token)),
          holds: (ms) => guard(heldFor(token, ms)),
          socket: path,
          key,
          accounts: [target, sibling],
          serviceAccounts: enrolling ? [target] : [],
          inactiveAccounts: retiring ? [target] : [],
          expectedBackend: "fixture",
          matchesSlots: async () => await Promise.resolve(true),
          readiness: async () => await Promise.resolve(false),
        }).pipe(Effect.provide(backend));
      });
    const write = { operation, expected, value };
    const original = Effect.gen(function* firstWriter() {
      yield* open(first, socket);
      if (!retiring) {
        const answer = yield* requestRecord(socket, key, target, write);
        if (answer.status !== 200) {
          assert.equal(answer.body, "");
          return false;
        }
        assert.equal(answer.body, "swapped");
      }
      return true;
    }).pipe(
      Effect.scoped,
      Effect.catch(() => Effect.succeed(false)),
      Effect.ensuring(
        Effect.sync(() => {
          process.env.III_DISABLE_TRACE_PAYLOADS = "1";
        })
      )
    );
    const ok = yield* original;
    const withheld =
      fault === "replace" || fault === "lost" || fault === "tracing";
    assert.ok(waiting);
    assert.equal(swaps, withheld ? 0 : 1, "unexpected dispatch count");
    assert.ok(checked, "ownership was not checked after final metadata");
    assert.equal(traced, false);
    assert.equal(ok, fault === "none");
    assert.ok(current === (swaps === 0 ? expected : value));
    if (fault === "lost") {
      // The stale writer saw its lease gone and sent nothing, but it must
      // not have resolved its intent either: the fence refused it.
      assert.deepEqual(
        yield* sql`SELECT outcome FROM pool_account_audit WHERE pool=${pool}`,
        [{ outcome: null }]
      );
    }
    // A boot retirement refused for tracing is simply tried again at the
    // next boot, which applies it.
    const reboot = retiring && fault === "tracing";
    const retry = Effect.gen(function* restart() {
      const owner = successor ?? first;
      const audit = yield* accountAudit(owner);
      const uncertain =
        fault === "replace" || fault === "lost" || fault === "reply";
      assert.equal(yield* audit.isAvailable(target), !uncertain);
      yield* audit.available(sibling);
      if (retiring && uncertain) {
        yield* Effect.flip(open(owner, replacement));
      } else {
        yield* open(owner, replacement);
        const read = yield* requestRecord(replacement, key, sibling);
        assert.ok(read.status === 200 && read.body === healthy);
        if (uncertain) {
          for (const mutation of [undefined, write]) {
            const refused = yield* requestRecord(
              replacement,
              key,
              target,
              mutation
            );
            assert.deepEqual(refused, { status: 403, body: "" });
          }
        }
      }
      const rows = yield* sql`SELECT operation,outcome FROM pool_account_audit
        WHERE pool=${pool} ORDER BY outcome`;
      let outcome = "applied";
      if (uncertain) {
        outcome = "uncertain";
      } else if (fault === "tracing" && !reboot) {
        outcome = "denied";
      }
      assert.deepEqual(
        rows,
        reboot
          ? [
              { operation, outcome: "applied" },
              { operation, outcome: "denied" },
            ]
          : [{ operation, outcome }]
      );
      const events = yield* sql<{
        delivery: string;
        operation: string;
        outcome: string;
      }>`SELECT * FROM events_admin_outbox`;
      const added = events.filter(
        (event) => !initial.some((row) => row.delivery === event.delivery)
      );
      assert.deepEqual(
        added.map((row) => ({
          operation: row.operation,
          outcome: row.outcome,
        })),
        operation === "refresh" || outcome === "denied"
          ? []
          : [{ operation, outcome }]
      );
      for (const item of [target, pool, key, healthy, expected, value]) {
        assert.ok(!JSON.stringify(added).includes(item));
      }
      assert.equal(swaps, withheld && !reboot ? 0 : 1);
      yield* release(owner);
    });
    yield* Effect.scoped(retry);
    console.log("PASS", operation, fault, "dispatches", swaps);
  });

const dir = mkdtempSync("/tmp/dispatch-");
// Capture every byte written to stdout and stderr while the cases run.
let output = "";
const writes = {
  out: process.stdout.write.bind(process.stdout),
  err: process.stderr.write.bind(process.stderr),
};
const isText = Schema.is(Schema.String);
// Console's optional error callback is dropped: nothing here waits on it.
const capture =
  (forward: (chunk: string | Uint8Array) => boolean) =>
  (chunk: string | Uint8Array): boolean => {
    output += isText(chunk) ? chunk : Buffer.from(chunk).toString();
    return forward(chunk);
  };
process.stdout.write = capture(writes.out);
process.stderr.write = capture(writes.err);
try {
  const run = Effect.gen(function* runCases() {
    assert.ok(payloadsOffTraces());
    const sql = yield* SqlClient.SqlClient;
    assert.deepEqual(
      yield* sql`SELECT tablename FROM pg_tables WHERE schemaname='public'`,
      []
    );
    yield* createLeaseTable;
    for (const operation of [
      "account.sign_in",
      "account.enroll",
      "refresh",
      "account.retire",
    ] as const) {
      yield* scenario(dir, operation, "replace");
      yield* scenario(dir, operation, "lost");
      yield* scenario(dir, operation, "none");
    }
    yield* scenario(dir, "account.sign_in", "tracing");
    yield* scenario(dir, "account.retire", "tracing");
    yield* scenario(dir, "account.enroll", "reply");
    yield* scenario(dir, "account.retire", "reply");
  });
  await Effect.runPromise(
    run.pipe(Effect.provide(proxyDatabase), Effect.timeout(30_000))
  );
  const leaked = privateItems.filter((item) => output.includes(item));
  assert.equal(leaked.length, 0, "private value in process output");
  process.stdout.write(
    `PASS output checked for ${privateItems.length} private values\n`
  );
} finally {
  process.stdout.write = writes.out;
  process.stderr.write = writes.err;
  rmSync(dir, { recursive: true, force: true });
}
