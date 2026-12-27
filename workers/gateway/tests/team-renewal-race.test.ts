// A lock on one account that appears between the choice of that account and
// the check right before the send. A trigger writes the journal row in the
// transaction that admits the request, so the check is the first to see it.
import "iii-effect/private";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect, Fiber } from "effect";
import { SqlClient } from "effect/sql";
import { test } from "vitest";

import { socketDoor } from "../src/team/managed.ts";
import { sonnet } from "./claude-routes.ts";
import { send } from "./team-claude-proxy.ts";
import { owner } from "./team-managed-owner.ts";
import { ordinaryConfig, sidecar } from "./team-ordinary-sidecar.ts";
import { postgres } from "./team-postgres.ts";
import { accepting } from "./team-socket-fixture.ts";
import { directory, vaultFixture } from "./team-vault-fixture.ts";

interface Lock {
  readonly account: string;
  readonly operation?: "refresh" | "account.sign_in" | "account.retire";
  readonly phase?: string;
  readonly outcome?: "uncertain";
}

interface State {
  readonly active: readonly unknown[];
  readonly pins: readonly { readonly account: string }[];
  readonly cooldowns: readonly unknown[];
  readonly settled: readonly {
    readonly bucket: string;
    readonly amount: number;
  }[];
}

// Each admission takes the next planned lock, if there is one.
const planLocks = (locks: readonly Lock[]) =>
  Effect.gen(function* plan() {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE planned (place int PRIMARY KEY, account text,
      operation text, phase text, outcome text)`;
    yield* sql`CREATE FUNCTION lock_account() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        WITH next AS (DELETE FROM planned
          WHERE place=(SELECT min(place) FROM planned) RETURNING *)
        INSERT INTO pool_account_audit
          (id,pool,generation,account,operation,phase,outcome,resolved_at)
          SELECT gen_random_uuid(),l.pool,l.generation,next.account,next.operation,
            next.phase,next.outcome,
            CASE WHEN next.outcome IS NULL THEN NULL ELSE clock_timestamp() END
          FROM next, pool_leases l;
        RETURN NEW;
      END $$`;
    yield* sql`CREATE TRIGGER lock_account AFTER INSERT ON gateway_outbox
      FOR EACH ROW EXECUTE FUNCTION lock_account()`;
    for (const [place, lock] of locks.entries()) {
      const { account, operation = "refresh", phase = "claimed" } = lock;
      yield* sql`INSERT INTO planned VALUES (${place},${account},${operation},
        ${phase},${lock.outcome ?? null})`;
    }
  });

const stored = Effect.gen(function* read() {
  const sql = yield* SqlClient.SqlClient;
  const [state] = yield* sql<State>`SELECT body::jsonb->'active' AS active,
    body::jsonb->'pins' AS pins, body::jsonb->'cooldowns' AS cooldowns,
    body::jsonb->'settled' AS settled FROM gateway_route_state`;
  assert.ok(state);
  const turns = yield* sql<{
    turn: string;
  }>`SELECT concat_ws(' ', turn->>'status', turn->>'final', turn->>'input') AS turn
    FROM gateway_outbox ORDER BY 1`;
  const charged = (account: string) =>
    state.settled
      .filter(({ bucket }) => bucket.startsWith(`${account}-`))
      .reduce((total, { amount }) => total + amount, 0);
  return {
    active: state.active.length,
    cooling: state.cooldowns.length,
    pins: state.pins.map((pin) => pin.account),
    charged: [charged("one"), charged("two")],
    turns: turns.map(({ turn }) => turn),
  };
});

// The first request is served by account one: it charges each of the five
// limits that count for its model once and leaves the conversation's preference there.
const served = { active: 0, cooling: 0, charged: [5, 0], pins: ["one"] };
const refused = {
  status: 503,
  calls: [],
  after: { ...served, turns: ["failed true 0", "ok true 2"] },
};
const cases: readonly {
  readonly name: string;
  readonly accounts?: readonly string[];
  readonly locks: readonly Lock[];
  readonly exhausted?: string;
  readonly refuses?: string;
  readonly want: {
    readonly status: number;
    readonly calls: readonly string[];
    readonly after: Effect.Success<typeof stored>;
  };
}[] = [
  {
    // The conversation stays with account one: it is back in a moment.
    name: "another account serves",
    locks: [{ account: "one" }],
    want: {
      status: 200,
      calls: ["two"],
      after: {
        ...served,
        charged: [5, 5],
        turns: ["failed false 0", "ok true 2", "ok true 2"],
      },
    },
  },
  {
    name: "a renewal still waiting for other turns",
    locks: [{ account: "one", phase: "draining" }],
    want: {
      status: 200,
      calls: ["two"],
      after: {
        ...served,
        charged: [5, 5],
        turns: ["failed false 0", "ok true 2", "ok true 2"],
      },
    },
  },
  {
    name: "no other account",
    accounts: ["one"],
    locks: [{ account: "one" }],
    want: refused,
  },
  {
    name: "the other account has nothing left",
    locks: [{ account: "one" }],
    exhausted: "two",
    want: refused,
  },
  {
    // The proxy found the limit after the writer's check: no provider was
    // asked, so the last turn has known zero usage and counts as failed.
    name: "the proxy refuses the other account on quota",
    locks: [{ account: "one" }],
    refuses: "two",
    want: {
      ...refused,
      calls: ["two"],
      after: {
        ...served,
        cooling: 1,
        turns: ["failed false 0", "failed true 0", "ok true 2"],
      },
    },
  },
  {
    // One more choice, never two.
    name: "the other account starts to renew as well",
    locks: [{ account: "one" }, { account: "two" }],
    want: {
      ...refused,
      after: {
        ...served,
        turns: ["failed false 0", "failed true 0", "ok true 2"],
      },
    },
  },
  {
    name: "a renewal nobody can vouch for",
    locks: [{ account: "one", outcome: "uncertain" }],
    want: refused,
  },
  {
    name: "a sign-in by a person",
    locks: [{ account: "one", operation: "account.sign_in" }],
    want: refused,
  },
  {
    name: "a sign-out",
    locks: [
      { account: "one", operation: "account.retire", phase: "disconnecting" },
    ],
    want: refused,
  },
];

const quota = { "x-pool-refusal": "quota", "retry-after": "60" };

const serving = (
  accounts: readonly string[],
  exhausted: (account: string) => boolean,
  refuses: (account: string) => boolean = () => false
) =>
  Effect.gen(function* open() {
    const dir = yield* directory;
    const config = ordinaryConfig(dir, accounts);
    const { calls } = yield* sidecar(config, {
      exhausted,
      refusal: (account) => (refuses(account) ? quota : undefined),
    });
    const active = yield* owner(config, yield* vaultFixture, 1);
    const socket = `${dir}/models`;
    const failed = yield* socketDoor(socket, accepting).open(active.door);
    const ask = Effect.raceFirst(send(socket, sonnet, randomUUID()), failed);
    return { active, ask, calls };
  });

test.each(cases)(
  "an account locked right before the send ($name)",
  async ({ accounts = ["one", "two"], locks, exhausted, refuses, want }) => {
    await Effect.runPromise(
      Effect.gen(function* locked() {
        let short = false;
        const { active, ask, calls } = yield* serving(
          accounts,
          (account) => short && account === exhausted,
          (account) => short && account === refuses
        );
        assert.equal((yield* ask).status, 200);
        assert.deepEqual(yield* stored, { ...served, turns: ["ok true 2"] });
        calls.length = 0;
        short = true;
        yield* planLocks(locks);
        active.slowAccess();
        const response = yield* ask;
        assert.equal(response.status, want.status);
        assert.deepEqual(calls, want.calls);
        assert.deepEqual(yield* stored, want.after);
        if (want.status === 503) {
          const names = response.headers.map((value) => value.toLowerCase());
          assert.equal(response.headers[names.indexOf("retry-after") + 1], "5");
          assert.ok(response.body.includes("inventory_unavailable"));
        }
        yield* Fiber.interrupt(active.service);
      }).pipe(Effect.scoped, Effect.provide(postgres), Effect.timeout(10_000))
    );
  }
);

test("a conversation goes back after the renewal, and a new one stays where it began", async () => {
  await Effect.runPromise(
    Effect.gen(function* conversations() {
      const { active, ask, calls } = yield* serving(
        ["one", "two"],
        () => false
      );
      const sql = yield* SqlClient.SqlClient;
      yield* planLocks([{ account: "one" }]);
      active.slowAccess();
      // Nobody has served this conversation yet, so account two keeps it.
      assert.equal((yield* ask).status, 200);
      assert.deepEqual((yield* stored).pins, ["two"]);
      yield* sql`UPDATE pool_account_audit SET outcome='applied', resolved_at=clock_timestamp()`;
      yield* sql`INSERT INTO planned VALUES (1,'two','refresh','claimed',NULL)`;
      // Now account two renews: one turn goes to account one, the next returns.
      assert.equal((yield* ask).status, 200);
      assert.deepEqual((yield* stored).pins, ["two"]);
      yield* sql`UPDATE pool_account_audit SET outcome='applied', resolved_at=clock_timestamp()`;
      assert.equal((yield* ask).status, 200);
      assert.deepEqual(calls, ["two", "one", "two"]);
      yield* Fiber.interrupt(active.service);
    }).pipe(Effect.scoped, Effect.provide(postgres), Effect.timeout(10_000))
  );
});
