import assert from "node:assert/strict";

import { Effect } from "effect";
import { Reactivity } from "effect/reactivity";
import { SqlClient, SqlError } from "effect/sql";
import type { SqlConnection } from "effect/sql";
import { TestClock } from "effect/testing";
import { test, vi } from "vitest";

import { quarter } from "../src/contracts.ts";
import type { Commitments } from "../src/hourly-evidence.ts";
import { readHourlyUsage } from "../src/hourly-reader.ts";
import { LedgerError } from "../src/ingest.ts";
import {
  commitments,
  end,
  idle,
  now,
  start,
  stored,
  trust,
  zone,
} from "./hourly-evidence-fixture.ts";
import type { Stored } from "./hourly-evidence-fixture.ts";
import { reportClient } from "./report-client.ts";

const good = commitments(idle);
const bodies = (rows: readonly Stored[]) => rows.map(({ body }) => ({ body }));

const outcome = async (
  execute: SqlConnection.Connection["execute"],
  trusted: Commitments,
  at = now
) => {
  vi.stubEnv("LEDGER_ZONE", zone);
  try {
    return await Effect.runPromise(
      Effect.result(
        Effect.gen(function* readHours() {
          yield* TestClock.setTime(at);
          const client = yield* reportClient(execute);
          return yield* readHourlyUsage(trusted).pipe(
            Effect.provideService(SqlClient.SqlClient, client)
          );
        })
      ).pipe(Effect.provide([Reactivity.layer, TestClock.layer()]))
    );
  } finally {
    vi.unstubAllEnvs();
  }
};
const unknownHours = (result: Awaited<ReturnType<typeof outcome>>) => {
  assert.equal(result._tag, "Success");
  const hours = result._tag === "Success" ? result.success.hours : [];
  assert.equal(hours.length, 48);
  return hours.flatMap((h, i) => (h.usage === null ? [i] : []));
};
const noQuery = () => Effect.die("no query expected");

test("reads the text of each stored row for exactly the two preceding local days", async () => {
  const result = await outcome((text, params) => {
    assert.match(
      text,
      /to_jsonb\(i\)::text AS body FROM ledger_intervals AS i/u
    );
    assert.match(text, /ORDER BY bucket/u);
    assert.deepEqual(params, [start, end]);
    return Effect.succeed(bodies(idle));
  }, good);
  assert.deepEqual(unknownHours(result), []);
});

test("a changed row leaves only its hour unknown", async () => {
  const erased = idle.with(
    5,
    stored(start + 5 * quarter, [{ team: "x" }], start + 5 * quarter)
  );
  const result = await outcome(() => Effect.succeed(bodies(erased)), good);
  assert.deepEqual(unknownHours(result), [1]);
});

test("a committed row whose key disagrees with its certificate leaves its hour unknown", async () => {
  const swapped = idle.with(
    5,
    stored(start + 5 * quarter, [], start + 4 * quarter)
  );
  const result = await outcome(
    () => Effect.succeed(bodies(swapped)),
    commitments(swapped)
  );
  assert.deepEqual(unknownHours(result), [1]);
});

test("a committed but malformed row leaves only its hour unknown", async () => {
  const nulled = idle.with(7, {
    bucket: start + 7 * quarter,
    body: JSON.stringify({
      bucket: start + 7 * quarter,
      cells: [],
      certificate: null,
    }),
  });
  const result = await outcome(
    () => Effect.succeed(bodies(nulled)),
    commitments(nulled)
  );
  assert.deepEqual(unknownHours(result), [1]);
});

test("stale evidence reads nothing and withholds every hour", async () => {
  const result = await outcome(noQuery, good, end + trust.maxAgeMs + 1);
  assert.equal(unknownHours(result).length, 48);
});

test("evidence that goes stale during the query withholds every hour", async () => {
  const result = await outcome(
    () => TestClock.adjust(trust.maxAgeMs).pipe(Effect.as(bodies(idle))),
    good
  );
  assert.equal(unknownHours(result).length, 48);
});

test("a day of unequal length reads no rows", async () => {
  // Berlin skips an hour on 29 March 2026; the next day reads 28 and 29 March.
  const result = await outcome(noQuery, good, Date.UTC(2026, 2, 30, 9));
  assert.equal(result._tag, "Success");
  const report = result._tag === "Success" ? result.success : undefined;
  assert.equal(report?.unequalExposure, true);
  assert.deepEqual(report?.hours, []);
});

test("a database failure is only an incomplete LedgerError", async () => {
  const result = await outcome(
    () =>
      Effect.fail(
        new SqlError.SqlError({
          reason: new SqlError.UnknownError({
            cause: new Error("synthetic"),
            message: "synthetic",
            operation: "execute",
          }),
        })
      ),
    good
  );
  assert.equal(result._tag, "Failure");
  const error = result._tag === "Failure" ? result.failure : undefined;
  assert.ok(error instanceof LedgerError);
  assert.equal(error.reason, "incomplete");
});
