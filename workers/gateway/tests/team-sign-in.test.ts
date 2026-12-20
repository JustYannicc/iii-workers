import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { AccessVerificationError } from "access/client";
import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { acquire, createLeaseTable } from "iii-effect-adapters/generation";
import { test } from "vitest";

import { SignInBlockedError } from "../src/proxy/client.ts";
import { signIn, signInJournal } from "../src/team/sign-in.ts";
import { postgres } from "./team-postgres.ts";

const state = "a".repeat(64);
const redirect = "http://localhost:1455/auth/callback";
const url = `https://auth.openai.com/oauth/authorize?${new URLSearchParams({ state, redirect_uri: redirect }).toString()}`;
const callback = `${redirect}?code=opaque&state=${state}`;
const actor = randomUUID();
const account = "slot";
const fixture = (
  mode: "ok" | "denied" | "blocked" | "changed" | "unknown",
  pending?: { binding?: string }
) => {
  let verifies = 0;
  const actions: string[] = [];
  const bindings: string[] = [];
  const audit: string[][] = [];
  const handle = randomUUID();
  const login = signIn(
    {
      verifySession: async () => {
        verifies += 1;
        return await Promise.resolve({
          admin: mode !== "denied",
          caller: mode === "changed" && verifies === 3 ? randomUUID() : actor,
          credential: "credential",
          team: "team",
          maxConcurrent: 1,
          expiresAt: expiry,
          entitlements: [],
        });
      },
    },
    {
      inventory: async () =>
        await Promise.resolve([
          { account, provider: "codex", connected: true },
        ]),
      signIn: async (_slot, binding) => {
        bindings.push(binding);
        actions.push("start");
        if (pending) {
          if (pending.binding !== undefined && pending.binding !== binding) {
            throw new SignInBlockedError();
          }
          pending.binding = binding;
        }
        return await Promise.resolve({ url });
      },
      complete: async (_slot, binding) => {
        bindings.push(binding);
        actions.push("complete");
        if (pending && pending.binding !== binding) {
          throw new SignInBlockedError();
        }
        if (mode === "unknown") {
          throw new Error("lost reply");
        }
        await Promise.resolve();
      },
    },
    async (caller, action) => {
      audit.push([caller, action]);
      return await Promise.resolve(mode !== "blocked");
    }
  );
  const expiry = Date.now() + 60_000;
  const request = async (action: string, session = handle) =>
    await login({
      path: `/pool/v1/sign-in/${action}`,
      handle: session,
      signal: new AbortController().signal,
      body: action === "start" ? { account } : { account, callback },
    });
  return { actions, audit, request, handle, bindings };
};

test("only the same fresh admin reaches sign-in and the audit contains no session or callback", async () => {
  const { actions, audit, request, handle, bindings } = fixture("ok");
  assert.deepEqual(await request("start"), { status: 200, body: { url } });
  assert.deepEqual(await request("complete"), {
    status: 200,
    body: { connected: true },
  });
  assert.deepEqual(actions, ["start", "complete"]);
  assert.match(bindings[0] ?? "", /^[a-f0-9]{64}$/u);
  assert.equal(bindings[0], bindings[1]);
  assert.ok(!bindings.includes(handle));
  assert.deepEqual(audit, [
    [actor, "start"],
    [actor, "complete"],
  ]);
});

test("a denied, changed or blocked admin cannot start and an uncertain completion never retries", async () => {
  await Promise.all(
    (["denied", "blocked", "changed", "unknown"] as const).map(async (mode) => {
      const { actions, request } = fixture(mode);
      const result = await request("complete");
      assert.equal(
        result.status,
        { denied: 403, blocked: 409, changed: 403, unknown: 502 }[mode]
      );
      assert.deepEqual(actions, mode === "unknown" ? ["complete"] : []);
      const other = await request("other");
      assert.equal(other.status, 404);
    })
  );
});

test("the sign-in audit records the opaque actor, action and database time", async () => {
  await Effect.runPromise(
    Effect.gen(function* audit() {
      yield* createLeaseTable;
      const token = yield* acquire(randomUUID(), randomUUID(), 60_000);
      const record = yield* signInJournal(token);
      yield* record(actor, "start");
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(
        yield* sql`SELECT actor,action,occurred_at IS NOT NULL AS timed FROM pool_sign_in_audit`,
        [{ actor, action: "start", timed: true }]
      );
    }).pipe(Effect.provide(postgres))
  );
});

test("only a confirmed invalid session asks for new credentials", async () => {
  await Promise.all(
    (
      [
        ["denied", 401],
        ["rate_limited", 429],
        ["unavailable", 503],
      ] as const
    ).map(async ([reason, status]) => {
      const reject = async (): Promise<never> =>
        await Promise.reject(new AccessVerificationError(reason));
      const login = signIn(
        { verifySession: reject },
        { inventory: reject, signIn: reject, complete: reject },
        reject
      );
      const reply = await login({
        path: "/pool/v1/sign-in/start",
        handle: randomUUID(),
        signal: new AbortController().signal,
        body: { account },
      });
      assert.equal(reply.status, status);
      if (status !== 401) {
        assert.ok(
          "retryAfterSeconds" in reply && reply.retryAfterSeconds === 1
        );
      }
    })
  );
});

test("a fresh sign-in handler cannot reuse the previous process binding", async () => {
  const pending = {};
  const first = fixture("ok", pending);
  const replacement = fixture("ok", pending);
  const session = randomUUID();
  const other = randomUUID();
  const begun = await first.request("start", session);
  const retried = await first.request("start", session);
  assert.deepEqual(retried, begun);
  assert.equal(begun.status, 200);
  const mismatched = await first.request("start", other);
  const completed = await replacement.request("complete", session);
  assert.equal(mismatched.status, 409);
  assert.equal(completed.status, 409);
  assert.equal(first.bindings.length, 3);
  assert.equal(replacement.bindings.length, 1);
  assert.equal(first.bindings[0], first.bindings[1]);
  assert.notEqual(first.bindings[0], first.bindings[2]);
  assert.notEqual(first.bindings[0], replacement.bindings[0]);
  for (const binding of [...first.bindings, ...replacement.bindings]) {
    assert.match(binding, /^[a-f0-9]{64}$/u);
    assert.ok(!binding.includes(session) && !binding.includes(other));
  }
});
