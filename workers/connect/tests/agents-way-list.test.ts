// The page reads the saved choice even when agents cannot use the tools any more.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { call } from "iii-effect";
import { stateSet } from "iii-effect/state";
import { test } from "vitest";

import { findAccount, needsSignIn } from "../src/accounts.ts";
import { chooseAgentsWayLive } from "../src/agents-way-choose.ts";
import { NEVER_CHOSEN } from "../src/agents-way.ts";
import { listAccounts } from "../src/contracts.ts";
import { getAccountLive, listAccountsLive } from "../src/functions.ts";
import { leaveOutServicesLive } from "../src/leave-out.ts";
import { Operator } from "../src/operator.ts";
import { say } from "../src/said.ts";
import {
  agentsOf,
  both,
  inWorld,
  OWN,
  press,
  someoneElse,
} from "./agents-world.ts";
import { caller, PAGE } from "./refusal-fixture.ts";

const WAYS = "connect.agents-way";
const UNTIL = "2027-01-31T23:00:00.000Z";
const MAIN = { account: "main", service: "google" };
const TOOLS = {
  agents_after_untick: "refuse",
  agents_use: "tools",
  without_tool: "api",
} as const;

const idOf = (name: string) =>
  Effect.gen(function* idOfAccount() {
    const { account_id } = yield* findAccount("google", name);
    assert.ok(account_id !== undefined && account_id !== "");
    return account_id;
  });

const listed = (worker = PAGE) =>
  listAccountsLive.handler({ service: "google" }).pipe(
    caller(listAccounts.id, worker),
    Effect.map((answer) => {
      const { accounts } = Schema.decodeUnknownSync(listAccounts.output)(
        answer
      );
      assert.ok(accounts.length > 0);
      return accounts;
    })
  );

test("only the page gets the id, saved choice and readiness of each account", async () => {
  await inWorld(
    Effect.gen(function* pageOnly() {
      yield* both;
      const account_id = yield* idOf("main");
      yield* chooseAgentsWayLive.handler({ ...MAIN, ...TOOLS, account_id });
      someoneElse();
      yield* press({
        account: "second",
        service: "mail",
        services: ["mail", OWN],
      });
      for (const worker of ["harness", "mail"]) {
        for (const account of yield* listed(worker)) {
          assert.equal(account.account_id, undefined);
          assert.equal(account.agents_way, undefined);
          assert.equal(account.agents_tools, undefined);
        }
      }
      const [main, second] = yield* listed();
      assert.equal(main?.account_id, account_id);
      const choice = main?.agents_way;
      assert.ok(choice !== undefined && choice !== "unknown");
      assert.equal(choice.agents_use, "tools");
      assert.deepEqual(main?.agents_tools, { ready: true });
      assert.equal(second?.account_id, yield* idOf("second"));
      assert.equal(second?.agents_way, undefined);
      assert.deepEqual(second?.agents_tools, { ready: true, api_until: UNTIL });
      const got = yield* getAccountLive.handler({
        account: "main",
        service: "mail",
      });
      assert.ok(!("agents_way" in got || "agents_tools" in got));
      assert.ok("agents_use" in got && got.agents_use === "tools");
    })
  );
});

test("availability follows the sign-in, the saved choice and unseen changes", async () => {
  await inWorld(
    Effect.gen(function* unavailable() {
      yield* press({ service: "mail", services: ["mail"] });
      assert.equal((yield* listed())[0]?.agents_tools, undefined);
      yield* press({ account: "main", service: "mail", services: [OWN] });
      const switchedOff = Effect.provideService(Operator, {
        ...(yield* Operator),
        agentSignIn: false,
      });
      const [off] = yield* listed().pipe(switchedOff);
      assert.equal(off?.account_id, undefined);
      assert.equal(off?.agents_tools, undefined);
      const account_id = yield* idOf("main");
      yield* chooseAgentsWayLive.handler({ ...MAIN, ...TOOLS, account_id });
      assert.deepEqual((yield* listed().pipe(switchedOff))[0]?.agents_tools, {
        ready: false,
        switched_off: true,
      });
      const agents = yield* agentsOf;
      assert.ok(agents);
      yield* needsSignIn(agents, "Google", say("credentials.removed"));
      assert.deepEqual((yield* listed())[0]?.agents_tools, { ready: false });
      yield* leaveOutServicesLive.handler({ ...MAIN, left_out: [OWN] });
      assert.equal(yield* agentsOf, undefined);
      assert.deepEqual((yield* listed())[0]?.agents_tools, { ready: false });
      yield* chooseAgentsWayLive
        .handler({ ...MAIN, ...NEVER_CHOSEN, account_id })
        .pipe(switchedOff);
      const [back] = yield* listed().pipe(switchedOff);
      assert.deepEqual(back?.agents_tools, { ready: false, api_until: UNTIL });
      const choice = back?.agents_way;
      assert.ok(choice !== undefined && choice !== "unknown");
      assert.equal(choice.went_back?.length, 1);
      assert.equal((yield* listed("harness"))[0]?.agents_way, undefined);
    })
  );
});

test("an unreadable choice stays visible even without a sign-in for agents", async () => {
  await inWorld(
    Effect.gen(function* unread() {
      yield* press({ service: "mail", services: ["mail"] });
      const account_id = yield* idOf("main");
      yield* call(stateSet, {
        key: account_id,
        scope: WAYS,
        value: { agents_use: "new" },
      });
      const [account] = yield* listed();
      assert.equal(account?.agents_way, "unknown");
      assert.deepEqual(account?.agents_tools, { ready: false });
    })
  );
});
