import assert from "node:assert/strict";

import { Effect } from "effect";
import { quarter } from "ledger/contracts";
import { afterEach, test, vi } from "vitest";

import { completed } from "../src/team/usage-turn.ts";
import { end, start, usage, writer } from "./team-usage-writer.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

const bucket = end - quarter;
const revision = (directoryRevision: number) => ({
  directoryRevision,
  directoryHistory: "a".repeat(64),
});
const seven = revision(7);
const eight = revision(8);
const owners = ["first", "second", "third"];
const certified = {
  bucket,
  witnessVersion: 1,
  poolSafe: true,
  poolDaySafe: true,
  teams: ["alpha"],
  cells: [{ team: "alpha", provider: "lab", model: "small" }],
  segments: true,
};

for (const status of ["denied", "failed"] as const) {
  test.each(["before", "after", "unchanged"])(
    `a ${status} attempt adds no tokens and changes no certificate (directory order: %s)`,
    async (order) => {
      const pool = writer();
      const extra = async (directory: typeof seven) => {
        const delivery = await pool.admit(bucket, "fourth", directory);
        const outcome = Effect.runSync(completed(delivery, status, true));
        assert.equal(outcome.turn.input, status === "denied" ? 0 : null);
        await pool.settle(outcome, "fourth");
      };
      if (order === "before") {
        await extra(seven);
      }
      await Promise.all(
        owners.map(async (owner, index) => {
          const delivery = await pool.admit(
            bucket,
            owner,
            order === "before" ? eight : seven
          );
          await pool.settle(
            Effect.runSync(
              completed(delivery, "ok", true, {
                ...usage,
                input: 100 + index,
                output: 0,
              })
            ),
            owner
          );
        })
      );
      if (order !== "before") {
        await extra(order === "after" ? eight : seven);
      }
      assert.deepEqual(pool.close(), certified);
    }
  );
}

test("a directory change without another admission leaves the certificates intact", async () => {
  const pool = writer();
  const evidence = revision(7);
  await Promise.all(
    owners.map(async (owner) => {
      await pool.add(bucket, owner, evidence);
    })
  );
  evidence.directoryRevision = 8;
  assert.deepEqual(pool.close(), certified);
});

test.each([
  { reason: "empty owner", owner: "", evidence: seven },
  { reason: "untrimmed owner", owner: " fourth", evidence: seven },
  { reason: "missing directory", owner: "fourth", evidence: null },
  {
    reason: "missing revision",
    owner: "fourth",
    evidence: { ...seven, directoryRevision: undefined },
  },
  { reason: "negative revision", owner: "fourth", evidence: revision(-1) },
  { reason: "fractional revision", owner: "fourth", evidence: revision(0.1) },
  {
    reason: "unsafe revision",
    owner: "fourth",
    evidence: revision(Number.MAX_SAFE_INTEGER + 1),
  },
  {
    reason: "missing history",
    owner: "fourth",
    evidence: { ...seven, directoryHistory: undefined },
  },
  {
    reason: "short history",
    owner: "fourth",
    evidence: { ...seven, directoryHistory: "a".repeat(63) },
  },
  {
    reason: "invalid history",
    owner: "fourth",
    evidence: { ...seven, directoryHistory: "A".repeat(64) },
  },
  {
    reason: "new history",
    owner: "fourth",
    evidence: { ...seven, directoryHistory: "b".repeat(64) },
  },
  { reason: "new revision", owner: "fourth", evidence: eight },
])(
  "$reason cannot revoke a certificate or supply a third witness",
  async ({ owner, evidence }) => {
    const pool = writer();
    const pair = writer();
    await Promise.all(
      [pool, pair].map(async (active) => {
        await active.add(bucket, "first", seven);
        await active.add(bucket, "second", seven);
        await active.add(bucket, owner, evidence);
      })
    );
    await pool.add(bucket, "third", seven);
    assert.deepEqual(pool.close(), certified);
    assert.deepEqual(pair.close(), {
      ...certified,
      poolSafe: false,
      poolDaySafe: false,
      teams: [],
      cells: [],
      segments: false,
    });
  }
);

test("out-of-order settlements credit only the directory at admission", async () => {
  const pool = writer();
  const delayed = await pool.admit(bucket, "first", seven);
  await pool.add(bucket, "second", eight);
  await pool.add(bucket, "third", eight);
  await pool.settle(
    Effect.runSync(completed(delayed, "ok", true, usage)),
    "first"
  );
  const seal = pool.close();
  assert.equal(seal.poolSafe, false);
  assert.equal(seal.poolDaySafe, false);
  assert.deepEqual(seal.teams, []);
  assert.deepEqual(seal.cells, []);
});

test("a day keeps witnesses across quarters despite an intervening directory", async () => {
  const pool = writer();
  await pool.add(start, "first", seven);
  await pool.add(start + quarter, "second", seven);
  await pool.add(bucket, "fourth", eight);
  await pool.add(bucket, "third", seven);
  const seal = pool.close();
  assert.equal(seal.poolDaySafe, true);
  assert.equal(seal.poolSafe, false);
});

test("only positive completions consume the eight directory slots per group", async () => {
  const pool = writer();
  await Promise.all(
    Array.from({ length: 9 }, async (_, index) => {
      const denied = await pool.admit(bucket, "other", revision(index));
      await pool.settle(
        Effect.runSync(completed(denied, "denied", true)),
        "other"
      );
    })
  );
  await Promise.all(
    owners.map(async (owner) => {
      await pool.add(bucket, owner, revision(10));
    })
  );
  assert.deepEqual(pool.close(), certified);
});

test.each([7, 8])(
  "after %i directories, a new directory needs an available slot",
  async (count) => {
    const pool = writer();
    await Promise.all(
      Array.from({ length: count }, async (_, index) => {
        await pool.add(bucket, "other", revision(index));
      })
    );
    await Promise.all(
      owners.map(async (owner) => {
        await pool.add(bucket, owner, revision(10));
      })
    );
    const seal = pool.close();
    const enough = count === 7;
    assert.equal(seal.poolSafe, enough);
    assert.equal(seal.poolDaySafe, enough);
    assert.deepEqual(seal.teams, enough ? certified.teams : []);
    assert.deepEqual(seal.cells, enough ? certified.cells : []);
    assert.equal(seal.segments, enough);
  }
);

test("directory churn neither evicts an existing group nor revokes a certificate", async () => {
  const pool = writer();
  await pool.add(bucket, "first", seven);
  await Promise.all(
    Array.from({ length: 10 }, async (_, index) => {
      await pool.add(bucket, "other", revision(index + 10));
    })
  );
  await pool.add(bucket, "second", seven);
  await pool.add(bucket, "third", seven);
  await pool.add(bucket, "fourth", revision(20));
  assert.deepEqual(pool.close(), certified);
});
