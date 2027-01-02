import { randomUUID } from "node:crypto";

import { Clock, Effect, Option, Schema, Semaphore } from "effect";
import { constUndefined } from "effect/Function";
import { SqlClient } from "effect/sql";
import { CurrentInvocation } from "iii-effect";
import {
  check,
  fenced,
  lockCreation,
  within,
} from "iii-effect-adapters/generation";
import type { AtEnd, Generation } from "iii-effect-adapters/generation";
import { lastWrite } from "iii-effect-adapters/last-write";
import type { LastWrite } from "iii-effect-adapters/last-write";
import { privateSql } from "iii-effect-adapters/private-sql";
import { ask, both, question, statement } from "iii-effect-adapters/questions";
import type { Turn } from "ledger/contracts";
import { bucketTime, quarter } from "ledger/contracts";
import {
  databaseClock,
  day,
  ingestion,
  initialize,
  retentionTime,
} from "ledger/ingest";

import { onRouteRetry } from "../routing/transaction.ts";
import { admissionQuarter, boundarySkewMs } from "./admission-quarter.ts";
import type { AnswerUsage } from "./answer.ts";
import type { DirectoryEvidence } from "./contributions.ts";
import { refusalBatch } from "./refusal-batch.ts";
import { openToolUsage } from "./tool-intake.ts";
import { deliverWeeks, enqueueWeek } from "./tool-outbox.ts";
import { coverage } from "./usage-coverage.ts";
import { finalizeLosses } from "./usage-loss.ts";
import {
  admissible,
  admitUsage,
  advanceProgress,
  claimWriter,
  claimProgress,
  savedClose,
} from "./usage-progress.ts";
import { trackingAvailable } from "./usage-storage.ts";
import type { Admission, PendingRow } from "./usage-turn.ts";
import {
  completed,
  InvalidAttempt,
  provisional,
  readPending,
} from "./usage-turn.ts";

const invalid = Effect.fail(new InvalidAttempt());
const retention = 30 * day;

/** A write that has to change exactly one row. */
const one = (write: LastWrite["statement"]) =>
  lastWrite(write, Schema.Unknown, (rows) =>
    rows.length === 1 ? undefined : new InvalidAttempt()
  );

// Ledger tables belong to one pool. Recover only once per generation, even
// if two processes try to open with the same token.
const recover = (token: Generation) =>
  Effect.gen(function* recoverUsage() {
    const sql = yield* SqlClient.SqlClient;
    yield* lockCreation(
      "ledger_rates",
      "ledger_attempts",
      "ledger_attempt_bucket",
      "ledger_intervals",
      "ledger_tool_weeks",
      "gateway_usage_writer",
      "gateway_outbox",
      "gateway_pending"
    );
    yield* initialize;
    const previous = yield* claimWriter(token);
    yield* sql`CREATE TABLE IF NOT EXISTS gateway_outbox (
      delivery uuid PRIMARY KEY, bucket bigint NOT NULL, turn jsonb NOT NULL,
      ready boolean NOT NULL DEFAULT false)`;
    yield* sql`CREATE INDEX IF NOT EXISTS gateway_pending ON gateway_outbox(bucket,ready)`;
    yield* sql`UPDATE gateway_outbox SET ready=true WHERE NOT ready AND turn->>'kind' IS DISTINCT FROM 'tool_week'`;
    const tracking = yield* trackingAvailable;
    const [prior] = yield* sql<{
      latest: number;
      pendingWeeks: boolean;
    }>`SELECT greatest(0,
      (SELECT max(bucket) FROM gateway_outbox WHERE turn->>'kind' IS DISTINCT FROM 'tool_week'),
      (SELECT max(bucket) FROM ledger_attempts),
      (SELECT max(bucket) FROM ledger_intervals))::float8 AS latest,
      EXISTS (SELECT 1 FROM gateway_outbox WHERE turn->>'kind'='tool_week') AS "pendingWeeks"`;
    if (
      !prior ||
      prior.latest % quarter !== 0 ||
      !Number.isSafeInteger(prior.latest + quarter)
    ) {
      return yield* invalid;
    }
    const progress = tracking
      ? yield* claimProgress(token, previous, prior.latest)
      : undefined;
    return {
      progress,
      first:
        (progress?.opening ??
          Math.max(prior.latest, bucketTime(yield* retentionTime))) + quarter,
      pendingWeeks: prior.pendingWeeks,
    };
  });

/** A request that was refused before it was admitted. */
export interface RefusedRequest {
  /** `no_model` if this caller has no such model, so it is missing nowhere.
   * Undefined if nobody could tell yet. */
  readonly target:
    | { readonly model: string; readonly provider: string }
    | "no_model"
    | undefined;
  readonly team: string;
  readonly caller: string;
  readonly waitMs: number;
  /** The accounts are full, so this is demand the pool could not serve. */
  readonly denied: boolean;
}

export const openOutbox = (generation: Generation, toolsEnabled = false) =>
  Effect.gen(function* openUsageWriter() {
    const token = { ...generation };
    const sql = yield* SqlClient.SqlClient;
    const serial = Semaphore.makeUnsafe(1);
    // Route hooks must join the original client's transaction. Maintenance
    // must own the commit so its callbacks finish before the next pass.
    const inPlace = <A, E, R>(hook: boolean, work: Effect.Effect<A, E, R>) =>
      Effect.gen(function* guardWriter() {
        if (
          sql.driver !== "pg" ||
          (yield* CurrentInvocation) !== undefined ||
          (yield* SqlClient.SqlClient) !== sql ||
          Option.isSome(yield* Effect.serviceOption(sql.transactionService)) !==
            hook
        ) {
          return yield* invalid;
        }
        return yield* work;
      }).pipe(privateSql);
    const run = <A, E>(body: Effect.Effect<A, E, SqlClient.SqlClient>) =>
      inPlace(false, serial.withPermits(1)(fenced(token, body)));
    // A hook that fails ends the route's transaction, whose own checks enclose it.
    const join = <A, E>(
      work: (
        atEnd: AtEnd<InvalidAttempt>
      ) => Effect.Effect<A, E, SqlClient.SqlClient>
    ) => inPlace(true, within(token, work));

    const { first, progress, pendingWeeks } = yield* run(recover(token));
    const history = coverage(first);
    const tools = yield* openToolUsage(
      { tools: toolsEnabled, pool: token.pool },
      check(token),
      enqueueWeek(token.pool)
    );
    const flushWeeks =
      tools || pendingWeeks
        ? run(deliverWeeks(token.pool))
        : Effect.succeed({ delivered: 0, conflict: false });
    const { record, seal } = ingestion(history.observe);
    const lock = (bucket: number) =>
      sql`SELECT pg_advisory_xact_lock(173046, ${bucket / quarter}::integer)`;

    const sampled = (at: number) =>
      Effect.sync(() => {
        history.observe(at);
        return at;
      });
    // The lock first: what a close saved while this waited for it shows in the
    // next statement, which takes its snapshot only then.
    const quarterOpen = (bucket: number) =>
      both(
        statement(() => lock(bucket)),
        both(
          question(
            (client) =>
              client`SELECT 1 FROM ledger_intervals WHERE bucket=${bucket}`,
            Schema.Unknown,
            (closed) => Effect.succeed(closed.length === 0)
          ),
          databaseClock
        )
      );
    /** `now` is what this transaction read from the database's clock just before. */
    const chooseQuarter = (now: number | undefined) =>
      admissionQuarter(
        now === undefined ? history.time : sampled(now),
        (bucket) =>
          Effect.gen(function* openQuarter() {
            const [, [available, clock]] = yield* ask(quarterOpen(bucket));
            return { available, at: yield* sampled(clock) };
          }),
        (bucket) => {
          history.lose(bucket);
        }
      );

    const begin = (
      ticket: Admission,
      team: string,
      caller: string,
      waitMs: number,
      evidence?: DirectoryEvidence,
      now?: number
    ) =>
      join((atEnd) =>
        Effect.gen(function* admit() {
          const bucket = yield* chooseQuarter(now);
          const delivery = yield* provisional(ticket, team, bucket, waitMs);
          const confirm = history.reserve(
            delivery,
            caller,
            evidence,
            yield* onRouteRetry(token)
          );
          if (progress) {
            yield* admitUsage(atEnd, progress, bucket, delivery.deliveryId);
          }
          yield* atEnd(
            one(
              () => sql`INSERT INTO gateway_outbox(delivery,bucket,turn)
          VALUES (${delivery.deliveryId},${bucket},${JSON.stringify(delivery.turn)}::jsonb)
          RETURNING delivery`
            )
          );
          yield* sql.afterCommit(confirm);
        })
      );

    const finish = (
      id: string,
      status: Turn["status"],
      answer?: AnswerUsage | "never_dispatched",
      stage: "terminal" | "reselecting" | "retried" = "terminal",
      caller?: string
    ) =>
      join((atEnd) =>
        Effect.gen(function* settle() {
          const [row] =
            yield* sql<PendingRow>`SELECT delivery,bucket::float8,turn FROM gateway_outbox
        WHERE delivery=${id} AND NOT ready FOR UPDATE`;
          if (!row) {
            return yield* invalid;
          }
          const delivery = yield* completed(
            yield* readPending(row),
            status,
            stage !== "retried",
            answer
          );
          yield* atEnd(
            one(
              // Its own look, too: it may go out after a second settlement has read.
              () =>
                sql`UPDATE gateway_outbox SET ready=${stage !== "reselecting"},turn=${JSON.stringify(delivery.turn)}::jsonb
        WHERE delivery=${id} AND NOT ready RETURNING delivery`
            )
          );
          if (stage === "terminal" && caller !== undefined) {
            yield* sql.afterCommit(history.settle(delivery, caller));
          }
        })
      );

    const refused = refusalBatch(history);
    /** Notes a refused request with the quarter it happened in. Asks nobody and
     * never fails, so a refusal cannot end the writer or keep a caller waiting. */
    const refuse = (request: RefusedRequest) =>
      Effect.gen(function* noteRefusal() {
        const now = yield* Clock.currentTimeMillis;
        const bucket = refused.quarter(bucketTime(now));
        const { target, team, caller, waitMs, denied } = request;
        if (target === "no_model") {
          refused.skip();
          return;
        }
        const delivery = target
          ? yield* provisional(
              { ...target, id: randomUUID(), peakStreams: 0 },
              team,
              bucket,
              waitMs
            ).pipe(
              Effect.flatMap((given) =>
                completed(
                  given,
                  denied ? "denied" : "failed",
                  true,
                  "never_dispatched"
                )
              ),
              Effect.orElseSucceed(constUndefined)
            )
          : undefined;
        if (delivery) {
          refused.add({ at: now, caller, delivery });
        } else {
          refused.unknown(bucket);
        }
      });
    // Which of these the quarter still takes. After a commit whose answer got lost
    // some are there already: under the quarter's lock that shows.
    const takes = (bucket: number, ids: readonly string[]) =>
      Effect.gen(function* findOpen() {
        const none: readonly string[] = [];
        const there = (yield* sql<{ id: string }>`SELECT given.id FROM
          jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb) AS given(id)
          WHERE EXISTS (SELECT FROM gateway_outbox WHERE delivery=given.id::uuid)
            OR EXISTS (SELECT FROM ledger_attempts WHERE delivery=given.id::uuid)`).map(
          ({ id }) => id
        );
        const fresh = ids.filter((id) => !there.includes(id));
        const closed =
          yield* sql`SELECT 1 FROM ledger_intervals WHERE bucket=${bucket}`;
        if (closed.length > 0 || fresh.length === 0) {
          return { there, fresh: none };
        }
        return {
          there,
          fresh: progress ? yield* admissible(progress, bucket, fresh) : fresh,
        };
      });
    // Writes the oldest ones, and says how many are dealt with. Those that their
    // quarter can never take are lost and counted, so that they hold up nothing.
    // Any other failure leaves them all for the next pass.
    const writeRefusals = Effect.suspend(() => {
      const bucket = refused.next();
      if (bucket === undefined) {
        return Effect.succeed(0);
      }
      const rows = refused.of(bucket);
      const releases: (() => void)[] = [];
      return run(
        Effect.gen(function* writeTogether() {
          yield* lock(bucket);
          const local = yield* Clock.currentTimeMillis;
          const now = yield* history.time;
          // With clocks that far apart nobody can say for sure in which quarter
          // something near its end happened.
          const ahead = local - now;
          if (
            Math.abs(ahead) > boundarySkewMs &&
            rows.some(({ at }) => bucketTime(at - ahead) !== bucket)
          ) {
            history.lose(bucket);
          }
          if (bucket > now) {
            // This machine's clock is ahead. The quarter has to begin first.
            return;
          }
          const { there, fresh } = yield* takes(
            bucket,
            rows.map(({ delivery }) => delivery.deliveryId)
          );
          const known = new Set([...there, ...fresh]);
          const kept = rows.filter(({ delivery }) =>
            known.has(delivery.deliveryId)
          );
          const confirms = kept.map(({ caller, delivery }) =>
            history.reserve(delivery, caller, undefined, (release) => {
              releases.push(release);
            })
          );
          const values = kept.flatMap(({ delivery }) =>
            fresh.includes(delivery.deliveryId)
              ? [{ id: delivery.deliveryId, turn: delivery.turn }]
              : []
          );
          if (values.length > 0) {
            yield* sql`INSERT INTO gateway_outbox(delivery,bucket,turn,ready)
              SELECT (given->>'id')::uuid,${bucket}::bigint,given->'turn',true
              FROM jsonb_array_elements(${JSON.stringify(values)}::jsonb) AS given`;
          }
          yield* sql.afterCommit(Effect.all(confirms, { discard: true }));
          return kept;
        })
      ).pipe(
        Effect.onError(() =>
          Effect.sync(() => {
            for (const release of releases) {
              release();
            }
          })
        ),
        Effect.map((kept) => {
          if (!kept) {
            return 0;
          }
          refused.done(kept);
          refused.lose(rows.filter((row) => !kept.includes(row)));
          return rows.length;
        })
      );
    });

    let expired: boolean | undefined = false;
    const flush = run(
      Effect.gen(function* flushUsage() {
        const now = yield* history.time;
        const cutoff = bucketTime(
          Math.min(now, yield* Clock.currentTimeMillis)
        );
        const removed = yield* sql<{ bucket: number }>`WITH removed AS (
        DELETE FROM gateway_outbox WHERE turn->>'kind' IS DISTINCT FROM 'tool_week' AND bucket < ${now - retention} RETURNING bucket
      ) SELECT DISTINCT bucket::float8 FROM removed`;
        for (const { bucket } of removed) {
          history.lose(bucket);
        }
        if (removed.length && expired !== true) {
          // On an uncertain commit, withhold a fresh negative health sample.
          expired = undefined;
          yield* sql.afterCommit(
            Effect.sync(() => {
              expired = true;
            })
          );
        }
        const batch =
          yield* sql<PendingRow>`SELECT delivery,bucket::float8,turn FROM gateway_outbox
        WHERE ready AND turn->>'kind' IS DISTINCT FROM 'tool_week' AND bucket <= ${cutoff} ORDER BY bucket,delivery LIMIT 64 FOR UPDATE`;
        for (const row of batch) {
          yield* record(yield* readPending(row));
          yield* sql`DELETE FROM gateway_outbox WHERE delivery=${row.delivery}`;
        }
        return batch.length;
      })
    );

    // A cut after the first throttle commit can leave a retry pending.
    // A flush with no ready deliveries cannot establish settlement.
    const confirmSettled = run(
      sql`SELECT 1 FROM gateway_outbox WHERE turn->>'kind' IS DISTINCT FROM 'tool_week' LIMIT 1`.pipe(
        Effect.flatMap((rows) => (rows.length ? invalid : Effect.void))
      )
    ).pipe(Effect.provideService(SqlClient.SqlClient, sql));

    // Waiting for one tracked call must not make the quarter open at
    // shutdown eligible. The regular tick and final pass share this cap.
    let drainQuarter: number | undefined;
    const beginDrain = Effect.gen(function* capCertification() {
      // PostgreSQL may still be in the previous quarter for the entire
      // allowed clock offset. Exclude that quarter too when in doubt.
      drainQuarter ??= bucketTime(
        (yield* Clock.currentTimeMillis) - boundarySkewMs
      );
    });
    // Set right before a close's COMMIT, cleared once that succeeded or the
    // cursor shows that nothing was saved. In between only the database knows.
    let unanswered: { readonly sealed: boolean } | undefined;
    const moveOn = (sealed: boolean) =>
      sql.afterCommit(
        Effect.sync(() => {
          unanswered = undefined;
          history.advance(sealed);
        })
      );
    const close = run(
      Effect.gen(function* closeUsage() {
        const bucket = history.next;
        if (bucket >= bucketTime(yield* Clock.currentTimeMillis)) {
          yield* history.time;
          return false;
        }
        // The seal waits for the refusals of its quarter that are still to be written.
        if (history.expects(bucket)) {
          return false;
        }
        yield* lock(bucket);
        if (progress && unanswered) {
          const saved = yield* savedClose(token.generation, bucket);
          if (saved) {
            yield* moveOn(unanswered.sealed && saved.sealed);
            return true;
          }
          unanswered = undefined;
        }
        const pending =
          yield* sql`SELECT 1 FROM gateway_outbox WHERE bucket=${bucket} AND turn->>'kind' IS DISTINCT FROM 'tool_week' LIMIT 1`;
        const now = yield* history.time;
        if (
          (drainQuarter !== undefined && bucket >= drainQuarter) ||
          pending.length ||
          bucket >= bucketTime(now) ||
          history.confirming(now)
        ) {
          return false;
        }
        const candidate = history.candidate();
        let sealed = false;
        if (candidate && bucket >= now - retention) {
          // Compare identities as well as counts. A stray attempt cannot
          // substitute for a missing admission. Recheck under Ledger's locks.
          const { deliveries, certificate } = candidate;
          const matches = sql<{
            ok: boolean;
          }>`SELECT count(*)=${deliveries.length}::bigint
          AND count(*) FILTER (WHERE delivery IN (
            SELECT jsonb_array_elements_text(${JSON.stringify(deliveries)}::jsonb)::uuid
          ))=${deliveries.length}::bigint AS ok FROM ledger_attempts WHERE bucket=${bucket}`;
          if ((yield* matches)[0]?.ok === true) {
            yield* seal(certificate);
            if ((yield* matches)[0]?.ok !== true) {
              return yield* invalid;
            }
            sealed = true;
          }
        }
        if (progress) {
          yield* advanceProgress(token.generation, bucket);
        }
        yield* moveOn(sealed);
        unanswered = { sealed };
        return true;
      })
    );

    // Loss reconciliation has its own commit. A waiting or failed seal
    // in the new generation cannot roll back the previous day's close.
    // It waits, like a seal, for refusals of those quarters still to be written.
    const reconcile = Effect.suspend(() => {
      const waiting = refused.next();
      return waiting !== undefined && waiting < history.next
        ? Effect.void
        : run(finalizeLosses(token, history.time));
    });
    const certify = progress ? Effect.andThen(reconcile, close) : close;

    const expiredPending = run(Effect.sync(() => expired)).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.catch(() => Effect.succeed(undefined))
    );
    return {
      restartTracking: progress !== undefined,
      begin,
      finish,
      refuse,
      /** How many refusals never get a record, since this was last asked. With
       * `ending` those that still wait are among them. */
      lostRefusals: (ending: boolean) => refused.lost(ending),
      writeRefusals,
      flush,
      certify,
      expiredPending,
      confirmSettled,
      beginDrain,
      tools,
      flushWeeks,
    };
  }).pipe(privateSql);
