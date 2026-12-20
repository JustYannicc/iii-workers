// The vault's last checks before a swap, without a database. The journal is
// an in-memory stand-in; the socket, the vault code and the SDK layer are real.
// tests/proxy-dispatch-live.ts covers the real journal on a disposable PostgreSQL.
import "iii-effect/private";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";

import { Effect, Schema } from "effect";
import { CallFailed, testLayer } from "iii-effect";
import { LeaseLost } from "iii-effect-adapters/generation";
import { payloadsOffTraces } from "iii-effect/payloads-off";
import { onTestFinished, test } from "vitest";

import type {
  AccountAudit,
  VaultOperation,
} from "../src/proxy/account-audit.ts";
import { serveVault } from "../src/proxy/vault.ts";

class Lost extends Schema.TaggedError<Lost>()("Lost", {}) {}

type Fault = "lease" | "tracing" | "reply" | "none";
const envelope = () => randomBytes(48).toString("base64url");

const post = (
  socket: string,
  key: string,
  account: string,
  write: { operation: string; expected: string; value: string }
) =>
  Effect.promise(async () => {
    const answer = Promise.withResolvers<number>();
    const req = request(
      {
        socketPath: socket,
        method: "POST",
        path: "/vault",
        headers: {
          authorization: `Bearer ${key}`,
          "x-pool-operation": write.operation,
        },
      },
      (response) => {
        response.resume();
        response.on("end", () => {
          answer.resolve(response.statusCode ?? 0);
        });
      }
    );
    req.on("error", answer.reject);
    req.end(
      JSON.stringify({ account, expected: write.expected, value: write.value })
    );
    return await answer.promise;
  });

const exercise = (operation: VaultOperation, fault: Fault) =>
  Effect.gen(function* exerciseSwap() {
    const dir = mkdtempSync("/tmp/vault-dispatch-");
    onTestFinished(() => {
      rmSync(dir, { recursive: true, force: true });
      process.env.III_DISABLE_TRACE_PAYLOADS = "1";
    });
    const key = randomBytes(32).toString("hex");
    const target = `slot-${randomBytes(8).toString("hex")}`;
    const retiring = operation === "account.retire";
    const enrolling = operation === "account.enroll";
    const expected = enrolling ? "empty" : envelope();
    const value = retiring ? "empty" : envelope();
    const last = enrolling ? `pool-key.${target}` : `pool.${target}`;
    let current = expected;
    let swaps = 0;
    let owned = true;
    let inIntent = false;
    const outcomes: string[] = [];
    // Stands in for the journal: one intent at a time, outcome recorded.
    const audit: AccountAudit = {
      available: () => Effect.void,
      isAvailable: () => Effect.succeed(true),
      perform: (_account, _operation, swap) =>
        Effect.gen(function* recordIntent() {
          inIntent = true;
          const outcome = yield* swap.pipe(
            Effect.catchCause(() => Effect.succeed("uncertain" as const))
          );
          inIntent = false;
          outcomes.push(outcome);
          if (outcome !== "applied") {
            // Any failure keeps the slot held; the real journal says which.
            return yield* new LeaseLost();
          }
        }),
    };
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
          // The last metadata read inside the intent is where the lease is
          // lost or tracing turns on.
          if (inIntent && name === last && swaps === 0) {
            if (fault === "lease") {
              owned = false;
            }
            if (fault === "tracing") {
              process.env.III_DISABLE_TRACE_PAYLOADS = "0";
            }
          }
          return Effect.succeed({
            name,
            ref: `secret://${name}`,
            store: "vault",
            backend: "fixture",
            consumers: ["gateway"],
          });
        }
        if (functionId === "secrets::resolve") {
          const { ref } = Schema.decodeUnknownSync(
            Schema.Struct({ ref: Schema.String })
          )(payload);
          return Effect.succeed({
            name: ref.slice("secret://".length),
            value: current,
          });
        }
        if (functionId === "secrets::compare-and-set") {
          swaps += 1;
          assert.equal(payloadsOffTraces(), true);
          current = value;
          return fault === "reply"
            ? Effect.fail(
                new CallFailed({ functionId, code: "TIMEOUT", message: "lost" })
              )
            : Effect.succeed({ swapped: true });
        }
        return Effect.die("unexpected operation");
      },
    });
    const opened = serveVault({
      audit,
      check: Effect.suspend(() => (owned ? Effect.void : new Lost())),
      socket: `${dir}/vault`,
      key,
      accounts: [target],
      serviceAccounts: enrolling ? [target] : [],
      inactiveAccounts: retiring ? [target] : [],
      expectedBackend: "fixture",
      matchesSlots: async () => await Promise.resolve(true),
      readiness: async () => await Promise.resolve(false),
    }).pipe(Effect.provide(backend));
    const status = yield* Effect.gen(function* openAndWrite() {
      yield* opened;
      if (retiring) {
        return 200;
      }
      return yield* post(`${dir}/vault`, key, target, {
        operation,
        expected,
        value,
      });
    }).pipe(
      Effect.scoped,
      Effect.catch(() => Effect.succeed(403))
    );
    return { status, swaps, outcomes };
  });

const operations = [
  "account.sign_in",
  "account.enroll",
  "refresh",
  "account.retire",
] as const;

for (const operation of operations) {
  test(`${operation}: a lease lost during the last metadata read sends nothing`, async () => {
    const run = await Effect.runPromise(exercise(operation, "lease"));
    assert.deepEqual(run, { status: 403, swaps: 0, outcomes: ["denied"] });
  });

  test(`${operation}: tracing turned on during the last metadata read sends nothing`, async () => {
    const run = await Effect.runPromise(exercise(operation, "tracing"));
    assert.deepEqual(run, { status: 403, swaps: 0, outcomes: ["denied"] });
  });

  test(`${operation}: a lost reply is uncertain and sent once`, async () => {
    const run = await Effect.runPromise(exercise(operation, "reply"));
    assert.deepEqual(run, { status: 403, swaps: 1, outcomes: ["uncertain"] });
  });

  test(`${operation}: an owned slot with tracing off swaps once`, async () => {
    const run = await Effect.runPromise(exercise(operation, "none"));
    assert.deepEqual(run, { status: 200, swaps: 1, outcomes: ["applied"] });
  });
}
