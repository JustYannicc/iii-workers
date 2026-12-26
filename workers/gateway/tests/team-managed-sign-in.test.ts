// Contract v3.3 rows 9, 10 and 15 at the managed worker's socket: pool account
// sign-in through Proxy, and a slot's sign-in status.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";

import { AccessVerificationError } from "access/client";
import { Effect } from "effect";
import * as Schema from "effect/Schema";
import { SqlClient } from "effect/sql";
import { test } from "vitest";

import { SignInBlockedError } from "../src/proxy/client.ts";
import { signInSteps } from "../src/team/managed-sign-in.ts";
import {
  ADMIN,
  AUTHORIZE,
  byDefault,
  CALLBACK,
  DEVICE,
  each,
  ends,
  harness,
  MARKER,
  post,
  SLOTS,
  stale,
} from "./team-managed-admin-fixture.ts";
import type { Proxy, Verify } from "./team-managed-admin-fixture.ts";

const decodeState = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ state: Schema.String }))
);

const start = (account = "slot-a") => JSON.stringify({ account });
const complete = (callback = CALLBACK, account = "slot-a") =>
  JSON.stringify({ account, callback });
const status = (account = "slot-a") => JSON.stringify({ account });

const storedReply = JSON.stringify({
  connected: false,
  confirmation: { written: true, check: "/pool/v1/sign-in/status" },
});

const signInRows = [
  [9, start()],
  [10, complete()],
  [15, status()],
] as const;
const actions = {
  9: "sign-in.start",
  10: "sign-in.complete",
  15: "sign-in.status",
} as const;

// A table that refuses every row: the worker's create is a no-op.
const refusing = () =>
  Effect.gen(function* table() {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE pool_admin_audit (pool text, actor text CHECK (false),
      action text, account text, outcome text, at timestamptz)`;
  });

// Valid for start's two checks, gone from then on.
const until: Verify = (session, call) => {
  if (call <= 2) {
    return byDefault(session, call);
  }
  throw new AccessVerificationError("denied");
};

test("rows 9, 10 and 15 refuse a device session with 403 and reach nothing of Proxy", async () => {
  await each(signInRows, async ([number, body]) => {
    const { calls, audit } = await harness({}, async (path) => {
      const answer = await post(path, number, DEVICE, body);
      assert.equal(answer.status, 403, `row ${number}`);
      assert.equal(answer.body, '{"error":"access_denied"}');
    });
    assert.deepEqual(
      [calls.inventory, calls.signIn, calls.complete, calls.pending],
      [0, [], [], []]
    );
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

test("row 9 hands Proxy a binding, never the session, and answers the approved link", async () => {
  const { calls, audit } = await harness({}, async (path) => {
    const answer = await post(path, 9, ADMIN, start());
    assert.equal(answer.status, 200);
    assert.deepEqual(JSON.parse(answer.body), { url: AUTHORIZE });
  });
  assert.equal(calls.signIn.length, 1);
  const [sent] = calls.signIn;
  assert.equal(sent?.account, "slot-a");
  assert.match(sent?.binding ?? "", /^[a-f0-9]{64}$/u);
  assert.ok(!(sent?.binding ?? "").includes(ADMIN));
  assert.deepEqual(audit, [
    {
      actor: "admin-1",
      action: "sign-in.start",
      account: "slot-a",
      outcome: "ok",
    },
  ]);
});

test("both steps of one session share a binding; another session or a restarted worker gets another", async () => {
  const first = await harness({}, async (path) => {
    await post(path, 9, ADMIN, start());
    await post(path, 10, ADMIN, complete());
  });
  const [begun] = first.calls.signIn;
  const [ended] = first.calls.complete;
  assert.equal(begun?.binding, ended?.binding);
  assert.equal(ended?.callback, CALLBACK);
  const restarted = await harness({}, async (path) => {
    await post(path, 9, ADMIN, start());
  });
  assert.notEqual(restarted.calls.signIn[0]?.binding, begun?.binding);
  const other = await harness(
    {
      verify: (session) => ({
        caller: "admin-1",
        credential: `credential-of-${session}`,
        team: "team-a",
        admin: true,
        expiresAt: Date.now() + 600_000,
        maxConcurrent: 4,
        entitlements: [],
      }),
    },
    async (path) => {
      await post(path, 9, ADMIN, start());
      await post(path, 9, "B".repeat(43), start());
    }
  );
  const [one, two] = other.calls.signIn;
  assert.notEqual(one?.binding, two?.binding);
});

test("row 9 answers Proxy's refusals with fixed codes and journals them", async () => {
  const cases: [string, Partial<Proxy>, number, string, string, number][] = [
    [
      "blocked",
      {
        signIn: async () => await Promise.reject(new SignInBlockedError()),
      },
      409,
      '{"error":"blocked"}',
      "blocked",
      1,
    ],
    [
      "may have acted",
      { signIn: async () => await Promise.reject(new Error(MARKER)) },
      502,
      '{"error":"outcome_unknown"}',
      "uncertain",
      1,
    ],
    [
      "a link that is not the provider's",
      {
        signIn: async () =>
          await Promise.resolve({ url: `https://example.com/?m=${MARKER}` }),
      },
      502,
      '{"error":"outcome_unknown"}',
      "uncertain",
      1,
    ],
  ];
  await each(cases, async ([name, proxy, code, body, outcome, starts]) => {
    const { calls, audit, logs } = await harness({ proxy }, async (path) => {
      const answer = await post(path, 9, ADMIN, start());
      assert.equal(answer.status, code, name);
      assert.equal(answer.body, body, name);
      assert.ok(!answer.text.includes(MARKER), name);
    });
    assert.equal(calls.signIn.length, starts, name);
    assert.deepEqual(
      audit.map((row) => [row.action, row.account, row.outcome]),
      [["sign-in.start", "slot-a", outcome]],
      name
    );
    assert.ok(!JSON.stringify([audit, logs]).includes(MARKER), name);
  });
});

test("rows 9 and 10 refuse a slot the deployment does not sign in, before Proxy, and read no inventory first", async () => {
  const bodies = [
    [9, start("svc")],
    [9, start("svc-codex")],
    [10, complete(CALLBACK, "svc-codex")],
    [9, start("old")],
    [9, start("nobody")],
    [10, complete(CALLBACK, "svc")],
    [10, complete(CALLBACK, "nobody")],
  ] as const;
  const refused = await harness({}, async (path) => {
    await each(bodies, async ([number, body]) => {
      const answer = await post(path, number, ADMIN, body);
      assert.equal(answer.status, 400, body);
      assert.equal(answer.body, '{"error":"invalid_request"}');
    });
  });
  assert.deepEqual(
    [refused.calls.signIn, refused.calls.complete, refused.calls.inventory],
    [[], [], 0]
  );
  const started = await harness({}, async (path) => {
    await post(path, 9, ADMIN, start());
  });
  assert.equal(started.calls.inventory, 0);
});

test.each(signInRows)(
  "row %i refuses a session that ends between the two checks, or that has expired",
  async (number, body) => {
    await each([ends, stale], async (verify) => {
      const { calls } = await harness({ verify }, async (path) => {
        const answer = await post(path, number, ADMIN, body);
        assert.ok([401, 403].includes(answer.status), `row ${number}`);
      });
      assert.deepEqual(
        [calls.signIn, calls.complete, calls.pending, calls.inventory],
        [[], [], [], 0]
      );
    });
  }
);

test("row 10 passes only the provider's exact callback and answers connected once Proxy shows it", async () => {
  const { calls, audit } = await harness({}, async (path) => {
    const answer = await post(path, 10, ADMIN, complete());
    assert.equal(answer.status, 200);
    assert.equal(answer.body, '{"connected":true}');
  });
  assert.equal(calls.complete.length, 1);
  assert.deepEqual(
    audit.map((row) => [row.action, row.account, row.outcome]),
    [["sign-in.complete", "slot-a", "ok"]]
  );
});

test("row 10 refuses a callback that is not the provider's exact loopback callback, before Proxy", async () => {
  const callbacks = [
    `${CALLBACK}&extra=1`,
    CALLBACK.replace("localhost:1455", "localhost:1456"),
    CALLBACK.replace("http://localhost", "https://localhost"),
    "http://localhost:1455/auth/callback?code=x",
    `${CALLBACK}#fragment`,
  ];
  await each(callbacks, async (url) => {
    const { calls } = await harness({}, async (path) => {
      const answer = await post(path, 10, ADMIN, complete(url));
      assert.equal(answer.status, 400, url);
    });
    assert.deepEqual(calls.complete, [], url);
  });
});

test("row 10 answers blocked or uncertain as the contract says, and a confirmed write as 200", async () => {
  const cases: [string, Partial<Proxy>, number, string, string][] = [
    [
      "blocked",
      {
        complete: async () => {
          await Promise.reject(new SignInBlockedError());
        },
      },
      409,
      '{"error":"blocked"}',
      "blocked",
    ],
    [
      "may be stored",
      {
        complete: async () => {
          await Promise.reject(new Error(MARKER));
        },
      },
      502,
      '{"error":"outcome_unknown"}',
      "uncertain",
    ],
    [
      "stored, not yet connected",
      {
        inventory: async () =>
          await Promise.resolve([
            { account: "slot-a", provider: "codex", connected: false },
          ]),
      },
      200,
      storedReply,
      "ok",
    ],
    [
      "stored, inventory unreadable",
      { inventory: async () => await Promise.reject(new Error(MARKER)) },
      200,
      storedReply,
      "ok",
    ],
  ];
  await each(cases, async ([name, proxy, code, body, outcome]) => {
    const { audit } = await harness({ proxy }, async (path) => {
      const answer = await post(path, 10, ADMIN, complete());
      assert.equal(answer.status, code, name);
      assert.equal(answer.body, body, name);
      assert.ok(!answer.text.includes(MARKER), name);
    });
    assert.deepEqual(
      audit.map((row) => row.outcome),
      [outcome],
      name
    );
  });
});

test("row 10 leaves the last six seconds for audit and reply after a late swap", async () => {
  let remaining = 30_000;
  let reads = 0;
  const step = signInSteps(
    {
      signIn: async () => await Promise.reject(new Error(MARKER)),
      complete: async () => {
        remaining = 6000;
        await Promise.resolve();
      },
      inventory: async () => {
        reads += 1;
        return await Promise.resolve([]);
      },
    },
    SLOTS
  ).complete;
  const body = { account: "slot-a", callback: CALLBACK };
  const input = step.decode(body, Buffer.from(JSON.stringify(body)));
  assert.ok(input);
  const result = await step.run(
    byDefault(ADMIN, 1),
    ADMIN,
    input,
    new AbortController().signal,
    () => remaining
  );
  assert.deepEqual(result, {
    data: Buffer.from(storedReply),
    journal: true,
    applied: true,
  });
  assert.equal(reads, 0);
});

test.each([12_000, 19_000])(
  "row 10 stops waiting for a %i ms read without repeating the swap",
  async (ms) => {
    let aborted = false;
    const { calls, audit } = await harness(
      {
        proxy: {
          inventory: async (signal) => {
            await once(
              AbortSignal.any([signal, AbortSignal.timeout(ms)]),
              "abort"
            );
            ({ aborted } = signal);
            return [{ account: "slot-a", provider: "codex", connected: true }];
          },
        },
      },
      async (path) => {
        const answer = await post(path, 10, ADMIN, complete(), false);
        assert.equal(answer.status, 200);
        assert.equal(answer.body, storedReply);
      }
    );
    assert.equal(aborted, true);
    assert.equal(calls.complete.length, 1);
    assert.equal(calls.inventory, 1);
    assert.deepEqual(
      audit.map((row) => row.outcome),
      ["ok"]
    );
  }
);

test("a pending sign-in or stored credential whose journal row fails answers 502", async () => {
  const { calls } = await harness({ before: refusing }, async (path) => {
    const stored = await post(path, 10, ADMIN, complete());
    assert.equal(stored.status, 502);
    assert.equal(stored.body, '{"error":"outcome_unknown"}');
    const begun = await post(path, 9, ADMIN, start());
    assert.equal(begun.status, 502);
    assert.equal(begun.body, '{"error":"outcome_unknown"}');
    assert.ok(!begun.text.includes(AUTHORIZE));
  });
  assert.equal(calls.signIn.length, 1);
  assert.equal(calls.complete.length, 1);
});

test("row 9 withholds the link on audit timeout without starting again", async () => {
  const { calls, audit, logs } = await harness(
    {
      run: () => async (_task, signal) => {
        await once(signal, "abort");
        throw new Error(MARKER);
      },
    },
    async (path) => {
      const answer = await post(path, 9, ADMIN, start(), false);
      assert.equal(answer.status, 502);
      assert.equal(answer.body, '{"error":"outcome_unknown"}');
      assert.ok(!answer.text.includes(AUTHORIZE));
    }
  );
  assert.equal(calls.signIn.length, 1);
  assert.deepEqual(calls.complete, []);
  assert.deepEqual(audit, []);
  assert.ok(!JSON.stringify(logs).includes(AUTHORIZE));
});

test("row 9 still answers 503 before contacting Proxy when service stops", async () => {
  const { calls } = await harness({ serving: () => false }, async (path) => {
    const answer = await post(path, 9, ADMIN, start());
    assert.equal(answer.status, 503);
    assert.equal(answer.body, '{"error":"managed_unavailable"}');
  });
  assert.deepEqual(calls.signIn, []);
});

test("an administrator session that ends between start and complete gets 401 at complete; Proxy receives nothing", async () => {
  const { calls } = await harness({ verify: until }, async (path) => {
    const begun = await post(path, 9, ADMIN, start());
    assert.equal(begun.status, 200);
    const ended = await post(path, 10, ADMIN, complete());
    assert.equal(ended.status, 401);
  });
  assert.equal(calls.signIn.length, 1);
  assert.deepEqual(calls.complete, []);
});

// The account journal beside the lease table, as the vault writes it.
const journal =
  (rows: readonly (readonly [string, string | null, string | null])[]) =>
  (pool: string) =>
    Effect.gen(function* createJournal() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE pool_account_audit (
        id uuid PRIMARY KEY, pool text NOT NULL, generation bigint NOT NULL,
        account text NOT NULL, operation text NOT NULL,
        started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        claim_digest text, phase text NOT NULL DEFAULT 'pending',
        outcome text, resolved_at timestamptz, reconciled_at timestamptz)`;
      // Each row a minute after the one before, so "latest" is unambiguous.
      for (const [index, [operation, outcome, reconciled]] of rows.entries()) {
        yield* sql`INSERT INTO pool_account_audit
          (id, pool, generation, account, operation, started_at, phase, outcome, resolved_at, reconciled_at)
          VALUES (${randomUUID()}, ${pool}, 1, 'slot-a', ${operation},
            TIMESTAMPTZ '2026-01-01 00:00:00+00' + ${index} * INTERVAL '1 minute', 'claimed', ${outcome},
            CASE WHEN ${outcome}::text IS NULL THEN NULL
              ELSE TIMESTAMPTZ '2026-01-01 00:00:30+00' + ${index} * INTERVAL '1 minute' END,
            CASE WHEN ${reconciled}::text IS NULL THEN NULL
              ELSE TIMESTAMPTZ '2026-01-01 00:00:40+00' + ${index} * INTERVAL '1 minute' END)`;
      }
      // Another pool's rows never count: an open one, an unreconciled
      // uncertain one and an applied one later than every row above.
      yield* sql`INSERT INTO pool_account_audit (id, pool, generation, account, operation)
        VALUES (${randomUUID()}, 'another-pool', 1, 'slot-a', 'account.sign_in')`;
      yield* sql`INSERT INTO pool_account_audit
        (id, pool, generation, account, operation, outcome, resolved_at)
        VALUES (${randomUUID()}, 'pool-b', 1, 'slot-a', 'account.sign_in', 'uncertain',
          TIMESTAMPTZ '2027-01-01 00:00:00+00')`;
      yield* sql`INSERT INTO pool_account_audit
        (id, pool, generation, account, operation, outcome, resolved_at)
        VALUES (${randomUUID()}, 'pool-c', 1, 'slot-a', 'account.sign_in', 'applied',
          TIMESTAMPTZ '2027-01-01 00:00:00+00')`;
    });

const readState = async (
  rows: readonly (readonly [string, string | null, string | null])[],
  proxy: Partial<Proxy> = {}
) => {
  let state = "";
  const result = await harness(
    { before: journal(rows), proxy },
    async (path) => {
      const answer = await post(path, 15, ADMIN, status());
      assert.equal(answer.status, 200);
      ({ state } = decodeState(answer.body));
    }
  );
  return { state, ...result };
};

const disconnected = async () =>
  await Promise.resolve([
    { account: "slot-a", provider: "codex", connected: false },
  ]);

// Pending is not uncertain. Only an unreconciled uncertain outcome is.
const journals: [
  string,
  readonly (readonly [string, string | null, string | null])[],
  string,
][] = [
  ["nothing yet", [], "disconnected"],
  ["a sign-in in flight", [["account.sign_in", null, null]], "pending"],
  ["a refresh in flight", [["refresh", null, null]], "pending"],
  ["unreconciled", [["account.sign_in", "uncertain", null]], "uncertain"],
  [
    "reconciled, then applied",
    [
      ["account.sign_in", "uncertain", "yes"],
      ["account.sign_in", "applied", null],
    ],
    "connected",
  ],
  ["applied", [["account.sign_in", "applied", null]], "connected"],
  ["failed", [["account.sign_in", "failed", null]], "disconnected"],
  [
    "applied, then a failed refresh",
    [
      ["account.sign_in", "applied", null],
      ["refresh", "failed", null],
    ],
    "connected",
  ],
];

test.each(journals)(
  "row 15 reads the journal: %s",
  async (_name, rows, want) => {
    const { state, audit } = await readState(rows);
    assert.equal(state, want);
    assert.deepEqual(
      audit.map((row) => [row.action, row.account, row.outcome]),
      [["sign-in.status", "slot-a", "ok"]]
    );
  }
);

const storing = (pool: string) =>
  journal([["refresh", null, null]])(pool).pipe(
    Effect.andThen(
      Effect.gen(function* commit() {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE pool_account_audit SET phase='pending',claim_digest='tag' WHERE account='slot-a' AND operation='refresh'`;
      })
    )
  );

test("row 15 says that a sign-in waits for the store only to a caller that asks for detail", async () => {
  await harness({ before: storing }, async (path) => {
    const plain = await post(path, 15, ADMIN, status());
    assert.equal(plain.body, '{"state":"pending"}');
    const detail = await post(
      path,
      15,
      ADMIN,
      JSON.stringify({ account: "slot-a", detail: true })
    );
    assert.equal(detail.body, '{"state":"pending","reason":"secret_store"}');
  });
});

test("row 15: Proxy's pending flag is pending, and connected means connected now", async () => {
  const pending = await readState([], {
    signInPending: async () => await Promise.resolve(true),
  });
  assert.equal(pending.state, "pending");
  const stalled = await readState([["account.sign_in", "applied", null]], {
    inventory: disconnected,
  });
  assert.equal(stalled.state, "disconnected");
  const otherProvider = await readState(
    [["account.sign_in", "applied", null]],
    {
      inventory: async () =>
        await Promise.resolve([
          { account: "slot-a", provider: "claude", connected: true },
        ]),
    }
  );
  assert.equal(otherProvider.state, "disconnected");
});

test("row 15 refuses a slot it does not sign in, and answers 503 when Proxy cannot say", async () => {
  await each(
    ["svc", "svc-codex", "old", "nobody", "Slot-A"],
    async (account) => {
      const { calls } = await harness({ before: journal([]) }, async (path) => {
        const answer = await post(path, 15, ADMIN, status(account));
        assert.equal(answer.status, 400, account);
      });
      assert.deepEqual(calls.pending, [], account);
    }
  );
  const { audit } = await harness(
    {
      before: journal([]),
      proxy: {
        signInPending: async () => await Promise.reject(new Error(MARKER)),
      },
    },
    async (path) => {
      const answer = await post(path, 15, ADMIN, status());
      assert.equal(answer.status, 503);
      assert.ok(!answer.text.includes(MARKER));
    }
  );
  assert.deepEqual(
    audit.map((row) => row.outcome),
    ["refused"]
  );
});

test("the journal and the log hold no session, binding, link or callback", async () => {
  let binding = "";
  const { audit, logs, calls } = await harness(
    { before: journal([]) },
    async (path) => {
      await post(path, 9, ADMIN, start());
      await post(path, 10, ADMIN, complete());
      await post(path, 15, ADMIN, status());
    }
  );
  binding = calls.signIn[0]?.binding ?? "";
  const written = JSON.stringify([audit, logs]);
  for (const secret of [ADMIN, binding, AUTHORIZE, CALLBACK, "code-1"]) {
    assert.ok(secret !== "" && !written.includes(secret), secret);
  }
  assert.deepEqual(
    audit.map((row) => row.action),
    ["sign-in.start", "sign-in.complete", "sign-in.status"]
  );
});
