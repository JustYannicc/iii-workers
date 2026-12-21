import assert from "node:assert/strict";

import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { quarter } from "ledger/contracts";
import { test } from "vitest";

import { admissionQuarter } from "../src/team/admission-quarter.ts";

const first = 10 * quarter;
const next = first + quarter;
const select = async (database: number[], local: number, closed?: number) => {
  const locks: number[] = [];
  const gaps: number[] = [];
  const time = Effect.sync(() => {
    const sample = database.shift();
    assert.ok(sample !== undefined);
    return sample;
  });
  const choose = admissionQuarter(
    time,
    (bucket) =>
      Effect.sync(() => {
        locks.push(bucket);
        return bucket !== closed;
      }),
    (bucket) => {
      gaps.push(bucket);
    }
  );
  const result = await Effect.runPromise(
    TestClock.setTime(local).pipe(
      Effect.andThen(choose),
      Effect.result,
      Effect.provide(TestClock.layer())
    )
  );
  return {
    locks,
    gaps,
    answer: result._tag === "Success" ? result.success : result.failure._tag,
  };
};

test("relock once when PostgreSQL crosses the boundary under lock", async () => {
  assert.deepEqual(await select([next - 1, next, next], next - 1, first), {
    locks: [first, next],
    gaps: [],
    answer: next,
  });
  assert.deepEqual(await select([next - 1, next - 1], next, first), {
    locks: [first],
    gaps: [],
    answer: "InvalidAttempt",
  });
  assert.deepEqual(await select([first, first], first, first), {
    locks: [first],
    gaps: [],
    answer: "InvalidAttempt",
  });
});

test.each([-1001, -1000, -999, -50, -20, -1, 1, 20, 50, 999, 1000, 1001])(
  "the database selects the locked quarter across a %i ms offset",
  async (offset) => {
    const database = next + Math.min(0, offset);
    const local = database - offset;
    const bucket = database === next ? next : first;
    const allowed = Math.abs(offset) <= 1000;
    assert.deepEqual(await select([database, database, database], local), {
      locks: [bucket],
      gaps: allowed ? [] : [bucket],
      answer: allowed ? bucket : "InvalidAttempt",
    });
  }
);

test("a second crossing, persistent skew or a rollback cannot reserve a ticket", async () => {
  for (const answer of await Promise.all(
    [next - 1, next + quarter].map(
      async (sample) => await select([first, next, sample], next)
    )
  )) {
    assert.deepEqual(answer, {
      locks: [first, next],
      gaps: [first],
      answer: "InvalidAttempt",
    });
  }
  assert.deepEqual(
    await select([first, first + 2 * quarter], first + 2 * quarter),
    {
      locks: [first],
      gaps: [first],
      answer: "InvalidAttempt",
    }
  );
  assert.deepEqual(await select([first, first - quarter], first), {
    locks: [first],
    gaps: [first],
    answer: "InvalidAttempt",
  });
  assert.deepEqual(await select([first, first], first - quarter), {
    locks: [first],
    gaps: [first],
    answer: "InvalidAttempt",
  });
});

test("a clock moving backwards cannot be mistaken for the other clock crossing", async () => {
  assert.deepEqual(await select([first, first - quarter], next), {
    locks: [first],
    gaps: [first],
    answer: "InvalidAttempt",
  });
});
