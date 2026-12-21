import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

import { Effect } from "effect";
import { test } from "vitest";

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
            ? Effect.fail(new Error("commit reply lost"))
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
