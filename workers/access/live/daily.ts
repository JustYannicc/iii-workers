import assert from "node:assert/strict";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { call, layer } from "iii-effect";
import type { Generation } from "iii-effect-adapters/generation";

import {
  readMarker,
  refusal,
  repoRoot,
} from "../../../scripts/scratch-engine.ts";
import { dailyEnrollment, DailyEnrollmentError } from "../src/contracts.ts";
import { readDaily } from "../src/daily.ts";
import { enrollmentDigest } from "../src/enrollment.ts";
import { counts, issue, login } from "../src/keys.ts";
import type { Transaction } from "../src/keys.ts";
import type { Policy } from "../src/trust.ts";

const midnight = (date: number) => Date.UTC(2024, 3, date);
const span = (from: number, to: number) => ({ from, to });
const early = midnight(3) - 3_600_000;
const first = span(midnight(1), midnight(2));
const short = span(first.to, early);
const long = span(early, midnight(4));
const removal = span(long.to, midnight(5));
const small = span(removal.to, midnight(6));
const empty = span(small.to, midnight(7));
const range = { windows: [first, short, long, removal, small, empty] };
const expected = {
  verified: true,
  days: [
    { ...first, total: 7 },
    { ...short, total: 7 },
    { ...long, total: 7 },
    { ...removal, total: 6 },
    { ...small, total: 5 },
    { ...empty, total: 0 },
  ],
};

// Populate earlier dates with Access's own counter, leaving the live directory alone.
export const dailyProof = (policy: Policy, token: Generation) =>
  Effect.gen(function* verifyDaily() {
    const sql = yield* SqlClient.SqlClient;
    // Only this fixture backdates rows outside the directory transaction.
    const pinFixture = sql`UPDATE access_directory
      SET document=jsonb_set(document::jsonb,'{enrollmentDigest}',to_jsonb(${enrollmentDigest(sql)}))::text`;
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
    // The same pool total must survive transfers in either direction.
    staff.splice(0, 1);
    support.push("a");
    yield* record(Date.UTC(2024, 3, 2, 12));
    support.pop();
    staff.push("a");
    yield* record(long.to - 60_000);
    tx.state.users = users.filter(({ id }) => id !== "e");
    yield* record(long.to);
    staff.pop();
    support.push("a");
    yield* record(long.to + 60_000);
    support.splice(1, 1);
    yield* record(Date.UTC(2024, 3, 5, 12));
    tx.state.users = [];
    yield* record(Date.UTC(2024, 3, 6, 12));
    yield* pinFixture;
    assert.deepEqual(yield* readDaily(range, token), expected);
    assert.deepEqual(yield* readDaily({ windows: [small] }, token), {
      verified: true,
      days: [{ ...small, total: 5 }],
    });
    const full = Array.from({ length: 192 }, (_, i) =>
      span(midnight(i + 7), midnight(i + 8))
    );
    assert.deepEqual(yield* readDaily({ windows: full }, token), {
      verified: true,
      days: full.map(({ from, to }) => ({ from, to, total: 0 })),
    });
    const future = yield* Effect.flip(
      readDaily(
        { windows: [span(Date.UTC(9999, 0, 1), Date.UTC(9999, 0, 2))] },
        token
      )
    );
    assert.equal(future.reason, "incomplete_history");
    const prior = span(midnight(0), midnight(1));
    assert.deepEqual(yield* readDaily({ windows: [prior, first] }, token), {
      verified: true,
      days: [
        { ...prior, total: null },
        { ...first, total: 7 },
      ],
    });
    const stale = yield* Effect.flip(
      readDaily(range, { ...token, generation: token.generation + 1 })
    );
    assert.equal(stale.reason, "unavailable");
    yield* sql`INSERT INTO access_enrollment (team,at_ms,enrolled)
      SELECT 'extra-' || n, ${empty.to}::bigint, 1 FROM generate_series(1,129) n`;
    yield* pinFixture;
    const expanded = span(empty.to, midnight(8));
    assert.deepEqual(yield* readDaily({ windows: [first, expanded] }, token), {
      verified: true,
      days: [
        { ...first, total: 7 },
        { ...expanded, total: 129 },
      ],
    });
  });

export const checkDailyCall = async () => {
  const url = readMarker(repoRoot)?.url;
  assert.ok(url !== undefined);
  assert.equal(refusal(url, repoRoot, {}), undefined);
  const invoke = (name: string) =>
    call(dailyEnrollment, range).pipe(
      Effect.provide(
        layer({ name, version: "0.0.0", description: "Enrollment test", url })
      )
    );
  const refused = await Effect.runPromise(Effect.flip(invoke("other-worker")));
  assert.ok(refused instanceof DailyEnrollmentError);
  assert.equal(refused.reason, "unavailable");
  assert.deepEqual(await Effect.runPromise(invoke("ledger")), expected);
};
