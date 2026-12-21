// The vault's last checks before a swap, without a database. The journal is
// an in-memory stand-in; the socket, the vault code and the SDK layer are real.
// tests/proxy-dispatch-live.ts covers the real journal on a disposable PostgreSQL.
import "iii-effect/private";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";

import { Duration, Effect, Schema } from "effect";
import { CallFailed, testLayer } from "iii-effect";
import { LeaseLost } from "iii-effect-adapters/generation";
import { IIIWorker } from "iii-effect/client";
import { payloadsOffTraces } from "iii-effect/payloads-off";
import { onTestFinished, test } from "vitest";

import type {
  AccountAudit,
  VaultOperation,
} from "../src/proxy/account-audit.ts";
import { DrainTimeout } from "../src/proxy/account-drain.ts";
import { serveVault } from "../src/proxy/vault.ts";

class Lost extends Schema.TaggedError<Lost>()("Lost", {}) {}

type Fault =
  | "held"
  | "readback"
  | "SECRET_FORBIDDEN"
  | "FORBIDDEN"
  | "missing"
  | "invalid"
  | "timeout"
  | "lease"
  | "tracing"
  | "reply"
  | "none";
const envelope = () => randomBytes(48).toString("base64url");

const post = (
  socket: string,
  key: string,
  account: string,
  write: {
    step?: string | undefined;
    operation: string;
    expected: string;
    value: string;
  }
) =>
  Effect.promise(async () => {
    const answer = Promise.withResolvers<number>();
    const req = httpRequest(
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
        const chunks: Buffer[] = [];
        response.on("data", (bytes: Buffer) => {
          chunks.push(bytes);
        });
        response.on("end", () => {
          if (
            response.statusCode === 409 &&
            Buffer.concat(chunks).toString() !==
              JSON.stringify({ status: "not_rotated", reason: "drain_timeout" })
          ) {
            answer.reject(new Error("unexpected timeout body"));
            return;
          }
          answer.resolve(response.statusCode ?? 0);
        });
      }
    );
    if (write.step !== undefined) {
      req.setHeader("X-Pool-Step", write.step);
    }
    req.on("error", answer.reject);
    req.end(
      JSON.stringify({ account, expected: write.expected, value: write.value })
    );
    return await answer.promise;
  });

const exercise = (operation: VaultOperation, fault: Fault, ttlMs = 30_000) =>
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
      available: () => Effect.undefined,
      isAvailable: () => Effect.succeed(true),
      perform: (_account, _operation, swap) =>
        Effect.gen(function* recordIntent() {
          if (fault === "timeout") {
            return yield* new DrainTimeout();
          }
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
          if (fault === "SECRET_FORBIDDEN" || fault === "FORBIDDEN") {
            return Effect.fail(
              new CallFailed({ functionId, code: fault, message: "denied" })
            );
          }
          if (fault !== "readback") {
            current = value;
          }
          return fault === "reply"
            ? Effect.fail(
                new CallFailed({ functionId, code: "TIMEOUT", message: "lost" })
              )
            : Effect.succeed({ swapped: true });
        }
        return Effect.die("unexpected operation");
      },
    });
    // Hold the outbound call before dispatch, just as the connection
    // gate does. A missing timeout would let the call reach the backend.
    const deadlines: number[] = [];
    const queued = (worker: IIIWorker["Service"]): IIIWorker["Service"] => ({
      ...worker,
      invoke: (request) => {
        if (request.functionId !== "secrets::compare-and-set") {
          return worker.invoke(request);
        }
        const { timeout } = request;
        if (timeout === undefined) {
          return worker.invoke(request);
        }
        deadlines.push(Duration.toMillis(timeout));
        if (fault !== "held") {
          return worker.invoke(request);
        }
        return Effect.sleep(100).pipe(
          Effect.andThen(Effect.suspend(() => worker.invoke(request))),
          Effect.timeoutOrElse({
            duration: timeout,
            orElse: () =>
              Effect.fail(
                new CallFailed({
                  functionId: request.functionId,
                  code: "TIMEOUT",
                  message: "expired in queue",
                })
              ),
          })
        );
      },
    });
    const opened = serveVault({
      ttlMs,
      audit,
      check: Effect.suspend(() => (owned ? Effect.void : new Lost())),
      holds: () => Effect.suspend(() => (owned ? Effect.void : new Lost())),
      socket: `${dir}/vault`,
      key,
      accounts: [target],
      serviceAccounts: enrolling ? [target] : [],
      inactiveAccounts: retiring ? [target] : [],
      expectedBackend: "fixture",
      matchesSlots: async () => await Promise.resolve(true),
      readiness: async () => await Promise.resolve(false),
    }).pipe(Effect.updateService(IIIWorker, queued), Effect.provide(backend));
    const step = fault === "invalid" ? "unknown" : "claim";
    const status = yield* Effect.gen(function* openAndWrite() {
      yield* opened;
      if (retiring) {
        return 200;
      }
      return yield* post(`${dir}/vault`, key, target, {
        step: operation === "refresh" && fault !== "missing" ? step : undefined,
        operation,
        expected,
        value,
      });
    }).pipe(
      Effect.scoped,
      Effect.catch(() => Effect.succeed(403))
    );
    if (fault === "held" || (fault === "none" && ttlMs >= 3)) {
      assert.deepEqual(deadlines, [Math.min(10_000, Math.floor(ttlMs / 3))]);
    }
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

test("an abandoned refresh says not rotated and sends no swap", async () => {
  assert.deepEqual(await Effect.runPromise(exercise("refresh", "timeout")), {
    status: 409,
    swaps: 0,
    outcomes: [],
  });
});

test("refresh refuses a missing or unknown step before it records an intent", async () => {
  const absent = await Effect.runPromise(exercise("refresh", "missing"));
  const invalid = await Effect.runPromise(exercise("refresh", "invalid"));
  assert.deepEqual(absent, { status: 403, swaps: 0, outcomes: [] });
  assert.deepEqual(invalid, absent);
});

test("a held swap expires before dispatch and leaves an uncertain intent", async () => {
  const result = await Effect.runPromise(
    exercise("account.sign_in", "held", 60)
  );
  assert.deepEqual(result, { status: 403, swaps: 0, outcomes: ["uncertain"] });
});

test("a short lease bounds dispatch and an unusable lease refuses startup", async () => {
  const short = await Effect.runPromise(
    exercise("account.sign_in", "none", 5000)
  );
  assert.deepEqual(short, { status: 200, swaps: 1, outcomes: ["applied"] });
  const invalid = await Effect.runPromise(
    exercise("account.sign_in", "none", 2)
  );
  assert.deepEqual(invalid, { status: 403, swaps: 0, outcomes: [] });
});

test("an applied reply with a different readback stays uncertain", async () => {
  const result = await Effect.runPromise(
    exercise("account.sign_in", "readback")
  );
  assert.deepEqual(result, { status: 403, swaps: 1, outcomes: ["uncertain"] });
});

for (const code of ["SECRET_FORBIDDEN", "FORBIDDEN"] as const) {
  test(`${code} is a confirmed denial, not an uncertain write`, async () => {
    const result = await Effect.runPromise(exercise("account.sign_in", code));
    assert.deepEqual(result, { status: 403, swaps: 1, outcomes: ["denied"] });
  });
}
