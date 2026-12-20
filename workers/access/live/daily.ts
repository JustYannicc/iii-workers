import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import type { Generation } from "iii-effect-adapters/generation";

import { dailyEnrollment } from "../src/contracts.ts";
import { readDaily } from "../src/daily.ts";
import { counts, issue, login } from "../src/keys.ts";
import type { Transaction } from "../src/keys.ts";
import type { Policy } from "../src/trust.ts";

const range = { from: "2024-04-01", to: "2024-04-06" };
const day = (
  date: string,
  total: number,
  service: number | string,
  team: number | string
) => ({
  day: date,
  total,
  teams: [
    { team: "service", enrolled: service },
    { team: "team", enrolled: team },
  ],
});
const hidden = "unavailable";
const expected = {
  days: [
    day("2024-04-01", 7, 3, 4),
    day("2024-04-02", 7, 4, 3),
    day("2024-04-03", 6, 3, 3),
    day("2024-04-04", 5, hidden, hidden),
    day("2024-04-05", 0, hidden, hidden),
  ],
};

// Populate earlier dates with Access's own counter, leaving the live directory alone.
export const dailyProof = (policy: Policy, token: Generation) =>
  Effect.gen(function* verifyDaily() {
    const sql = yield* SqlClient.SqlClient;
    const staff = ["a", "b", "c", "d"];
    const support = ["e", "f", "g"];
    const users = [...staff, ...support].map((id) => ({
      id,
      active: true,
      userName: `private-${id}@example.org`,
      externalId: `subject-${id}`,
    }));
    const tx: Transaction = {
      now: Date.UTC(2024, 3, 1, 12),
      policy,
      audit: [],
      state: {
        users,
        credentials: [],
        counters: [],
        revision: 1,
        groups: [
          {
            id: "group-a",
            externalId: "staff",
            displayName: "First group",
            members: staff,
          },
          {
            id: "group-b",
            externalId: "support",
            displayName: "Second group",
            members: support,
          },
        ],
      },
    };
    const record = (at: number) =>
      Effect.gen(function* insertCounts() {
        for (const [team, enrolled] of counts(tx.state, policy)) {
          yield* sql`INSERT INTO access_enrollment (team,at_ms,enrolled)
          VALUES (${team},${at}::bigint,${enrolled})`;
        }
      });
    for (let i = 0; i < 2; i += 1) {
      const { session } = login(tx, "subject-a", 1);
      issue(tx, session, "short", false);
    }
    assert.equal(tx.state.credentials.length, 4);
    yield* record(tx.now);
    staff.splice(0, 1);
    support.push("a");
    yield* record(Date.UTC(2024, 3, 2, 12));
    tx.state.users = users.filter(({ id }) => id !== "e");
    yield* record(Date.UTC(2024, 3, 3));
    support.splice(1, 1);
    yield* record(Date.UTC(2024, 3, 4, 12));
    tx.state.users = [];
    yield* record(Date.UTC(2024, 3, 5, 12));
    assert.deepEqual(yield* readDaily(range, token), expected);
    assert.deepEqual(
      yield* readDaily({ from: "2024-04-04", to: "2024-04-05" }, token),
      { days: expected.days.slice(3, 4) }
    );
    const future = yield* Effect.flip(
      readDaily({ from: "9999-01-01", to: "9999-01-02" }, token)
    );
    assert.equal(future.reason, "incomplete_history");
    const missing = yield* Effect.flip(
      readDaily({ ...range, from: "2024-03-31" }, token)
    );
    assert.equal(missing.reason, "incomplete_history");
    const stale = yield* Effect.flip(
      readDaily(range, { ...token, generation: token.generation + 1 })
    );
    assert.equal(stale.reason, "unavailable");
    yield* sql`INSERT INTO access_enrollment (team,at_ms,enrolled)
      SELECT 'extra-' || n, ${Date.UTC(2024, 3, 6)}::bigint, 0 FROM generate_series(1,127) n`;
    const overflow = yield* Effect.flip(
      readDaily({ ...range, to: "2024-04-07" }, token)
    );
    assert.equal(overflow.reason, "too_many_teams");
  });

export const checkDailyCall = () => {
  const output = execFileSync(
    "pnpm",
    ["call", dailyEnrollment.id, JSON.stringify(range)],
    {
      cwd: "../..",
      env: { PATH: process.env.PATH, HOME: process.env.HOME },
      encoding: "utf-8",
    }
  );
  // Compare the entire wire result, including its keys, against the allowlist.
  const result: unknown = JSON.parse(
    output.slice(output.indexOf("{\n"), output.lastIndexOf("}") + 1)
  );
  assert.deepEqual(result, expected);
};
