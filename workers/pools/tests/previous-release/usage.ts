// Usage waits in the Gateway's outbox, moves to Ledger's attempts and is sealed by the quarter.
// A release that takes over in the middle must neither lose a request nor count one twice.
import assert from "node:assert/strict";

import { Clock, Effect } from "effect";
import { SqlClient } from "effect/sql";

import { start } from "./database.ts";
import type { Database } from "./database.ts";
import { checkForRestore, installed, takeOver } from "./pool.ts";
import type { Release } from "./release.ts";
import { ask, openWriter, provider, quarter } from "./writer.ts";
import type { Writer } from "./writer.ts";

const answer = {
  input: 1000,
  output: 100,
  cacheRead: 400,
  cacheWrite: 50,
  firstTokenMs: 700,
  generationMs: 4000,
  failed: false,
};
const evidence = { directoryRevision: 7, directoryHistory: "a".repeat(64) };

const request = (writer: Writer, caller: string, answered: boolean) =>
  Effect.gen(function* oneRequest() {
    const { routing, usage } = writer;
    const now = yield* Clock.currentTimeMillis;
    const ticket = yield* routing.admit(
      ask(now, "free", caller),
      (admitted, person) =>
        usage.begin(admitted, person.team, person.caller, 37, evidence)
    );
    if (answered) {
      yield* routing.finish(
        ticket,
        { kind: "completed", actual: { requests: 1 } },
        usage.finish(ticket.id, "ok", answer, "terminal", caller)
      );
    }
    return ticket.id;
  });
const people = ["first", "second", "third"];
const answered = (writer: Writer) =>
  Effect.all(people.map((caller) => request(writer, caller, true)));

const settle = (writer: Writer) =>
  writer.usage.flush.pipe(Effect.repeat({ while: (moved) => moved > 0 }));
const certify = (writer: Writer) =>
  writer.usage.certify.pipe(Effect.repeat({ while: (more) => more }));

const recorded = Effect.gen(function* readAttempts() {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{
    delivery: string;
    tokens: number | null;
    usd: number | null;
  }>`SELECT delivery::text, estimate AS usd,
    ((turn->>'input')::int + (turn->>'output')::int) AS tokens
    FROM ledger_attempts ORDER BY bucket, delivery`;
});

// How many requests a release reads from the sealed quarters, by its own query.
const sealed = async (db: Database, release: Release) => {
  const rows = await db.as(
    "pool_ledger",
    release.ledgerQueries.operations({
      from: start,
      to: start + 96 * quarter,
    })
  );
  return rows.reduce((total, { requests }) => total + requests, 0);
};

const savePrices = async (db: Database, release: Release) => {
  await db.as(
    "pool_ledger",
    release.maintenance.savePrices({
      retrieved: start,
      hash: "c".repeat(64),
      rates: {
        [JSON.stringify([provider, "free"])]: {
          input: 1,
          output: 10,
          cache_read: 0.1,
          cache_write: 1.25,
        },
      },
    })
  );
};

export const usageAcross = async (writes: Release, reads: Release) => {
  const db = await installed();
  await takeOver(db, writes);
  await savePrices(db, writes);
  const requests: string[] = [];
  const unanswered: string[] = [];
  const generation = async (
    release: Release,
    use: (writer: Writer) => Effect.Effect<void, unknown, SqlClient.SqlClient>
  ) => {
    await takeOver(db, release);
    db.at(db.now() + 60_000);
    await db.as(
      "pool_writer",
      Effect.gen(function* oneGeneration() {
        const writer = yield* openWriter(release, ["free"]);
        assert.equal(writer.usage.restartTracking, true);
        yield* release.takeover.reportTakeover(writer.token, new Set(), 5000);
        yield* release.adminAudit.adminJournal(writer.token)({
          actor: "administrator",
          action: "models.read",
          account: null,
          outcome: "ok",
        });
        yield* release.adminAudit.adminJournal(writer.token)({
          actor: "administrator",
          action: "sign-in.start",
          account: "free",
          outcome: "refused",
        });
        yield* use(writer);
        yield* writer.close;
      })
    );
  };
  // Tracking starts at the next quarter: seal one, and leave one request answered but not
  // delivered and one without an answer.
  await generation(writes, (writer) =>
    Effect.gen(function* leaveWork() {
      yield* db.pass(start + quarter + 60_000);
      requests.push(...(yield* answered(writer)));
      yield* settle(writer);
      yield* db.pass(start + 2 * quarter + 60_000);
      yield* certify(writer);
      requests.push(...(yield* answered(writer)));
      const cut = yield* request(writer, "first", false);
      unanswered.push(cut);
    })
  );
  assert.equal(await sealed(db, writes), people.length);
  assert.equal(await sealed(db, reads), people.length);

  await generation(reads, (writer) =>
    Effect.gen(function* goOn() {
      yield* settle(writer);
      requests.push(...(yield* answered(writer)));
      yield* settle(writer);
      yield* db.pass(start + 3 * quarter + 60_000);
      yield* certify(writer);
      requests.push(...(yield* answered(writer)));
      yield* settle(writer);
      yield* db.pass(start + 4 * quarter + 60_000);
      yield* certify(writer);
      requests.push(...(yield* answered(writer)));
    })
  );
  await generation(writes, (writer) =>
    Effect.gen(function* takeBack() {
      yield* settle(writer);
      yield* db.pass(start + 5 * quarter + 60_000);
      yield* certify(writer);
      const all = yield* recorded;
      assert.deepEqual(
        all.map(({ delivery }) => delivery).toSorted(),
        [...requests, ...unanswered].toSorted()
      );
      assert.deepEqual(
        all.filter(({ tokens }) => tokens !== 1100),
        unanswered.map((delivery) => ({ delivery, tokens: null, usd: null }))
      );
      assert.ok(
        all.every(({ usd, tokens }) => usd !== null || tokens === null)
      );
    })
  );
  const [closed] = await db.query<{ requests: number }>(`SELECT
    count(*)::int AS requests FROM ledger_attempts
    WHERE bucket IN (SELECT bucket FROM ledger_intervals)`);
  assert.ok(closed && closed.requests > people.length);
  assert.equal(await sealed(db, writes), closed.requests);
  assert.equal(await sealed(db, reads), closed.requests);
  await takeOver(db, reads);
  await checkForRestore(db, reads);
  // Ledger refuses to change a request it has, whichever release sends it again.
  await db.as(
    "pool_writer",
    Effect.gen(function* sendAgain() {
      const sql = yield* SqlClient.SqlClient;
      const [row] = yield* sql<{
        delivery: string;
        turn: typeof reads.ledgerContracts.Turn.Type;
      }>`SELECT delivery::text, turn FROM ledger_attempts LIMIT 1`;
      assert.ok(row);
      const again = { deliveryId: row.delivery, turn: row.turn };
      assert.deepEqual(yield* reads.ingest.record(again), { duplicate: true });
      const other = { ...row.turn, output: 5 };
      const refused = yield* Effect.flip(
        reads.ingest.record({ deliveryId: row.delivery, turn: other })
      );
      assert.equal(refused.reason, "conflict");
    })
  );
};

const refusedIn = (bucket: number) => [
  { bucket, status: "denied", requests: 2 },
  { bucket, status: "failed", requests: 1 },
];
// Requests that were refused before they had an account. This release writes them together with its
// next pass, each as an attempt of its own that never left. Those still in the outbox at the
// takeover have to arrive once. Their quarter gets no seal, as with any other request in it.
export const refusalsAcross = async (writes: Release, reads: Release) => {
  const db = await installed();
  await takeOver(db, writes);
  const refuse = ({ usage }: Writer) =>
    Effect.all(
      people.map((caller, index) =>
        usage.refuse({
          target: { model: "free", provider },
          team: "team",
          caller,
          waitMs: 40,
          // One for a full pool, the others because every account was full.
          denied: index > 0,
        })
      )
    );
  const attempts = async () =>
    await db.query(
      `SELECT bucket::float8 AS bucket, turn->>'status' AS status, count(*)::int AS requests
       FROM ledger_attempts GROUP BY 1, 2 ORDER BY 1, 2`
    );
  const closed = async () =>
    await db.query(
      `SELECT bucket::float8 AS bucket FROM ledger_intervals ORDER BY 1`
    );
  const first = start + quarter;
  await db.as(
    "pool_writer",
    Effect.gen(function* leaveRefusals() {
      const writer = yield* openWriter(writes, ["free"]);
      yield* db.pass(first + 60_000);
      yield* refuse(writer);
      assert.equal(yield* writer.usage.writeRefusals, people.length);
      yield* settle(writer);
      yield* db.pass(first + quarter + 60_000);
      yield* certify(writer);
      yield* refuse(writer);
      assert.equal(yield* writer.usage.writeRefusals, people.length);
      assert.equal(writer.usage.lostRefusals(true), 0);
      yield* writer.close;
    })
  );
  assert.deepEqual(await attempts(), refusedIn(first));
  assert.deepEqual(await closed(), [{ bucket: first }]);
  assert.equal(await sealed(db, writes), people.length);
  assert.equal(await sealed(db, reads), people.length);
  await takeOver(db, reads);
  await db.as(
    "pool_writer",
    Effect.gen(function* deliverRefusals() {
      const writer = yield* openWriter(reads, ["free"]);
      yield* settle(writer);
      yield* db.pass(first + 3 * quarter + 60_000);
      yield* certify(writer);
      yield* writer.close;
    })
  );
  assert.deepEqual(await attempts(), [
    ...refusedIn(first),
    ...refusedIn(first + quarter),
  ]);
  assert.deepEqual(await closed(), [
    { bucket: first },
    { bucket: first + 2 * quarter },
  ]);
  assert.equal(await sealed(db, reads), people.length);
  assert.equal(await sealed(db, writes), people.length);
  await checkForRestore(db, reads);
};

/**
 * What `reads` makes of a quarter of requests, their prices and a request still under way that
 * `writes` stored. Held against what it makes of its own, so a better rule changes both.
 */
const quarterBy = async (writes: Release, reads: Release) => {
  const db = await installed();
  await takeOver(db, writes);
  await savePrices(db, writes);
  const bucket = start + quarter;
  await db.as(
    "pool_writer",
    Effect.gen(function* sealQuarter() {
      const writer = yield* openWriter(writes, ["free"]);
      yield* db.pass(bucket + 60_000);
      yield* answered(writer);
      yield* settle(writer);
      yield* db.pass(bucket + quarter + 60_000);
      yield* certify(writer);
      yield* answered(writer);
      yield* writer.close;
    })
  );
  await takeOver(db, reads);
  await db.as(
    "pool_writer",
    Effect.gen(function* deliver() {
      const writer = yield* openWriter(reads, ["free"]);
      yield* settle(writer);
      yield* writer.close;
    })
  );
  const range = { from: bucket, to: bucket + quarter };
  const rows = await db.as("pool_ledger", reads.intervals.read(range));
  const figures = reads.ledgerQueries.period(
    [range],
    new Map(rows.map((row) => [row.certificate.bucket, row])),
    null,
    true
  );
  const attempts = await db.as("pool_ledger", recorded);
  return { figures, prices: attempts.map(({ usd, tokens }) => [usd, tokens]) };
};

export const figuresAcross = async (writes: Release, reads: Release) => {
  const own = await quarterBy(reads, reads);
  assert.equal(own.figures.state, "complete");
  assert.ok(own.figures.pool !== null);
  assert.equal(own.prices.length, 2 * people.length);
  assert.ok(own.prices.flat().every((value) => value !== null && value > 0));
  assert.deepEqual(await quarterBy(writes, reads), own);
};

const week = 7 * 86_400_000;
const monday = start - (start % 86_400_000);
// A new writer counts nothing in the week it starts in, nor in the one after.
const counting = monday + 2 * week;
const countedWeek = new Date(counting).toISOString().slice(0, 10);

/** `writes` closes a week of tool counts into the outbox, `reads` delivers and shows it. */
export const toolWeeksAcross = async (writes: Release, reads: Release) => {
  const db = await installed();
  await takeOver(db, writes);
  const counted = await db.as(
    "pool_writer",
    Effect.gen(function* collectWeek() {
      const writer = yield* openWriter(writes, ["free"], { tools: true });
      const { tools } = writer.usage;
      assert.ok(tools);
      yield* db.pass(counting + 60_000);
      yield* Effect.all(
        people.map((caller) =>
          Effect.gen(function* oneBatch() {
            const claim = (yield* tools.prepare())();
            assert.equal(
              yield* claim.accept(
                caller,
                [
                  {
                    week: countedWeek,
                    connector: "jira",
                    action: "get_issue",
                    count: 2,
                    failures: 1,
                  },
                ],
                7,
                "a".repeat(64)
              ),
              true
            );
            claim.release();
          })
        )
      );
      yield* db.pass(counting + week + 2 * 86_400_000);
      yield* tools.flush();
      const report = yield* tools.report();
      yield* writer.close;
      return report.weeks.find((row) => row.week === countedWeek);
    })
  );
  assert.equal(counted?.count, 6);
  await takeOver(db, reads);
  await db.as(
    "pool_writer",
    Effect.gen(function* deliverWeek() {
      const writer = yield* openWriter(reads, ["free"], { tools: true });
      assert.deepEqual(yield* writer.usage.flushWeeks, {
        delivered: 1,
        conflict: false,
      });
      assert.deepEqual(yield* writer.usage.flushWeeks, {
        delivered: 0,
        conflict: false,
      });
      yield* writer.close;
      const sql = yield* SqlClient.SqlClient;
      const [row] = yield* sql<{ payload: string }>`SELECT payload
        FROM ledger_tool_weeks WHERE week=${countedWeek}`;
      assert.ok(row);
      assert.deepEqual(
        reads.toolReport.releasedWeek(countedWeek, row.payload),
        counted
      );
    })
  );
  await checkForRestore(db, reads);
};
