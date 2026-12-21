import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

import { Data, Effect } from "effect";
import { test } from "vitest";

import { AccountBlocked } from "../src/proxy/account-blocked.ts";
import { GrantBlocked } from "../src/proxy/grant-check.ts";
import { VaultRefused } from "../src/proxy/vault-records.ts";
import {
  ADMIN,
  DEVICE,
  byDefault,
  ends,
  harness,
  post,
  principal,
} from "./team-managed-admin-fixture.ts";

const body = JSON.stringify({ account: "slot-a" });
const action = "accounts.disconnect";
// The reserving transaction committed but its answer never arrived.
class CommitReplyLost extends Data.TaggedError("CommitReplyLost") {}
// A team member's model key: Access verifies it, but never as an administrator.
const MEMBER_KEY = "K".repeat(43);

test("only a fresh administrator can disconnect, and only one configured subscription can be named", async () => {
  const changes: string[][] = [];
  const { audit } = await harness(
    {
      verify: (session, call) =>
        session === MEMBER_KEY
          ? principal("member-2", false)
          : byDefault(session, call),
      disconnect: (account, actor) =>
        Effect.sync(() => {
          changes.push([account, actor]);
          return "disconnected" as const;
        }),
    },
    async (path) => {
      const refused = async (
        session: string,
        raw: string,
        expected: number
      ) => {
        const answer = await post(path, 16, session, raw);
        assert.equal(answer.status, expected);
      };
      await refused(DEVICE, body, 403);
      await refused(MEMBER_KEY, body, 403);
      await refused(randomBytes(32).toString("base64url"), body, 401);
      await refused("agent", body, 400);
      const targets = [
        "svc",
        "svc-codex",
        "old",
        "missing",
        "*",
        "slot-a ",
        "SLOT-A",
      ];
      await Promise.all(
        [
          ...targets.map((account) => JSON.stringify({ account })),
          '{"account":"other","account":"slot-a"}',
          '{"account":"slot-a","provider":"codex"}',
          "{}",
        ].map(async (raw) => {
          await refused(ADMIN, raw, 400);
        })
      );
      assert.deepEqual(changes, []);
      const response = await post(path, 16, ADMIN, body);
      assert.equal(response.status, 200);
      assert.equal(response.body, '{"state":"disconnected"}');
    }
  );
  assert.deepEqual(changes, [["slot-a", "admin-1"]]);
  assert.equal(audit.length, 12);
  assert.ok(
    audit.every(
      (row) =>
        row.action === action &&
        row.account === null &&
        row.outcome === "refused"
    )
  );
});

test("a session ending during the body cannot start a disconnect", async () => {
  const { audit } = await harness({ verify: ends }, async (path) => {
    const response = await post(path, 16, ADMIN, body);
    assert.equal(response.status, 401);
  });
  assert.deepEqual(audit, [
    { actor: "admin-1", account: null, action, outcome: "refused" },
  ]);
});

// The reserving transaction committed but its answer was lost: the route
// can only say unknown. Repeating the same disconnect finishes it. The
// gateway audits the unknown attempt; the journal's own completion writes
// the one success row, under the first attempt's actor (journal tests).
test("an unknown disconnect is safe to repeat and the audit shows both attempts", async () => {
  const calls: string[][] = [];
  const { audit } = await harness(
    {
      disconnect: (account, actor) =>
        Effect.suspend(() => {
          calls.push([account, actor]);
          return calls.length === 1
            ? Effect.fail(new CommitReplyLost())
            : Effect.succeed("disconnected" as const);
        }),
    },
    async (path) => {
      const first = await post(path, 16, ADMIN, body);
      assert.equal(first.status, 502);
      const second = await post(path, 16, ADMIN, body);
      assert.equal(second.status, 200);
      assert.equal(second.body, '{"state":"disconnected"}');
    }
  );
  assert.deepEqual(calls, [
    ["slot-a", "admin-1"],
    ["slot-a", "admin-1"],
  ]);
  assert.deepEqual(audit, [
    { actor: "admin-1", account: "slot-a", action, outcome: "uncertain" },
  ]);
});

test.each([
  ["a grant", () => new GrantBlocked({ reason: "grant_open" }), 409, "blocked"],
  ["the account", () => new AccountBlocked(), 409, "blocked"],
  ["the vault", () => new VaultRefused(), 503, "refused"],
] as const)(
  "a refusal by %s before the hold answers without a change and is audited",
  async (_who, refusal, status, outcome) => {
    const { audit } = await harness(
      { disconnect: () => Effect.fail(refusal()) },
      async (path) => {
        const answer = await post(path, 16, ADMIN, body);
        assert.equal(answer.status, status);
      }
    );
    assert.deepEqual(audit, [
      { actor: "admin-1", account: "slot-a", action, outcome },
    ]);
  }
);

test("a disconnect still clearing answers disconnecting within the deadline and is audited as uncertain", async () => {
  const deadlines: number[] = [];
  const { audit } = await harness(
    {
      disconnect: (_account, _actor, deadline) =>
        Effect.sync(() => {
          deadlines.push(deadline - performance.now());
          return "disconnecting" as const;
        }),
    },
    async (path) => {
      const answer = await post(path, 16, ADMIN, body);
      assert.equal(answer.status, 200);
      assert.equal(answer.body, '{"state":"disconnecting"}');
    }
  );
  // The work after the hold ends with room for the audit row and the reply.
  const [left] = deadlines;
  assert.ok(left !== undefined && left > 0 && left <= 150_000 - 6000);
  assert.deepEqual(audit, [
    { actor: "admin-1", account: "slot-a", action, outcome: "uncertain" },
  ]);
});

test("an administrator who finishes another's disconnect is audited, and a repeat is not", async () => {
  const SECOND = "S".repeat(43);
  const answers = ["disconnecting", "completed", "disconnected"] as const;
  const calls: string[] = [];
  const { audit } = await harness(
    {
      verify: (session, call) =>
        session === SECOND
          ? principal("admin-2", true)
          : byDefault(session, call),
      disconnect: (_account, actor) =>
        Effect.sync(() => {
          calls.push(actor);
          return answers[calls.length - 1] ?? "disconnected";
        }),
    },
    async (path) => {
      // In order: the second administrator acts after the first.
      const answered = async (session: string, state: string) => {
        const answer = await post(path, 16, session, body);
        assert.equal(answer.status, 200);
        assert.equal(answer.body, JSON.stringify({ state }));
      };
      await answered(ADMIN, "disconnecting");
      await answered(SECOND, "disconnected");
      await answered(SECOND, "disconnected");
    }
  );
  assert.deepEqual(calls, ["admin-1", "admin-2", "admin-2"]);
  // With the journal's own ok row under admin-1, the trail reads: admin-1
  // started it (uncertain), admin-1's disconnect was confirmed (journal, ok),
  // admin-2 completed it (gate, ok). The no-op repeat leaves nothing.
  assert.deepEqual(audit, [
    { actor: "admin-1", account: "slot-a", action, outcome: "uncertain" },
    { actor: "admin-2", account: "slot-a", action, outcome: "ok" },
  ]);
});
