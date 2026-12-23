// Contract v3.3 rows 7, 8, 11 and 12 at the managed worker's socket: the
// administrator session gate, the steps, and pool_admin_audit.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { connect } from "node:net";
import pathsNode from "node:path";

import { AccessExchangeError, AccessVerificationError } from "access/client";
import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { acquire, createLeaseTable } from "iii-effect-adapters/generation";
import { test } from "vitest";

import { refusal } from "../src/routing/types.ts";
import { adminJournal } from "../src/team/managed-admin-audit.ts";
import { serveAdmin } from "../src/team/managed-admin.ts";
import { managedRoutes } from "../src/team/managed-http.ts";
import type { DoorOptions } from "../src/team/transport.ts";
import {
  ADMIN,
  byDefault,
  DEVICE,
  each,
  ends,
  GONE,
  harness,
  KEY_ID,
  MARKER,
  post,
  principal,
  rowOf,
  stale,
  thrown,
  unusedExchange,
} from "./team-managed-admin-fixture.ts";
import type { AuditRow, Router, Verify } from "./team-managed-admin-fixture.ts";
import { postgres } from "./team-postgres.ts";
import { accepting, directory, open } from "./team-socket-fixture.ts";

const admin = [7, 8, 11, 12] as const;
type AdminRow = (typeof admin)[number];
const bodies = {
  7: '{"offset":0}',
  8: JSON.stringify({ credential: KEY_ID }),
  11: '{"provider":"codex","model":"gpt-x","enabled":false,"revision":3}',
  12: "{}",
} as const satisfies Record<AdminRow, string>;
const actions = {
  7: "keys.list",
  8: "keys.revoke",
  11: "models.set-enabled",
  12: "models.read",
} as const satisfies Record<AdminRow, string>;

test("rows 7, 8, 11 and 12 refuse a device session with 403, reach nothing, and journal the refusal", async () => {
  await each(admin, async (number) => {
    const { calls, audit } = await harness({}, async (path) => {
      const answer = await post(path, number, DEVICE, bodies[number]);
      assert.equal(answer.status, 403, `row ${number}`);
      assert.equal(answer.body, '{"error":"access_denied"}');
    });
    assert.deepEqual(calls.list, []);
    assert.deepEqual(calls.revoke, []);
    assert.deepEqual(calls.changes, []);
    assert.equal(calls.catalog, 0);
    assert.deepEqual(audit, [
      {
        actor: "member-1",
        action: actions[number],
        account: null,
        outcome: "refused",
      },
    ]);
  });
});

test("a session that does not verify, an administrator session past its 15 minutes included, is 401 with no journal row", async () => {
  await each(admin, async (number) => {
    const { calls, audit } = await harness({}, async (path) => {
      const answer = await post(path, number, GONE, bodies[number]);
      assert.equal(answer.status, 401, `row ${number}`);
      assert.equal(answer.body, '{"error":"access_denied"}');
    });
    assert.equal(calls.verify, 1);
    assert.deepEqual([calls.list, calls.revoke, calls.changes], [[], [], []]);
    assert.deepEqual(audit, []);
  });
});

test("an administrator session reported expired by the worker's own clock is refused", async () => {
  const { calls, audit } = await harness({ verify: stale }, async (path) => {
    const answer = await post(path, 12, ADMIN);
    assert.equal(answer.status, 403);
  });
  assert.equal(calls.catalog, 0);
  assert.deepEqual(
    audit.map((row) => row.outcome),
    ["refused"]
  );
});

test("a session that ends between the two checks is refused before anything acts, and journaled once", async () => {
  await each(admin, async (number) => {
    const { calls, audit } = await harness({ verify: ends }, async (path) => {
      const answer = await post(path, number, ADMIN, bodies[number]);
      assert.equal(answer.status, 401, `row ${number}`);
    });
    assert.deepEqual([calls.list, calls.revoke, calls.changes], [[], [], []]);
    assert.equal(calls.catalog, 0);
    assert.deepEqual(audit, [
      {
        actor: "admin-1",
        action: actions[number],
        account: null,
        outcome: "refused",
      },
    ]);
  });
});

test("a second check that names another caller or drops the administrator is 403", async () => {
  const others: Verify[] = [
    (session, call) =>
      call === 1 ? byDefault(session, call) : principal("admin-2", true),
    (session, call) =>
      call === 1 ? byDefault(session, call) : principal("admin-1", false),
  ];
  await each(others, async (verify) => {
    const { calls, audit } = await harness({ verify }, async (path) => {
      const answer = await post(path, 12, ADMIN);
      assert.equal(answer.status, 403);
    });
    assert.equal(calls.catalog, 0);
    assert.deepEqual(
      audit.map((row) => [row.actor, row.outcome]),
      [["admin-1", "refused"]]
    );
  });
});

test("row 7 lists one page through Access's key administration; Access records it, so no pool row", async () => {
  const { calls, audit } = await harness({}, async (path) => {
    const answer = await post(path, 7, ADMIN, '{"offset":64}');
    assert.equal(answer.status, 200);
    assert.deepEqual(JSON.parse(answer.body), {
      keys: [{ credential: KEY_ID, kind: "static", expiresAt: 9 }],
      next: null,
    });
  });
  assert.deepEqual(calls.list, [64]);
  assert.deepEqual(audit, []);
});

test("row 8 revokes exactly the named key; refusals and uncertain outcomes are journaled", async () => {
  const cases: [
    string,
    () => Promise<{ revoked: true }>,
    number,
    string,
    string | null,
  ][] = [
    [
      "revoked",
      async () => await Promise.resolve({ revoked: true } as const),
      200,
      '{"revoked":true}',
      null,
    ],
    [
      "missing",
      async () => await Promise.reject(new AccessVerificationError("missing")),
      404,
      '{"error":"key_missing"}',
      "refused",
    ],
    [
      "may have applied",
      async () =>
        await Promise.reject(new AccessExchangeError("outcome_unknown")),
      502,
      '{"error":"outcome_unknown"}',
      "uncertain",
    ],
    [
      "nothing sent",
      async () => await Promise.reject(new AccessExchangeError("unavailable")),
      503,
      '{"error":"managed_unavailable"}',
      "refused",
    ],
    [
      "a message",
      async () => await Promise.reject(new Error(MARKER)),
      502,
      '{"error":"outcome_unknown"}',
      "uncertain",
    ],
  ];
  await each(cases, async ([name, revoke, status, body, outcome]) => {
    const { calls, audit, logs } = await harness(
      { keys: { revokeKey: revoke } },
      async (path) => {
        const answer = await post(path, 8, ADMIN, bodies[8]);
        assert.equal(answer.status, status, name);
        assert.equal(answer.body, body, name);
        assert.ok(!answer.text.includes(MARKER), name);
      }
    );
    assert.deepEqual(calls.revoke, [KEY_ID], name);
    assert.deepEqual(
      audit.map((row) => row.outcome),
      outcome === null ? [] : [outcome],
      name
    );
    assert.ok(!JSON.stringify([audit, logs]).includes(MARKER), name);
  });
});

// One database per row. Starting one for each body took this test to the
// 30-second limit on a slow runner.
const invalid: readonly (readonly [AdminRow, readonly string[]])[] = [
  [7, ['{"offset":-1}', '{"offset":0,"team":"team-b"}', '{"offset":1.5}']],
  [8, ['{"credential":"not-a-uuid"}', "{}"]],
  [
    11,
    [
      '{"provider":"*","model":"gpt-x","enabled":true,"revision":3}',
      '{"provider":"codex","model":"gpt x","enabled":true,"revision":3}',
      JSON.stringify({
        provider: "codex",
        model: "m".repeat(257),
        enabled: true,
        revision: 3,
      }),
      '{"provider":"codex","model":"gpt-x","enabled":"yes","revision":3}',
      '{"provider":"codex","model":"gpt-x","enabled":true,"revision":-1}',
      '{"provider":"codex","model":"gpt-x","enabled":true,"revision":3,"pool":"p"}',
    ],
  ],
  [12, ['{"team":"team-b"}']],
];

test.each(invalid)(
  "row %i refuses a body outside the row before acting, and journals it",
  async (number, refused) => {
    const { calls, audit } = await harness({}, async (path) => {
      await each(refused, async (body) => {
        const answer = await post(path, number, ADMIN, body);
        assert.equal(answer.status, 400, body);
        assert.equal(answer.body, '{"error":"invalid_request"}');
      });
    });
    assert.deepEqual([calls.list, calls.revoke, calls.changes], [[], [], []]);
    assert.equal(calls.catalog, 0);
    assert.deepEqual(
      audit.map((row) => [row.action, row.outcome]),
      refused.map(() => [actions[number], "refused"])
    );
  }
);

test("row 11 passes the exact change to the router with a fresh administrator check", async () => {
  let rechecked = 0;
  const { calls, audit } = await harness(
    {
      router: {
        setEnabled: (verifyAdmin, change) =>
          Effect.gen(function* change2() {
            const check = verifyAdmin.pipe(
              Effect.mapError(() => refusal("forbidden"))
            );
            const first = yield* check;
            const second = yield* check;
            rechecked += first.caller === second.caller ? 2 : 0;
            return change.revision + 1;
          }),
      },
    },
    async (path) => {
      const answer = await post(path, 11, ADMIN, bodies[11]);
      assert.equal(answer.status, 200);
      assert.equal(answer.body, '{"revision":4}');
    }
  );
  assert.deepEqual(calls.changes, [
    { provider: "codex", model: "gpt-x", enabled: false, revision: 3 },
  ]);
  assert.equal(rechecked, 2);
  // The router's gateway_policy_audit holds an effective change.
  assert.deepEqual(audit, []);
});

test("row 11's unchanged setting, stale revision and unknown pair answer as the contract says and are journaled", async () => {
  const cases: [string, Router["setEnabled"], number, string, string][] = [
    [
      "unchanged",
      (_v, change) => Effect.succeed(change.revision),
      200,
      '{"revision":3}',
      "ok",
    ],
    [
      "stale",
      () => Effect.fail(refusal("conflict")),
      409,
      '{"error":"conflict"}',
      "blocked",
    ],
    [
      "unknown pair",
      () => Effect.fail(refusal("model_unavailable")),
      400,
      '{"error":"model_unavailable"}',
      "refused",
    ],
    [
      "forbidden",
      () => Effect.fail(refusal("forbidden")),
      403,
      '{"error":"access_denied"}',
      "refused",
    ],
    [
      "not committed for certain",
      (_verify, change, control) =>
        Effect.sync(() => {
          control?.pending(change.revision + 1);
          throw new Error(MARKER);
        }),
      502,
      '{"error":"outcome_unknown"}',
      "uncertain",
    ],
  ];
  await each(cases, async ([name, setEnabled, status, body, outcome]) => {
    const { audit, logs } = await harness(
      { router: { setEnabled } },
      async (path) => {
        const answer = await post(path, 11, ADMIN, bodies[11]);
        assert.equal(answer.status, status, name);
        assert.equal(answer.body, body, name);
      }
    );
    assert.deepEqual(
      audit.map((row) => [row.action, row.outcome]),
      [["models.set-enabled", outcome]],
      name
    );
    assert.ok(!JSON.stringify([audit, logs]).includes(MARKER), name);
  });
});

test("row 12 answers provider, model and enabled only, and journals the read", async () => {
  const { audit } = await harness(
    {
      router: {
        catalog: () =>
          Effect.succeed({
            revision: 7,
            models: [
              {
                provider: "codex",
                model: "gpt-x",
                enabled: false,
                validUntil: 5,
                account: MARKER,
              },
            ],
            validUntil: Date.now() + 60_000,
          }),
      },
    },
    async (path) => {
      const answer = await post(path, 12, ADMIN);
      assert.equal(answer.status, 200);
      assert.deepEqual(JSON.parse(answer.body), {
        revision: 7,
        models: [{ provider: "codex", model: "gpt-x", enabled: false }],
      });
      assert.ok(!answer.text.includes(MARKER));
    }
  );
  assert.deepEqual(audit, [
    { actor: "admin-1", action: "models.read", account: null, outcome: "ok" },
  ]);
});

test("row 12 withholds a catalog whose validity has passed", async () => {
  const { audit } = await harness(
    {
      router: {
        catalog: () =>
          Effect.succeed({
            revision: 7,
            models: [],
            validUntil: Date.now() - 1,
          }),
      },
    },
    async (path) => {
      const answer = await post(path, 12, ADMIN);
      assert.equal(answer.status, 503);
    }
  );
  assert.deepEqual(
    audit.map((row) => row.outcome),
    ["refused"]
  );
});

test("a journal row that cannot be written withholds the answer", async () => {
  // A table that refuses every row: the worker's create is a no-op.
  const refusing = Effect.gen(function* table() {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE pool_admin_audit (pool text, actor text CHECK (false),
      action text, account text, outcome text, at timestamptz)`;
  });
  const { calls } = await harness({ before: () => refusing }, async (path) => {
    const read = await post(path, 12, ADMIN);
    assert.equal(read.status, 503);
    assert.equal(read.body, '{"error":"managed_unavailable"}');
    const refused = await post(path, 7, DEVICE, bodies[7]);
    assert.equal(refused.status, 503);
  });
  assert.equal(calls.catalog, 1);
  const uncertain = await harness(
    {
      before: () => refusing,
      keys: {
        revokeKey: async () =>
          await Promise.reject(new AccessExchangeError("outcome_unknown")),
      },
    },
    async (path) => {
      const answer = await post(path, 8, ADMIN, bodies[8]);
      assert.equal(answer.status, 502);
    }
  );
  assert.deepEqual(uncertain.calls.revoke, [KEY_ID]);
});

test("no message from Access, the router or an exception reaches the caller, the journal or the log", async () => {
  const { audit, logs } = await harness({ verify: thrown }, async (path) => {
    await each(admin, async (number) => {
      const answer = await post(path, number, ADMIN, bodies[number]);
      assert.equal(answer.status, 503);
      assert.equal(answer.body, '{"error":"managed_unavailable"}');
      assert.ok(!answer.text.includes(MARKER));
    });
  });
  assert.deepEqual(audit, []);
  assert.ok(!JSON.stringify(logs).includes(MARKER));
  for (const line of logs) {
    assert.ok(!line.includes(ADMIN));
  }
});

test("the journal and the log hold no session or credential", async () => {
  const { audit, logs } = await harness({}, async (path) => {
    await each(admin, async (number) => {
      await post(path, number, ADMIN, bodies[number]);
      await post(path, number, DEVICE, bodies[number]);
    });
  });
  const written = JSON.stringify([audit, logs]);
  for (const secret of [ADMIN, DEVICE, "credential-of-admin-1", KEY_ID]) {
    assert.ok(!written.includes(secret), secret);
  }
  assert.ok(audit.length > 0);
  assert.ok(logs.some((line) => line.includes("managed_access")));
});

test("a draining or stopped worker answers 503 on every administrator row without asking Access", async () => {
  const { calls, audit } = await harness(
    { serving: () => false },
    async (path) => {
      await each(admin, async (number) => {
        const answer = await post(path, number, ADMIN, bodies[number]);
        assert.equal(answer.status, 503);
      });
    }
  );
  assert.equal(calls.verify, 0);
  assert.deepEqual(audit, []);
});

test("row 11's check inside the router refuses an administrator who is no longer one, or another caller", async () => {
  const later: Verify[] = [
    (session, call) =>
      call <= 2 ? byDefault(session, call) : principal("admin-1", false),
    (session, call) =>
      call <= 2
        ? byDefault(session, call)
        : { ...principal("admin-1", true), caller: "admin-2" },
    (session, call) =>
      call <= 2
        ? byDefault(session, call)
        : { ...principal("admin-1", true), expiresAt: Date.now() - 1 },
  ];
  await each(later, async (verify) => {
    const { audit } = await harness({ verify }, async (path) => {
      const answer = await post(path, 11, ADMIN, bodies[11]);
      assert.equal(answer.status, 403);
      assert.equal(answer.body, '{"error":"access_denied"}');
    });
    assert.deepEqual(
      audit.map((row) => [row.action, row.outcome]),
      [["models.set-enabled", "refused"]]
    );
  });
});

test("row 11 keeps an acknowledged revision across a runtime failure and refuses a task that never ran", async () => {
  const refusedBeforeStart = await harness(
    {
      run: () => async () => await Promise.reject(new Error(MARKER)),
    },
    async (path) => {
      const answer = await post(path, 11, ADMIN, bodies[11]);
      assert.equal(answer.status, 503);
      assert.ok(!answer.text.includes(MARKER));
    }
  );
  assert.deepEqual(refusedBeforeStart.calls.changes, []);
  const failedAfterStart = await harness(
    {
      // The task runs, then the runtime reports a failure, as a lost lease would.
      run: (plain) => async (task, signal) => {
        await plain(task, signal);
        throw new Error(MARKER);
      },
    },
    async (path) => {
      const answer = await post(path, 11, ADMIN, bodies[11]);
      assert.equal(answer.status, 200);
      assert.equal(answer.body, '{"revision":4}');
    }
  );
  assert.equal(failedAfterStart.calls.changes.length, 1);
  assert.deepEqual(failedAfterStart.audit, []);
});

test("row 11 treats an unavailable write without acknowledgement as uncertain", async () => {
  const { audit } = await harness(
    {
      router: {
        setEnabled: (_verify, change, control) =>
          Effect.suspend(() => {
            control?.pending(change.revision + 1);
            return Effect.fail(refusal("unavailable"));
          }),
      },
    },
    async (path) => {
      const answer = await post(path, 11, ADMIN, bodies[11]);
      assert.equal(answer.status, 502);
    }
  );
  assert.deepEqual(
    audit.map((row) => row.outcome),
    ["uncertain"]
  );
});

test("row 11 journals a failed preflight as refused, with no write", async () => {
  const { audit, calls } = await harness(
    { router: { setEnabled: () => Effect.fail(refusal("unavailable")) } },
    async (path) => {
      const answer = await post(path, 11, ADMIN, bodies[11]);
      assert.equal(answer.status, 503);
      assert.equal(answer.body, '{"error":"managed_unavailable"}');
    }
  );
  assert.equal(calls.changes.length, 1);
  assert.deepEqual(
    audit.map((row) => row.outcome),
    ["refused"]
  );
});

test("a refusal is journaled even when the caller hangs up before the worker answers", async () => {
  const hold = Promise.withResolvers<undefined>();
  const entered = Promise.withResolvers<undefined>();
  const { audit } = await harness(
    {
      hold: hold.promise,
      entered: () => {
        entered.resolve(undefined);
      },
      // As under the runtime, an aborted signal stops a task before it runs.
      run: (plain) => async (task, signal) => {
        signal.throwIfAborted();
        return await plain(task, signal);
      },
    },
    async (path, _calls, logged) => {
      const socket = connect({ path });
      socket.on("error", () => {
        socket.destroy();
      });
      const { 12: body } = bodies;
      socket.write(
        [
          `POST ${rowOf(12)} HTTP/1.1`,
          "Host: pools",
          "Content-Type: application/json",
          `Content-Length: ${Buffer.byteLength(body)}`,
          `Authorization: Bearer ${DEVICE}`,
          "",
          body,
        ].join("\r\n")
      );
      // The worker is asking Access when the caller goes.
      await entered.promise;
      socket.destroy();
      await once(socket, "close");
      hold.resolve(undefined);
      await logged;
    }
  );
  assert.deepEqual(audit, [
    {
      actor: "member-1",
      action: "models.read",
      account: null,
      outcome: "refused",
    },
  ]);
});

test("row 12 withholds a catalog over its 64 KiB reply cap", async () => {
  const models = Array.from({ length: 2000 }, (_, index) => ({
    provider: "codex",
    model: `model-${String(index).padStart(40, "0")}`,
    enabled: true,
  }));
  const { audit } = await harness(
    {
      router: {
        catalog: () =>
          Effect.succeed({
            revision: 1,
            models,
            validUntil: Date.now() + 60_000,
          }),
      },
    },
    async (path) => {
      const answer = await post(path, 12, ADMIN);
      assert.equal(answer.status, 503);
      assert.equal(answer.body, '{"error":"managed_unavailable"}');
    }
  );
  assert.deepEqual(
    audit.map((row) => row.outcome),
    ["refused"]
  );
});

test("a refusal is journaled even after the row's deadline has passed", async () => {
  const rows = await Effect.runPromise(
    Effect.gen(function* deadlineRun() {
      const sql = yield* SqlClient.SqlClient;
      yield* createLeaseTable;
      const token = yield* acquire(randomUUID(), randomUUID(), 60_000);
      const runPromise = Effect.runPromiseWith(
        yield* Effect.context<SqlClient.SqlClient>()
      );
      const journal = adminJournal(token);
      const deps = {
        access: {
          // Answers only once the request's deadline has passed.
          verifySession: async (_session: string, signal?: AbortSignal) => {
            if (signal !== undefined && !signal.aborted) {
              await once(signal, "abort");
            }
            return principal("member-1", false);
          },
        },
        // As under the runtime, an aborted signal stops a task before it runs.
        record: async (
          entry: Parameters<ReturnType<typeof adminJournal>>[0],
          signal: AbortSignal
        ) => {
          signal.throwIfAborted();
          await runPromise(journal(entry).pipe(Effect.orDie), { signal });
        },
        serving: () => true,
        now: () => Date.now(),
      };
      const step = {
        action: "models.read" as const,
        decode: () => true as const,
        run: async () =>
          await Promise.reject(new Error("never reached for a device session")),
      };
      const routes = managedRoutes({
        exchange: unusedExchange,
        serving: () => true,
        admin: new Map([
          [
            rowOf(12),
            async (req, res, row) =>
              await serveAdmin(deps, step, req, res, {
                ...row,
                deadlineMs: 50,
              }),
          ],
        ]),
      });
      const door: DoorOptions = {
        authorize: async () =>
          await Promise.reject(new Error("not in this test")),
        access: routes.access,
        console: routes.console,
        health: async () => await Promise.resolve(true),
        totalMs: 60_000,
      };
      const path = pathsNode.join(directory(), "worker.sock");
      yield* Effect.promise(async () => {
        await open(path, accepting, door);
        const answer = await post(path, 12, DEVICE, "{}", false);
        assert.equal(answer.status, 403);
      });
      return yield* sql<AuditRow>`SELECT pool, actor, action, account, outcome
        FROM pool_admin_audit`;
    }).pipe(Effect.provide(postgres))
  );
  assert.deepEqual(
    rows.map(({ actor, action, outcome }) => [actor, action, outcome]),
    [["member-1", "models.read", "refused"]]
  );
});
