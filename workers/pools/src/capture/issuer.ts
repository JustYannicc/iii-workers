import { sign } from "node:crypto";
import type { KeyObject } from "node:crypto";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import type { ManagedService } from "gateway/managed";
import { call } from "iii-effect";
import { check, heldFor } from "iii-effect-adapters/generation";
import type { StartedPoolRuntime } from "iii-effect-adapters/pool-runtime";
import { privateSql } from "iii-effect-adapters/private-sql";
import { evidenceBytes, evidencePut, EvidenceRefused } from "ledger/contracts";
import {
  flushAndSealBudgetMs,
  settlementBudgetMs,
} from "ledger/request-lifetime";
import type { Evidence } from "pool-restore";
import type { Coverage } from "pool-restore/telemetry";

import {
  acknowledged,
  offerDirectory,
  mark,
  operatorWriter,
  proposal,
  publicationVisible,
  signingKey,
} from "./operator.ts";
import { hourOf, pinMessage, unavailable } from "./pin.ts";
import type { Pending, PinWriter } from "./pin.ts";
import { messageFor, session, snapshot } from "./snapshot.ts";

export const due = (slot: number) =>
  slot + settlementBudgetMs + flushAndSealBudgetMs;

export const submit = (evidence: Evidence) =>
  call(evidencePut, evidence, { dispatch: "remote", timeout: 25_000 });

type Put = (
  evidence: Evidence
) => Effect.Effect<{ readonly duplicate: boolean }, unknown>;

// A reply alone is not authority. Check the exact committed bytes on the
// managed database as well, including on the duplicate path.
const confirm = (sql: SqlClient.SqlClient, id: string, evidence: Evidence) =>
  Effect.gen(function* matchStored() {
    const rows = yield* sql`SELECT 1 FROM public.ledger_evidence
      WHERE cutoff_id=${id} AND message COLLATE "C"=${evidence.message}
      AND signature COLLATE "C"=${evidence.signature}`;
    if (rows.length !== 1) {
      return yield* unavailable();
    }
  });

const signature = (key: KeyObject, text: string) =>
  sign(null, Buffer.from(text, "utf-8"), key).toString("hex");

interface Issuance {
  readonly pending: Pending;
  readonly pins: PinWriter;
  readonly put: Put;
  readonly key: KeyObject;
  readonly current: () => boolean;
  readonly authorize: Effect.Effect<void, unknown>;
  readonly confirmed: (evidence: Evidence) => Effect.Effect<void, unknown>;
}

export const issue = (
  request: Issuance,
  message: string,
  capturedAtMs: number
) =>
  Effect.gen(function* issueOnce() {
    const { pending, pins, put, key, current, authorize, confirmed } = request;
    const { cutoffId, token } = pending;
    if (
      Buffer.byteLength(message) > evidenceBytes ||
      hourOf(capturedAtMs) !== pending.slot
    ) {
      return yield* unavailable();
    }
    yield* authorize;
    yield* pins.reserve(pending);
    yield* authorize;
    if (!current()) {
      return yield* unavailable();
    }
    const evidence = Object.freeze({
      message,
      signature: signature(key, message),
    });
    const send = () => (current() ? put(evidence) : Effect.fail(unavailable()));
    yield* authorize;
    const answer = yield* send().pipe(
      Effect.catch((error) =>
        error instanceof EvidenceRefused && error.reason !== "unavailable"
          ? Effect.fail(unavailable())
          : authorize.pipe(Effect.andThen(send))
      )
    );
    if (!Schema.is(Schema.Boolean)(answer.duplicate)) {
      return yield* unavailable();
    }
    yield* confirmed(evidence);
    yield* authorize;
    if (!current()) {
      return yield* unavailable();
    }
    const value = { capturedAtMs, cutoffId };
    const pin = {
      ...value,
      signature: signature(key, pinMessage(token.pool, value)),
    };
    yield* pins.publish(pending, pin, current);
  }).pipe(Effect.catchCause(() => Effect.fail(unavailable())));

type Config = Parameters<ManagedService>[1];
interface Attempt {
  readonly runtime: StartedPoolRuntime;
  readonly config: Config;
  readonly pending: Pending;
  readonly key: KeyObject;
  readonly coverage: Coverage;
  readonly put: Put;
}

export const capture = (
  attempt: Attempt,
  pins: PinWriter,
  current: () => boolean
) =>
  Effect.gen(function* captureOnce() {
    const { runtime, config, pending, coverage, key, put } = attempt;
    const { token } = runtime;
    if (
      token.owner !== pending.token.owner ||
      token.pool !== pending.token.pool ||
      token.generation !== pending.token.generation ||
      coverage.pool !== token.pool
    ) {
      return yield* unavailable();
    }
    const sql = yield* SqlClient.SqlClient;
    const data = yield* snapshot(config.database, token).pipe(
      Effect.timeout(4000)
    );
    if (hourOf(data.fencedAtMs) !== pending.slot) {
      return yield* unavailable();
    }
    const message = messageFor(coverage, pending.cutoffId, data);
    // Count from before the database check. A delayed result must not
    // extend the period in which this process can sign or publish.
    let until = 0;
    const guard = sql
      .withTransaction(check(token).pipe(Effect.andThen(heldFor(token, 2000))))
      .pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.timeout(500)
      );
    const authorize = Effect.suspend(() => {
      until = performance.now() + 1000;
      return guard;
    });
    yield* issue(
      {
        pending,
        pins,
        key,
        put,
        current: () => current() && performance.now() < until,
        authorize,
        confirmed: (evidence) =>
          confirm(sql, pending.cutoffId, evidence).pipe(Effect.timeout(1000)),
      },
      message,
      data.capturedAtMs
    );
  }).pipe(
    Effect.provide(session(attempt.config.database, 500), { local: true }),
    privateSql,
    Effect.catchCause(() => Effect.fail(unavailable()))
  );

const numberSetting = (value: string | undefined) =>
  value !== undefined && /^[0-9]+$/u.test(value) ? Number(value) : Number.NaN;

// A skip is safe only until reservation starts. Once a reservation might
// exist, a missing answer stops this issuer until operator reconciliation.
export const runSlot = (
  pins: PinWriter,
  attempt: (guarded: PinWriter) => Effect.Effect<void, unknown>
) =>
  Effect.suspend(() => {
    let uncertain = false;
    const guarded: PinWriter = {
      reserve: (input) =>
        Effect.suspend(() => {
          uncertain = true;
          return pins.reserve(input);
        }),
      publish: pins.publish,
    };
    return attempt(guarded).pipe(
      Effect.as(true),
      Effect.catch(() =>
        uncertain ? Effect.fail(unavailable()) : Effect.succeed(false)
      )
    );
  });

// Waiting is outside run, so a drain never waits for the clock.
export const issuer =
  (env: NodeJS.ProcessEnv, put: Put): ManagedService =>
  (runtime, config) =>
    Effect.gen(function* waitForHour() {
      const root = env.POOLS_CAPTURE_DIR;
      if (root === undefined || config.renewMs < 5000) {
        return;
      }
      let predecessor = env.POOLS_CAPTURE_PREDECESSOR ?? "";
      const coverage = {
        pool: runtime.token.pool,
        firstBucket: numberSetting(env.LEDGER_COVERAGE_FIRST_BUCKET),
        intervalDays: numberSetting(env.LEDGER_INTERVAL_DAYS ?? "181"),
      };
      const key = signingKey(env.POOLS_CAPTURE_KEY_FILE ?? "");
      let last = 0;
      while (!runtime.isStopped()) {
        const pending = proposal(runtime.token, predecessor, Date.now());
        if (pending.slot <= last) {
          return;
        }
        last = pending.slot;
        const dir = offerDirectory(root, pending);
        const current = () =>
          runtime.fresh() && hourOf(Date.now()) === pending.slot;
        const pins = operatorWriter(dir, pending, current);
        const at = due(pending.slot);
        yield* Effect.sleep(Math.max(0, at - Date.now()));
        if (Date.now() < at || !current()) {
          return;
        }
        if (!acknowledged(dir, pending)) {
          mark(dir, "skipped");
          continue;
        }
        const result = yield* Effect.result(
          runSlot(pins, (guarded) =>
            runtime.run(
              capture(
                { runtime, config, pending, key, coverage, put },
                guarded,
                current
              )
            )
          )
        );
        if (result._tag === "Failure") {
          mark(dir, "halted");
          if (publicationVisible(dir)) {
            return;
          }
          while (!runtime.isStopped() && !acknowledged(dir, pending, "reset")) {
            yield* Effect.sleep("1 minute");
          }
        } else if (result.success) {
          predecessor = pending.cutoffId;
        } else {
          mark(dir, "skipped");
        }
      }
    }).pipe(
      privateSql,
      Effect.catchCause(() => Effect.void)
    );
