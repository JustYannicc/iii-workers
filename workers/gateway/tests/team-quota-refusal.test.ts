import "iii-effect/private";
import assert from "node:assert/strict";

import { Effect, Fiber } from "effect";
import { SqlClient } from "effect/sql";
import { onTestFinished, test, vi } from "vitest";

import { shares } from "../src/routing/settlements.ts";
import type { State as RouteState } from "../src/routing/store.ts";
import * as dispatch from "../src/team/dispatch.ts";
import { socketDoor } from "../src/team/managed.ts";
import { sonnet } from "./claude-routes.ts";
import { send } from "./team-claude-proxy.ts";
import { owner } from "./team-managed-owner.ts";
import { ordinaryConfig, sidecar } from "./team-ordinary-sidecar.ts";
import { postgres } from "./team-postgres.ts";
import { accepting } from "./team-socket-fixture.ts";
import { directory, vaultFixture } from "./team-vault-fixture.ts";

const quota = { "x-pool-refusal": "quota", "retry-after": "7" };
const later = { ...quota, "retry-after": "9" };
const unsent = { "x-pool-unsent": "1" };

interface State {
  readonly active: readonly unknown[];
  readonly pins: readonly { readonly account: string }[];
  readonly cooldowns: readonly {
    readonly account: string;
    readonly retryAt: number;
  }[];
  readonly settled: RouteState["settled"];
}

const stored = Effect.gen(function* read() {
  const sql = yield* SqlClient.SqlClient;
  const [state] = yield* sql<State>`SELECT body::jsonb->'active' AS active,
    body::jsonb->'pins' AS pins, body::jsonb->'cooldowns' AS cooldowns,
    body::jsonb->'settled' AS settled FROM gateway_route_state`;
  assert.ok(state);
  const turns = yield* sql<{
    turn: string;
  }>`SELECT (turn->>'status') || ' ' || (turn->>'final') AS turn
    FROM gateway_outbox ORDER BY 1`;
  const charged = (account: string) =>
    shares(state.settled)
      .filter(({ bucket }) => bucket.startsWith(`${account}-`))
      .reduce((total, { amount }) => total + amount, 0);
  return {
    active: state.active.length,
    pins: state.pins.map((pin) => pin.account),
    cooldowns: state.cooldowns,
    charged: [charged("one"), charged("two")],
    turns: turns.map(({ turn }) => turn),
  };
});

// One request first: it is served by account one, charges each of the five
// limits that count for its model once and leaves the session's preference there.
const served = { charged: [5, 0], pins: ["one"], turns: ["ok true"] };

const cases = [
  {
    name: "another account serves",
    refusals: [["one", quota]],
    accounts: ["one", "two"],
    status: 200,
    calls: ["one", "two"],
    charged: [5, 5],
    pins: ["two"],
    cooling: ["one"],
    turns: ["denied false", "ok true", "ok true"],
  },
  {
    name: "every account refuses",
    refusals: [
      ["one", quota],
      ["two", later],
    ],
    accounts: ["one", "two"],
    status: 503,
    hint: "9",
    calls: ["one", "two"],
    charged: served.charged,
    pins: served.pins,
    cooling: ["one", "two"],
    turns: ["denied false", "denied true", "ok true"],
  },
  {
    name: "no other account",
    refusals: [["one", quota]],
    accounts: ["one"],
    status: 503,
    calls: ["one"],
    charged: served.charged,
    pins: served.pins,
    cooling: ["one"],
    turns: ["denied true", "ok true"],
  },
  {
    // The caller keeps the refusal's own hint, whatever stops the retry.
    name: "the other account is unreadable",
    refusals: [["one", quota]],
    accounts: ["one", "two"],
    unreadable: ["two"],
    status: 503,
    calls: ["one"],
    charged: served.charged,
    pins: served.pins,
    cooling: ["one"],
    turns: ["denied true", "ok true"],
  },
  {
    // Admitted on the other account, whose reading is gone by its own final
    // check. The caller still gets the refusal, not inventory_unavailable.
    name: "the other account is lost before its final check",
    refusals: [["one", quota]],
    accounts: ["one", "two"],
    lostAtCheck: 3,
    status: 503,
    calls: ["one"],
    charged: served.charged,
    pins: served.pins,
    cooling: ["one"],
    turns: ["denied false", "failed true", "ok true"],
  },
  {
    // As above, but the other account has run out by then.
    name: "the other account runs out before its final check",
    refusals: [["one", quota]],
    accounts: ["one", "two"],
    exhaustedAtCheck: 3,
    status: 503,
    calls: ["one"],
    charged: served.charged,
    pins: served.pins,
    cooling: ["one"],
    turns: ["denied false", "denied true", "ok true"],
  },
  {
    // Only the exact marker proves that nothing was sent.
    name: "a plain 503",
    refusals: [["one", { "retry-after": "7" }]],
    accounts: ["one", "two"],
    status: 502,
    calls: ["one"],
    charged: [10, 0],
    pins: served.pins,
    cooling: [],
    turns: ["failed true", "ok true"],
  },
  {
    name: "an unknown marker",
    refusals: [["one", { ...quota, "x-pool-refusal": "other" }]],
    accounts: ["one", "two"],
    status: 502,
    calls: ["one"],
    charged: [10, 0],
    pins: served.pins,
    cooling: [],
    turns: ["failed true", "ok true"],
  },
  {
    // It says nothing about the account, so that one doesn't rest and keeps
    // the conversation.
    name: "never sent, another account serves",
    refusals: [["one", unsent]],
    accounts: ["one", "two"],
    status: 200,
    calls: ["one", "two"],
    charged: [served.charged[0], served.charged[0]],
    pins: served.pins,
    cooling: [],
    turns: ["failed false", "ok true", "ok true"],
  },
  {
    name: "never sent, every account refuses",
    refusals: [
      ["one", unsent],
      ["two", unsent],
    ],
    accounts: ["one", "two"],
    status: 503,
    hint: "1",
    calls: ["one", "two"],
    charged: served.charged,
    pins: served.pins,
    cooling: [],
    turns: ["failed false", "failed true", "ok true"],
  },
  {
    name: "never sent, no other account",
    refusals: [["one", unsent]],
    accounts: ["one"],
    status: 503,
    hint: "1",
    calls: ["one"],
    charged: served.charged,
    pins: served.pins,
    cooling: [],
    turns: ["failed true", "ok true"],
  },
] as const;

test.each(cases)(
  "a sidecar refusal before the send is settled as unsent ($name)",
  async (want) => {
    const observed = vi.spyOn(dispatch, "authorization");
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    await Effect.runPromise(
      Effect.gen(function* refused() {
        const dir = yield* directory;
        const config = ordinaryConfig(dir, want.accounts);
        const refusals = new Map<string, Record<string, string>>();
        const unreadable = new Set<string>();
        // One final check for the first request, then one for each attempt.
        const checks = { count: () => 0 };
        const { calls } = yield* sidecar(config, {
          refusal: (account) => refusals.get(account),
          unreadable: (account) =>
            unreadable.has(account) ||
            ("lostAtCheck" in want &&
              account === "two" &&
              checks.count() === want.lostAtCheck),
          exhausted: (account) =>
            "exhaustedAtCheck" in want &&
            account === "two" &&
            checks.count() === want.exhaustedAtCheck,
        });
        const active = yield* owner(config, yield* vaultFixture, 1);
        const services = observed.mock.calls[0]?.[0];
        assert.ok(services);
        const decisions = vi.spyOn(services.router, "checkDispatch");
        active.slowAccess();
        checks.count = () => decisions.mock.calls.length;
        const socket = `${dir}/models`;
        const failed = yield* socketDoor(socket, accepting).open(active.door);
        const ask = Effect.raceFirst(send(socket, sonnet, "caller"), failed);
        assert.equal((yield* ask).status, 200);
        const { charged, pins, turns } = yield* stored;
        assert.deepEqual({ charged, pins, turns }, served);
        calls.length = 0;
        for (const [account, headers] of want.refusals) {
          refusals.set(account, headers);
        }
        if ("unreadable" in want) {
          for (const account of want.unreadable) {
            unreadable.add(account);
          }
        }
        const before = Date.now();
        const response = yield* ask;
        assert.equal(response.status, want.status);
        assert.deepEqual(calls, want.calls);
        const after = yield* stored;
        assert.equal(after.active, 0);
        assert.deepEqual(after.charged, want.charged);
        assert.deepEqual(after.pins, want.pins);
        assert.deepEqual(after.turns, want.turns);
        assert.deepEqual(
          after.cooldowns.map(({ account }) => account).toSorted(),
          want.cooling
        );
        for (const { retryAt } of after.cooldowns) {
          assert.ok(retryAt >= before + 7000 && retryAt <= Date.now() + 9000);
        }
        if (want.status === 503) {
          const names = response.headers.map((value) => value.toLowerCase());
          assert.equal(
            response.headers[names.indexOf("retry-after") + 1],
            "hint" in want ? want.hint : "7"
          );
          assert.ok(response.body.includes("unavailable"));
          assert.ok(!response.body.includes("inventory_unavailable"));
        }
        yield* Fiber.interrupt(active.service);
      }).pipe(Effect.scoped, Effect.provide(postgres), Effect.timeout(10_000))
    );
  }
);
