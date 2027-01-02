// The requests of an account moving to the service's tools, against the local provider.
import assert from "node:assert/strict";

import { Effect, Option } from "effect";
import { memoryState } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";
import { test } from "vitest";

import { findAccount, services } from "../src/accounts.ts";
import type { AccountRecord } from "../src/accounts.ts";
import { chooseAgentsWay, NEVER_CHOSEN } from "../src/agents-way.ts";
import { CallingWorker } from "../src/calling-worker.ts";
import type { InsteadOfTools } from "../src/contracts.ts";
import { Credentials } from "../src/credentials.ts";
import { requestLive } from "../src/functions.ts";
import { PinnedOwners } from "../src/service-owners.ts";
import {
  both,
  inWorld,
  onNextRefresh,
  provider,
  toolsChosenFor,
} from "./agents-world.ts";
import { inScope, makeWorld } from "./harness.ts";

const TOOLS = { ...NEVER_CHOSEN, agents_use: "tools" } as const;
const AT = "2026-12-29T12:00:00.000Z";
const LIST = "mail::labels::list";
const WITHOUT = { function: LIST, reason: "no_tool" } as const;
const WATCH = { reason: "watch" } as const;
const account = findAccount("google", "main");
const mail = services.get("mail").pipe(Effect.map(Option.getOrThrow));
const from = (worker: string, why?: InsteadOfTools, path = "/api/me") =>
  requestLive
    .handler(
      why === undefined
        ? { method: "GET", path, service: "mail" }
        : { method: "GET", path, service: "mail", instead_of_tools: why }
    )
    .pipe(
      Effect.provideService(PinnedOwners, { mail: "mail" }),
      Effect.provideService(CallingWorker, {
        now: Effect.succeed({ _tag: "worker" as const, name: worker }),
      })
    );

test("an additional sender can make an ordinary request but cannot claim either exception", async () => {
  const made = makeWorld({
    agent_sign_in: true,
    senders: { mail: ["helper"] },
  });
  await inWorld(
    Effect.gen(function* additional() {
      yield* both;
      yield* services.set("mail", { ...(yield* mail), without_tool: [LIST] });
      assert.equal((yield* from("helper")).status, 200);
      const record = yield* account;
      const { account_id } = record;
      assert.ok(account_id !== undefined);
      yield* chooseAgentsWay({ ...record, account_id }, TOOLS, AT);
      const before = provider.apiCalls.length;
      for (const why of [WITHOUT, WATCH]) {
        const failure = yield* from("helper", why).pipe(Effect.flip);
        assert.equal(failure._tag, "NotOwner");
      }
      assert.equal(provider.apiCalls.length, before);
    }),
    { made }
  );
});

test("only a function on the service's registered list can use the no-tool choice", async () => {
  await inWorld(
    Effect.gen(function* listed() {
      yield* both;
      const record = yield* account;
      const { account_id } = record;
      assert.ok(account_id !== undefined);
      yield* chooseAgentsWay({ ...record, account_id }, TOOLS, AT);
      const before = provider.apiCalls.length;
      const original = yield* mail;
      for (const description of [
        original,
        { ...original, without_tool: [] },
        { ...original, without_tool: ["mail::other"] },
      ]) {
        yield* services.set("mail", description);
        const failure = yield* from("mail", WITHOUT).pipe(Effect.flip);
        assert.equal(failure._tag, "RequestRefused");
      }
      assert.equal(provider.apiCalls.length, before);
      yield* services.set("mail", { ...original, without_tool: [LIST] });
      assert.equal((yield* from("mail", WITHOUT)).status, 200);
    })
  );
});

test("a redirect on a watch stops at the first address, even within the service", async () => {
  await inWorld(
    Effect.gen(function* redirected() {
      yield* both;
      const before = provider.apiCalls.length;
      const refused = yield* from("mail", WATCH, "/api/hop").pipe(Effect.flip);
      assert.equal(refused._tag, "ServiceUnavailable");
      assert.deepEqual(provider.apiCalls.slice(before), ["GET /api/hop"]);
      assert.equal((yield* from("mail", undefined, "/api/hop")).status, 200);
    })
  );
});

const chooseIn = (
  state: ReturnType<typeof memoryState>,
  record: AccountRecord
) => {
  state(stateSet.id, {
    key: record.account_id,
    scope: "connect.agents-way",
    value: { ...toolsChosenFor(record), ...TOOLS },
  });
};

test("a renewal finishing after tools were chosen keeps the renewed sign-in inside Connect", async () => {
  const state = memoryState();
  const made = makeWorld({ agent_sign_in: true }, undefined, state);
  await inWorld(
    Effect.gen(function* renewing() {
      yield* both;
      const record = yield* account;
      const service = yield* mail;
      const credentials = yield* Credentials;
      const rejected = yield* credentials.token(service, record);
      onNextRefresh(() => {
        chooseIn(state, record);
      });
      const failure = yield* credentials
        .token(service, record, rejected)
        .pipe(Effect.flip);
      assert.equal(failure._tag, "RequestRefused");
      assert.equal(made.records("connect.agents-way").length, 1);
    }),
    { made }
  );
});

test("a request that read the old choice checks again before sending", async () => {
  const state = memoryState();
  let pending: AccountRecord | undefined;
  const made = makeWorld(
    { agent_sign_in: true },
    ({ functionId, payload }, proceed) =>
      functionId === stateGet.id && inScope("connect.agents-way")(payload)
        ? proceed.pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                if (pending !== undefined) {
                  chooseIn(state, pending);
                  pending = undefined;
                }
              })
            )
          )
        : proceed,
    state
  );
  await inWorld(
    Effect.gen(function* sending() {
      yield* both;
      pending = yield* account;
      const before = provider.apiCalls.length;
      const failure = yield* from("mail").pipe(Effect.flip);
      assert.equal(failure._tag, "RequestRefused");
      assert.equal(pending, undefined);
      assert.equal(provider.apiCalls.length, before);
    }),
    { made }
  );
});
